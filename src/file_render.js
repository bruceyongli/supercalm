import { pipeline } from 'node:stream/promises';
import { reportPage, themedHtml } from './report_theme.js';
import { delimitedTable } from '../web/delimited.js';
// Read-only, directory-scoped artifact hosting. A rendered document gets an
// opaque browser origin, including when opened directly in a new tab.
import { randomBytes } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, isAbsolute } from 'node:path';
import { db, getProject } from './store.js';
import { renderMarkdown, escapeHtml } from '../web/common.js';
import { isFileReference, localFilePath } from '../web/file-reference.js';
import { audioContentTypes, streamMediaFile } from './file_media.js';
import { sendReportZip } from './report_zip.js';
import { archivedFile } from './artifact_archive.js';
import { storedFileInfo, storedFileRead, storedFileStream } from './stored_file.js';
import { logicalStoragePath, sameStoragePath } from './live_storage.js';

db.exec(`CREATE TABLE IF NOT EXISTS file_render_grants (
  token TEXT PRIMARY KEY, session_id TEXT NOT NULL, entry_path TEXT NOT NULL,
  UNIQUE(session_id, entry_path)
)`);
export const renderedTypes = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.md': 'text/html; charset=utf-8', '.markdown': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.csv': 'text/plain', '.tsv': 'text/plain', '.txt': 'text/plain',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  ...audioContentTypes,
  '.patch': 'text/plain', '.diff': 'text/plain', '.tap': 'text/plain',
  '.docx': 'application/octet-stream', '.xlsx': 'application/octet-stream', '.pptx': 'application/octet-stream',
  '.zip': 'application/zip',
};

// This is path-mention evidence, NOT file authorization. Only the exact entry
// previously approved for this session qualifies; a rendered folder's relative
// assets do not. Callers must still revalidate the current scope and realpath.
export function hasApprovedRenderedEntry(sessionId, target) {
  if (!sessionId || !isAbsolute(target || '')) return false;
  const entry = logicalStoragePath(target);
  return !!db.prepare('SELECT 1 FROM file_render_grants WHERE session_id=? AND entry_path=?')
    .get(sessionId, entry);
}

export function renderedFileMeta(sessionId, target, bytes = 0) {
  if (!/\.(?:html?|md|markdown|svg)$/i.test(target)) return {};
  target = logicalStoragePath(target);
  let grant = db.prepare('SELECT token FROM file_render_grants WHERE session_id=? AND entry_path=?').get(sessionId, target);
  if (!grant) {
    const token = randomBytes(24).toString('hex');
    db.prepare('INSERT OR IGNORE INTO file_render_grants VALUES (?,?,?)').run(token, sessionId, target);
    grant = db.prepare('SELECT token FROM file_render_grants WHERE session_id=? AND entry_path=?').get(sessionId, target);
  }
  return { renderUrl: `api/session/${encodeURIComponent(sessionId)}/render/${grant.token}/${encodeURIComponent(basename(target))}`,
    renderInline: !(/\.(?:md|markdown)$/i.test(target) && bytes > 8 * 1024 * 1024) };
}

export async function serveRenderedFile(req, res, { session, token, asset, resolveFile }) {
  const dest = req.headers['sec-fetch-dest'];
  const navigation = ['document', 'frame', 'iframe'].includes(dest) || (!dest && /text\/html/.test(req.headers.accept || ''));
  const fail = (code, message) => {
    res.writeHead(code, { 'content-type': navigation ? 'text/html; charset=utf-8' : 'text/plain', 'cache-control': 'no-store',
      'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" });
    res.end(navigation ? reportPage('Preview', escapeHtml(message)) : message);
  };
  const grant = db.prepare('SELECT entry_path FROM file_render_grants WHERE token=? AND session_id=?').get(token, session.id);
  if (!grant) return fail(404, 'Preview not found');
  // Re-check the original entry's authorization; a token never grants arbitrary
  // project access. Relative resources are limited to its real containing folder.
  const approved = await resolveFile(session, grant.entry_path);
  const relocated = approved?.scope === 'session-artifact' && !approved.ownerId && approved.relocatedFrom === grant.entry_path;
  if (!approved || approved.ownerId || !relocated && !sameStoragePath(approved.target, grant.entry_path)) return fail(403, 'Preview no longer authorized');
  const entryPath = relocated ? approved.target : grant.entry_path;
  let name;
  try { name = decodeURIComponent(asset); } catch { return fail(400, 'Invalid path'); }
  if (!name || name.includes('\\') || name.includes('\0') || name.split('/').some(p => !p || p.startsWith('.'))) return fail(403, 'Invalid preview path');
  const type = renderedTypes[extname(name).toLowerCase()];
  if (!type) return fail(415, 'This file type is not served by rendered previews');
  let root, target, info, file;
  try {
    root = await realpath(dirname(entryPath)).catch(async error => {
      if (error.code === 'ENOENT' && await archivedFile(session.id, entryPath)) return dirname(entryPath);
      throw error;
    });
    const candidate = join(root, name);
    target = await realpath(candidate).catch(async error => {
      if (error.code === 'ENOENT' && await archivedFile(session.id, candidate)) return candidate;
      throw error;
    });
    const rel = relative(root, target);
    if (rel.startsWith('..') || isAbsolute(rel)) return fail(403, 'Outside preview folder');
    file = await storedFileInfo(session.id, target);
    if (file.canonicalTarget) {
      const canonicalRel = relative(root, file.canonicalTarget);
      if (canonicalRel.startsWith('..') || isAbsolute(canonicalRel)) return fail(403, 'Outside preview folder');
    }
    info = file.info;
  } catch (error) { return fail(error.status || 404, error.status === 503 ? error.message : 'Preview file not found'); }
  if (!info.isFile()) return fail(400, 'Not a file');
  const isMarkdown = /\.(?:md|markdown)$/i.test(name);
  if (new URL(req.url, 'http://local').searchParams.get('zip') === '1' &&
      (isMarkdown || /\.html?$/i.test(name))) {
    try { return await sendReportZip(res, { session, entry: { path: target, file }, types: renderedTypes }); }
    catch (error) {
      if (res.headersSent) return res.destroy();
      return fail(error.status || 500, error.status === 413 ? error.message : 'Unable to export this report.');
    }
  }
  const host = String(req.headers.host || 'localhost');
  if (!/^[a-z0-9.:[\]-]+$/i.test(host)) return fail(400, 'Invalid host');
  const prefix = `/aios/api/session/${encodeURIComponent(session.id)}/render/${token}/`;
  const sources = [prefix, prefix.slice('/aios'.length)].flatMap(path => [`http://${host}${path}`, `https://${host}${path}`]).join(' ');
  // Self-contained reports embed audio/video as data URLs. Keep network media scoped to this grant.
  const csp = `sandbox ${isMarkdown ? 'allow-scripts allow-downloads allow-popups' : 'allow-scripts allow-popups'}; default-src 'none'; script-src 'unsafe-inline' ${sources}; style-src 'unsafe-inline' ${sources}; img-src data: blob: ${sources}; font-src data: ${sources}; media-src data: blob: ${sources}; connect-src ${sources}; frame-src ${sources}; base-uri 'none'; form-action 'none'; object-src 'none'`;
  const headers = {
    'content-type': type, 'content-security-policy': csp, 'x-content-type-options': 'nosniff',
    'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    // Sandboxed scripts have an opaque origin. Only this scoped read-only route
    // enables CORS; the application's API never inherits it.
    'access-control-allow-origin': '*',
    'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(basename(target))}`,
  };
  if (type.startsWith('audio/') || type.startsWith('video/')) return streamMediaFile(req, res, target, file, headers);
  if (isMarkdown) {
    if (info.size > 8 * 1024 * 1024) return fail(413, 'Markdown too large to render; use Source or Download');
    let text;
    try { text = (await storedFileRead(target, file, 8 * 1024 * 1024)).toString('utf8'); }
    catch { return fail(503, 'Archive storage unavailable; retry when storage reconnects'); }
    const hostname = new URL(`http://${host}`).hostname;
    // Source names in a report can be prose. Only auto-link those with an
    // actual sibling or project file. Explicit Markdown links remain intact.
    const automatic = new Map();
    renderMarkdown(text, { linkHref(href, { explicit }) {
      if (!explicit && automatic.size < 128 && isFileReference(href, hostname)) {
        const local = localFilePath(href, hostname);
        if (!isAbsolute(local) && !local.startsWith('~/')) automatic.set(local, null);
      }
      return href;
    } });
    const project = session.worktree_path || getProject(session.project_id)?.path;
    await Promise.all([...automatic.keys()].map(async local => {
      const candidate = join(dirname(target), local);
      if (relative(root, candidate).startsWith('..')) return;
      const exists = path => stat(path).then(info => info.isFile(), () => false);
      if (await exists(candidate) || file.archive && await archivedFile(session.id, candidate)) automatic.set(local, candidate);
      else if (project && !local.split('/').some(part => part.startsWith('.'))) {
        const projectPath = join(project, local);
        if (await exists(projectPath)) automatic.set(local, projectPath);
        else if (local === 'README' && await exists(projectPath + '.md')) automatic.set(local, projectPath + '.md');
      }
    }));
    res.writeHead(200, headers);
    const html = renderMarkdown(text, { linkHref(href, { explicit }) {
      if (!isFileReference(href, hostname)) return href;
      const local = localFilePath(href, hostname);
      if (!explicit && automatic.has(local) && !automatic.get(local)) return null;
      const absolute = isAbsolute(local) || local.startsWith('~/') ? local : (!explicit && automatic.get(local)) || join(dirname(target), local);
      const rel = relative(root, absolute);
      // Relative resources keep the document's grant; absolute/home links beyond
      // this folder go through the normal session authorization before opening.
      if (!local.startsWith('~/') && !rel.startsWith('..') && !isAbsolute(rel) && renderedTypes[extname(absolute).toLowerCase()]) {
        return prefix + rel.split('/').map(encodeURIComponent).join('/') + (href.match(/#[^#]*$/)?.[0] || '');
      }
      return `/aios/api/session/${encodeURIComponent(session.id)}/file?path=${encodeURIComponent(absolute)}&open=1`;
    } });
    res.end(reportPage(basename(target), html + '<footer><a href="?zip=1" download>Download ZIP</a> · Report and linked files</footer>' +
      `<script>if (parent !== window) parent.postMessage('supercalm:report-ready', '*')</script>`));
    return;
  }
  // Only browser navigations receive presentation markup. Script fetches of
  // relative assets, raw source, downloads and ZIPs keep the original bytes.
  if (navigation && /\.(csv|tsv)$/i.test(name)) {
    const limit = 2 * 1024 * 1024;
    let text;
    try { text = (await storedFileRead(target, file, limit)).toString('utf8'); }
    catch { return fail(503, 'Spreadsheet unavailable. Retry when storage reconnects.'); }
    const table = delimitedTable(text, basename(name), info.size > limit);
    res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' });
    return res.end(reportPage(basename(name),
      '<style>body{max-width:none}td,th{white-space:pre-wrap}button{margin-bottom:12px;padding:6px 12px}</style>' +
      '<button type="button">Raw</button>' + table + '<pre hidden>' + escapeHtml(text) + '</pre>' +
      `<script>
        const button = document.querySelector('button'), grid = document.querySelector('.delimited');
        button.onclick = () => {
          grid.hidden = !grid.hidden;
          document.querySelector('pre').hidden = !grid.hidden;
          button.textContent = grid.hidden ? 'Table' : 'Raw';
        };
      </script>`));
  }
  if (navigation && /\.html?$/i.test(name) && new URL(req.url, 'http://local').searchParams.get('theme') !== 'original') {
    res.writeHead(200, headers);
    await pipeline(storedFileStream(target, file), themedHtml, res).catch(() => res.destroy());
    return;
  }
  // Stream full HTML (large dashboards commonly exceed the source viewer's 2 MB
  // text limit). Truncating here would cut scripts in half and yield blank pages.
  res.writeHead(200, {...headers, 'content-length': info.size});
  const stream = storedFileStream(target, file);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
