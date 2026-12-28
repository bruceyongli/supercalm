// A managed path identifies a possible owner. It is never authorization.
// Bind the full root again on the owning device before touching the file.
import { isAbsolute, join, normalize, sep } from 'node:path';
import { homedir } from 'node:os';
import { stripPathPrefixMarks } from '../web/file-reference.js';

export function normalizeSessionFileRequest(requested) {
  let value = stripPathPrefixMarks(String(requested || '').trim());
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return '';
      value = decodeURIComponent(url.pathname);
    } catch { return ''; }
  }
  value = value.replace(/#L\d+(?:C\d+)?$/i, '').replace(/:\d+(?::\d+)?$/, '');
  if (value === '~') return homedir();
  if (value.startsWith(`~${sep}`)) return join(homedir(), value.slice(2));
  return value;
}

export function artifactReference(path) {
  if (!isAbsolute(path)) return null;
  const match = path.match(/^(.*?\/(?:session-artifacts\/(s_[\w-]+)|local-continuations\/(s_[\w-]+)\/artifacts))(?:\/(.*))?$/s);
  if (!match) return null;
  const name = (match[4] || '').replace(/\/$/, '');
  const valid = !/[\\\x00-\x1f]/.test(path) && normalize(path) === path && !path.split('/').includes('..');
  return { owner: match[2] || match[3], root:match[1], name, valid,
    shareable:valid && !!name && !path.endsWith('/') && !name.split('/').some(p => p.startsWith('.')) };
}

export function canReference(from, owner) {
  return !!from?.project_id && from.project_id === owner?.project_id && !from.execution_dormant && !owner.execution_dormant;
}

// Some release reports spell sibling files as /root/{one.json,two.json}.
// Match literal leaf names only. No shell evaluation, globbing or ranges.
export function listedSibling(path) {
  const slash = path.lastIndexOf('/');
  const prefix = path.slice(0,slash+1)+'{', leaf = path.slice(slash+1);
  return text => {
    if (typeof text !== 'string' || !text.includes(leaf)) return false;
    let at = text.indexOf(prefix);
    while (at >= 0) {
      const group = text.slice(at+prefix.length,at+prefix.length+1024)
        .match(/^([\w.-]+(?:,[\w.-]+)+)\}(?=$|[\s\\"'\x60)\]}>?,;:#]|\.(?:\s|$))/);
      if ((!at || /[\s(\x60"'<=\[]/.test(text[at-1])) && group?.[1].split(',').includes(leaf)) return true;
      at = text.indexOf(prefix,at+1);
    }
    return false;
  };
}

// Keep only source identities across hops. Never reuse a previous device's
// destination, or an alias belonging to a different session.
export function previousLocations(spec, target, artifactTarget) {
  const sid = spec.session.id;
  const rows = [{ project:spec.project.path, worktree:spec.session.worktree_path, artifacts:spec.artifactsPath,
    deviceUploads:spec.deviceUploads }];
  if ((!spec.manifest?.sid || spec.manifest.sid === sid) && Array.isArray(spec.manifest?.previous_locations)) {
    rows.push(...spec.manifest.previous_locations);
  }
  const result = new Map();
  for (const row of rows) {
    const locations = {};
    for (const key of ['project','worktree','artifacts','deviceUploads']) {
      const root = row?.[key];
      if (typeof root !== 'string' || !isAbsolute(root) || root === '/' || root.includes('\0') || normalize(root) !== root) continue;
      const ref = artifactReference(root);
      if (ref && (key !== 'artifacts' || ref.owner !== sid || ref.name)) continue;
      if (key === 'deviceUploads' && !root.endsWith('/attachments/' + sid)) continue;
      locations[key] = root;
    }
    if (Object.keys(locations).length) result.set(JSON.stringify(locations), {...locations, target, artifactTarget});
  }
  return [...result.values()];
}

export function relocatedPath(path, rows, {worktree,artifacts,uploads}) {
  const mappings = rows.flatMap(m => [
    [m.deviceUploads,uploads], [m.artifacts,artifacts], [m.worktree,worktree], [m.project,worktree],
  ]).filter(([from,to]) => from && to && from !== '/' && (path === from || path.startsWith(from + sep)));
  const pair = mappings.sort((a,b) => b[0].length - a[0].length)[0];
  return pair ? pair[1] + path.slice(pair[0].length) : path;
}

export function assistantText(line) {
  let row;
  try { row = JSON.parse(line); } catch { return []; }
  const p = row?.payload;
  if (row?.type === 'event_msg' && p?.type === 'agent_message') return [p.message];
  const content = row?.type === 'assistant' ? row.message?.content :
    row?.type === 'response_item' && p?.role === 'assistant' ? p.content : null;
  return Array.isArray(content) ? content.filter(t => ['text','output_text'].includes(t?.type)).map(t => t.text) : [];
}

// A report-only move keeps explicitly linked deliverables as well as the
// ordinary report formats. Never turn a folder mention into a recursive copy.
export async function linkedOutputs(spec) {
  const sid = spec.session.id;
  const roots = new Set([spec.artifactsPath, ...(spec.manifest?.previous_locations || []).map(m => m.artifacts)]);
  const files = new Set();
  const scan = text => {
    if (typeof text !== 'string') return;
    for (const [,raw] of text.matchAll(/\]\(([^)\r\n]{1,4096})\)/g)) {
      let path;
      try { path = decodeURIComponent(raw); } catch { continue; }
      path = path.replace(/^\$(?:AIOS_SESSION_ARTIFACTS|\{AIOS_SESSION_ARTIFACTS\})\//, () => spec.artifactsPath + '/');
      const ref = artifactReference(normalizeSessionFileRequest(path));
      if (ref?.shareable && ref.owner === sid && roots.has(ref.root)) files.add(ref.name);
    }
  };
  for (const m of spec.tables?.messages || []) if (m.direction === 'out') scan(m.text);
  for (const r of spec.tables?.session_story_reports || []) if (r.native_id === spec.session.codex_uuid) scan(r.body);
  if (spec.native?.path) {
    const {createReadStream} = await import('node:fs');
    const {createInterface} = await import('node:readline');
    const lines = createInterface({input:createReadStream(spec.native.path),crlfDelay:Infinity});
    for await (const line of lines) {
      if (line.includes('](') && (line.includes(sid) || line.includes('AIOS_SESSION_ARTIFACTS'))) assistantText(line).forEach(scan);
    }
  }
  const result = [...files].sort();
  if (Buffer.byteLength(JSON.stringify(result)) > 64000) throw Error('Too many linked deliverables for a reports-only transfer. Use a full move.');
  return result;
}
