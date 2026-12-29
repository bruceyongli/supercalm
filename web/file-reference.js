// Local paths belong in the session file viewer; web routes belong in a new tab.
// Preserve legacy same-host URLs containing an explicit host filesystem root,
// but do not guess that /reports/report.html is a local file just from its suffix.
// Tailscale serves other projects beside /aios, and new mounts must work without
// adding project-specific exceptions to this shared classifier.
const HOST_FILE_ROOT_RX = /^\/(?:Users|home|Volumes|tmp|var\/(?:tmp|folders)|private\/(?:tmp|var\/(?:tmp|folders)))(?:\/|$)/;
// Some Markdown producers insert a zero-width non-joiner before the
// absolute path. Keep format characters inside real filenames intact.
export const stripPathPrefixMarks = path => path.replace(/^[\u200b-\u200d\u2060\ufeff]+(?=\/(?!\/)|~\/|\.{1,2}\/)/, '');
export function cleanFileReference(value) {
  let ref = String(value || '').trim()
    .replace(/^[('"`\[<{]+/, '')
    .replace(/['"`>.,;:]+$/, '')
    .trim();
  for (const [open, close] of [['(', ')'], ['[', ']'], ['{', '}']]) {
    while (ref.endsWith(close) && ref.split(close).length > ref.split(open).length) ref = ref.slice(0, -1);
  }
  return ref;
}

function withoutSourceLocation(value) {
  return String(value || '')
    .replace(/#L\d+(?:C\d+)?$/i, '')
    .replace(/:\d+(?::\d+)?$/, '');
}

function decodedPathname(url) {
  try { return withoutSourceLocation(decodeURIComponent(url.pathname)); } catch { return ''; }
}

// Some agents wrap absolute file paths in sandbox:. It is never a browser
// protocol or a grant. Keep the original encoding until localFilePath runs.
export function sandboxFileHref(ref) {
  if (!/^sandbox:\/(?!\/)/i.test(ref)) return '';
  const href = ref.slice('sandbox:'.length);
  let decoded;
  try { decoded = decodeURIComponent(href); } catch { return ''; }
  if (!/^\/[^/]/.test(decoded) || /[\\\x00-\x1f\x7f]|:\/\//.test(decoded)
    || /^\/(?:aios|api)(?:[/?#]|$)/i.test(decoded) || decoded.split('/').includes('..')) return '';
  return href;
}

export function localFilePath(value, currentHostname = globalThis.location?.hostname || '') {
  let ref = cleanFileReference(value);
  if (/^sandbox:/i.test(ref)) ref = sandboxFileHref(ref);
  if (!ref) return '';
  if (/^https?:\/\//i.test(ref) || ref.startsWith('//')) {
    try {
      const url = new URL(ref.startsWith('//') ? `https:${ref}` : ref);
      if (!currentHostname || url.hostname !== currentHostname) return '';
      const path = decodedPathname(url);
      return HOST_FILE_ROOT_RX.test(path) ? path : '';
    } catch {
      return '';
    }
  }
  if (/^file:\/\//i.test(ref)) {
    try {
      const url = new URL(ref);
      if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return '';
      return decodedPathname(url);
    } catch {
      return '';
    }
  }
  if (ref.includes('://')) return '';
  const path = hasKnownFileExtension(ref) ? ref.split(/[?#]/, 1)[0] : ref;
  try { return stripPathPrefixMarks(withoutSourceLocation(decodeURIComponent(path))); }
  catch { return stripPathPrefixMarks(withoutSourceLocation(path)); }
}

export const FILE_REFERENCE_RX = /(?:https?|file):\/\/[^\s<>()"'`]+|[\w./@~+-]*\w\.[A-Za-z0-9]{1,10}(?::\d+(?::\d+)?)?/g;

const FILE_TOKEN_EXTS = new Set(['md','markdown','txt','text','json','jsonc','yml','yaml','toml','ini','env','js','mjs','cjs','ts','tsx','jsx','py','go','rs','rb','java','kt','c','h','cc','cpp','hpp','cs','php','swift','css','scss','less','html','htm','xml','vue','svelte','sh','bash','zsh','sql','csv','tsv','log','patch','diff','tap','zip','docx','pptx','xlsx','rtf','odt','epub','svg','lock','png','jpg','jpeg','gif','webp','pdf','mp4','m4v','mov','webm','ogv','wav','wave','mp3','m4a','aac','ogg','oga','opus','flac','aif','aiff']);
export function hasKnownFileExtension(raw) {
  const path = withoutSourceLocation(raw).split(/[?#]/)[0];
  if (!(path.split('/').pop() || '').includes('.')) return false;
  const ext = (path.split('.').pop() || '').toLowerCase();
  return FILE_TOKEN_EXTS.has(ext);
}

const SESSION_FILE_ROUTE = /^(?:((?:https?:)?\/\/[^/?#]+)\/|(?:\.?\/)?)(?:aios\/)?api\/session\/([\w-]+)\/file\?/;

export function isFileReference(value, currentHostname = globalThis.location?.hostname || '') {
  const ref = cleanFileReference(value);
  if (!ref || ref.startsWith('#')) return false;
  const path = localFilePath(ref, currentHostname);
  // Rendered URLs and API downloads already ARE web routes, not paths on disk.
  if (!path || /^(?:\/aios(?:\/|$)|\/?api\/)/i.test(path) || SESSION_FILE_ROUTE.test(ref)) return false;
  if (/^(?:https?:)?\/\//i.test(ref)) return hasKnownFileExtension(path) || /^\/(?:private\/)?tmp\//.test(path);
  if (/^[a-z][a-z\d+.-]*:/i.test(ref) && !/^(?:file:\/\/|sandbox:\/)/i.test(ref)
    && !(/^[^:]+:\d+(?::\d+)?$/.test(ref) && hasKnownFileExtension(withoutSourceLocation(ref)))) return false;
  return path.includes('/') || hasKnownFileExtension(path) || /^(?:README|LICENSE|Dockerfile|Makefile|\.env|\.gitignore)$/i.test(path);
}

// A link back to the current session's file endpoint can stand in for a
// filesystem path in a report. Never unwrap arbitrary web routes, render
// grants or another session's links. URLSearchParams decodes the path once.
export function sessionFileLink(value, sessionId, host = globalThis.location?.host) {
  if (!sessionId || !value?.includes('/file?')) return null;
  const ref = value.trim();
  const match = ref.match(SESSION_FILE_ROUTE);
  if (!match || match[2] !== sessionId || /[\\\x00-\x1f\x7f]/.test(ref)) return null;
  if (match[1]) {
    try {
      const url = new URL(match[1], globalThis.location?.origin || 'https://localhost');
      if (!host || url.host !== host.toLowerCase() || url.username || url.password
        || (globalThis.location && url.origin !== globalThis.location.origin)) return null;
    } catch { return null; }
  }
  const params = new URLSearchParams(ref.slice(match[0].length).split('#', 1)[0].replaceAll('&amp;', '&'));
  if (params.getAll('path').length !== 1 || params.has('sharedFile')) return null;
  const path = params.get('path');
  if (!path?.trim() || /[\\\x00-\x1f\x7f]|^\/\/|^[a-z][\w+.-]*:|^(?:\.?\/)?(?:aios\/)?api\//i.test(path)
    || path.split('/').includes('..')) return null;
  return { path, download: params.get('download') === '1' };
}

export function sessionFileHref(sessionId, path, download = false) {
  const base = 'api/session/' + encodeURIComponent(sessionId) + '/file?path=' + encodeURIComponent(path);
  return base + (download ? '&raw=1&download=1' : '&open=1');
}

// Finder paths in reports often use the localized folder name and arrows.
// Keep their printed span for xterm, but carry the full path to the file API.
export function* downloadBreadcrumbs(text) {
  const rx = /[「『“"`']((?:下载|下載|Downloads)\s*→[^「」『』“”"`'\r\n\x00]{1,1024})[」』”"`']/gu;
  for (const m of text.matchAll(rx)) {
    const parts = m[1].split('→').slice(1).map(part => part.trim());
    if (parts.some(part => !part || part.startsWith('.') || /[\\/:#?%]/.test(part))) continue;
    if (!hasKnownFileExtension(parts.at(-1))) continue;
    yield { text: m[1], index: m.index + 1, target: '~/Downloads/' + parts.join('/') };
  }
}

// Shared lexical coverage for terminal output and text/Markdown reports. Quoted
// paths can contain spaces; bare paths stop at whitespace. Keep exact offsets so
// the terminal provider can map Unicode text back to real screen cells.
export function fileReferences(value) {
  const text = String(value || ''), found = [];
  for (const ref of downloadBreadcrumbs(text)) found.push(ref);
  const add = (raw, index, target = null) => {
    const clean = cleanFileReference(raw);
    const destination = target || clean;
    if (/^(?:license|readme)$/i.test(clean) && clean !== clean.toUpperCase()) return;
    const web = /^(?:https?:|file:)?\/\//i.test(destination) || SESSION_FILE_ROUTE.test(destination);
    if (!clean || !web && !isFileReference(destination)) return;
    if (!web && !hasKnownFileExtension(destination)
      && !/^(?:README|LICENSE|Dockerfile|Makefile|\.env|\.gitignore)$/i.test(destination.split('/').pop())) return;
    if (found.some(ref => index < ref.index + ref.text.length && index + clean.length > ref.index)) return;
    found.push({ text: clean, index: index + raw.indexOf(clean), ...(target ? { target } : {}) });
  };
  for (const m of text.matchAll(/(["'`])([^\n"'`]+)\1|<([^<>\n]+)>/g)) {
    const raw = m[2] || m[3];
    if (/^(?:https?:\/\/|file:\/\/|~?\/|\.{1,2}\/|[^\s/]+\/)/i.test(raw) || (!raw.includes('/') && hasKnownFileExtension(raw))) add(raw, m.index + 1);
  }
  // Agent prose sometimes wraps a directory slash separately from its filename.
  // Preserve the printed span, but navigate to the joined path. Quoted paths
  // were reserved above, so intentional filename spaces remain literal.
  for (const m of text.matchAll(/(?:~?\/|\.{1,2}\/|[\p{L}\p{N}_@+-]+\/)[\p{L}\p{N}_./@%+()-]*\/[ \t\r\n]+[\p{L}\p{N}_./@%+()-]+/gu)) {
    const target = cleanFileReference(m[0]).replace(/\/\s+/g, '/');
    add(m[0], m.index, target);
  }
  const rx = /(?:https?:\/\/|file:\/\/|sandbox:\/|\/\/|(?:\.?\/)?(?:aios\/)?api\/session\/[\w-]+\/file\?)[^\s\x00<>"'`|]+|(?:\$(?:AIOS_SESSION_ARTIFACTS|\{AIOS_SESSION_ARTIFACTS\}))?[~\p{L}\p{N}_./@%+-][~\p{L}\p{N}_./@%+()-]*(?::\d+(?::\d+)?)?(?:#L\d+(?:C\d+)?)?/giu;
  for (const m of text.matchAll(rx)) {
    if (m.index && /[\p{L}\p{N}_:$]/u.test(text[m.index - 1])) continue;
    add(m[0], m.index);
  }
  return found.sort((a, b) => a.index - b.index);
}
