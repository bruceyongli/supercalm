// Story can quote a file relative to the directory where the agent saved it.
// Resolve only inside this session's managed output tree. Do not expand shell
// variables, search sibling sessions or treat an escaping symlink as a file.
import { opendir, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { expectedStoragePath, isManagedStoragePath } from './live_storage.js';
import { archivedFile } from './artifact_archive.js';
import { sessionArtifactRoot } from './storage_continuation.js';

export const artifactPrefix = /^\$(?:AIOS_SESSION_ARTIFACTS|\{AIOS_SESSION_ARTIFACTS\})\//;

// A basename can only stand for a nested output after a complete bounded
// search. Keep duplicate names for disambiguation by explicit folder evidence.
export async function outputNames(root, leaf, skipDownloads = false) {
  const dirs = [root], found = [];
  let budget = 2048;
  try {
    while (dirs.length) {
      const dir = dirs.pop();
      if (!await isManagedStoragePath(dir)) return [];
      for await (const entry of await opendir(dir)) {
        if (--budget < 0) return [];
        if (entry.name.startsWith('.') || skipDownloads && dir === root && entry.name === 'Downloads') continue;
        if (entry.isDirectory()) dirs.push(join(dir, entry.name));
        if (entry.isFile() && entry.name === leaf) {
          found.push(join(dir, leaf));
          if (found.length > 8) return [];
        }
      }
    }
  } catch { return []; }
  return found;
}

// Match both ends. A path in another folder or session and a backup with the
// same name prefix are not evidence for this output.
export function artifactMention(rel, allowLeaf = false) {
  const names = new Set([rel, './' + rel, '$AIOS_SESSION_ARTIFACTS/' + rel, '${AIOS_SESSION_ARTIFACTS}/' + rel]);
  if (allowLeaf) names.add(basename(rel));
  const needles = [...new Set([...names].flatMap(name => [name, encodeURI(name), name.replaceAll(' ', '%20')]))];
  const folder = dirname(rel);
  const quoted = '`' + basename(rel) + '`';
  return text => {
    for (const needle of needles) {
      let at = text.indexOf(needle);
      while (at >= 0) {
        const after = text[at + needle.length];
        if ((!at || /[\s("'\x60<\[{=]/.test(text[at - 1])) && (!after || /[\s\\"'\x60)\]}>?,;:#]/.test(after))) return true;
        at = text.indexOf(needle, at + needle.length);
      }
    }
    // A report can list several quoted filenames immediately after a
    // quoted output folder. A second folder or line ends that context.
    if (folder !== '.' && text.includes(quoted)) {
      const prefix = '`$AIOS_SESSION_ARTIFACTS/' + folder + '/`';
      let start = text.indexOf(prefix);
      while (start >= 0) {
        const tail = text.slice(start + prefix.length, start + prefix.length + 1024).split(/\n|\\n|\//, 1)[0];
        if (tail.includes(quoted)) return true;
        start = text.indexOf(prefix, start + prefix.length);
      }
    }
    return false;
  };
}

export async function relativeArtifact(s, requested, mentions) {
  const explicit = artifactPrefix.test(requested);
  const rel = requested.replace(artifactPrefix, '').replace(/^(?:\.\/)+/, '');
  const parts = rel.replace(/\/$/, '').split('/');
  if (/[\\\0]/.test(rel) || parts.some(p => !p || p.startsWith('.'))) return null;
  const root = sessionArtifactRoot(s.id);
  const exact = join(root, rel);
  const match = async (path, allowLeaf = false) => {
    const target = await realpath(path).catch(() => '');
    if (target ? target !== expectedStoragePath(path) : !await archivedFile(s.id, path)) return null;
    const name = relative(root, path) + (rel.endsWith('/') ? '/' : '');
    if (!await mentions(s, path, target || path, artifactMention(name, allowLeaf))) return null;
    return { target: target || path, displayPath: path, scope: 'session-artifact' };
  };
  const direct = await match(exact);
  if (direct || explicit || parts.length !== 1 || rel.endsWith('/')) return direct;
  const paths = await outputNames(root, rel, true);
  const matches = [];
  for (const path of paths) {
    const result = await match(path, paths.length === 1);
    if (result) matches.push(result);
  }
  return matches.length === 1 ? matches[0] : null;
}
