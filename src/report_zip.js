import { reportPage } from './report_theme.js';
// A report export contains the report and its local dependency graph. Never
// walk the checkout or export an entire artifact folder. No network fetches.
import { crc32 } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { basename, dirname, extname, join, relative, isAbsolute } from 'node:path';
import { realpath } from 'node:fs/promises';
import { fileDisposition } from './util.js';
import { storedFileInfo, storedFileRead, storedFileStream } from './stored_file.js';
import { escapeHtml, renderMarkdown } from '../web/common.js';
import { isFileReference, localFilePath, hasKnownFileExtension, sessionFileLink } from '../web/file-reference.js';

const MAX_BYTES = 2 ** 31, MAX_ENTRIES = 512, MAX_DOCUMENT = 8 * 1024 ** 2;
const markdown = /\.(md|markdown)$/i;
const urlPath = name => name.split('/').map(encodeURIComponent).join('/');
const safeName = name => name && !/[\\:\x00-\x1f]/.test(name) && Buffer.byteLength(name) < 4096 &&
  name.split('/').every(part => part && !part.startsWith('.') && !/[. ]$/.test(part));
const tooLarge = () => { throw Object.assign(Error('Report is too large to export as one ZIP.'), { status: 413 }); };

// The requested report may be just one round behind the most recent one.
// Never materialize a multi-GB transcript to locate it. Keep the native
// cursor binding and exact report identity used by the displayed Story.
export async function reportForExport(readPage, ts, key, cancelled=()=>false) {
  let cursor=null;
  const seen=new Set();
  while(!cancelled()){
    const page=await readPage({rounds:20,cursor});
    const matches=(page.events || []).filter(e=>e.kind==='report' &&
      String(e.ts)===ts && (e.reportKey || '')===key);
    if(matches.length) return matches.length===1 ? matches[0].body || matches[0].text : null;
    cursor=page.meta?.cursor;
    if(!cursor || seen.has(cursor))break;
    seen.add(cursor);
  }
  return null;
}

// Store entries with data descriptors. Stream media with backpressure, retaining
// only names and offsets for the central directory. Limits keep us within ZIP32.
async function* zip(entries) {
  let offset = 0;
  const directory = [];
  for (const [name, entry] of entries) {
    const filename = Buffer.from(name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x808, 6); // UTF-8 + trailing CRC/size
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt16LE(filename.length, 26);
    yield header; yield filename;
    let size = 0, crc = 0;
    const source = entry.data ? [entry.data] : storedFileStream(entry.path, entry.file);
    for await (const chunk of source) {
      size += chunk.length;
      if (size > entry.size) throw Error('Report changed during download');
      crc = crc32(chunk, crc);
      yield chunk;
    }
    if (size !== entry.size) throw Error('Report changed during download');
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(size, 8);
    descriptor.writeUInt32LE(size, 12);
    yield descriptor;
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4, 14);
    descriptor.copy(record, 16, 4);
    record.writeUInt16LE(filename.length, 28);
    record.writeUInt32LE(offset, 42);
    directory.push(record, filename);
    offset += header.length + filename.length + size + descriptor.length;
  }
  const table = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.size, 8);
  end.writeUInt16LE(entries.size, 10);
  end.writeUInt32LE(table.length, 12);
  end.writeUInt32LE(offset, 16);
  yield table; yield end;
}

function dependencies(text, ext) {
  const refs = new Set();
  function add(value) {
    if (value && !/^(?:[a-z][\w+.-]*:|[/#?~])/i.test(value)) refs.add(value);
    if (refs.size > MAX_ENTRIES) tooLarge();
  }
  if (markdown.test(ext)) {
    renderMarkdown(text, { linkHref(href, { explicit }) {
      if (isFileReference(href) && (explicit || hasKnownFileExtension(href))) add(href);
      return href;
    } });
  } else {
    if (/^\.(html?|svg)$/i.test(ext)) {
      // Inspect actual tags, not JavaScript assignments like link.href = repo + ...
      for (const [tag] of text.matchAll(/<[a-z][\w:-]*\s+[^<>]+>/gi)) {
        for (const match of tag.matchAll(/\s(?:href|src|poster)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) add(match[1] || match[2] || match[3]);
        for (const match of tag.matchAll(/\ssrcset\s*=\s*["']([^"']+)["']/gi)) {
          for (const part of match[1].split(',')) add(part.trim().split(/\s/)[0]);
        }
      }
    }
    for (const match of text.matchAll(/(?:url\(\s*|@import\s+)["']?([^\s"')]+)/gi)) add(match[1]);
    for (const match of text.matchAll(/\b(?:fetch\s*\(|import\s*\(|import\s+|from\s+|new URL\()\s*["']([^"']+)["']/g)) add(match[1]);
  }
  return refs;
}

// The same extension list and real-directory boundary as rendered previews.
// Top-level references come from a server-read Story event or a verified grant.
export async function sendReportZip(res, { session, story, host, resolveFile, entry, types }) {
  const entries = new Map(), seen = new Map(), roots = new Map(), destinations = new Map();
  const docs = [], skipped = new Set();
  let total = 0, scanned = 0, lookups = 0;
  function put(name, value) {
    if (!safeName(name) || entries.has(name)) throw Error('Unsafe or conflicting report path');
    if (entries.size >= MAX_ENTRIES || (total += value.size) > MAX_BYTES) tooLarge();
    entries.set(name, value);
  }
  function generated(name, text) {
    const data = Buffer.from(text);
    put(name, { data, size: data.length });
  }
  async function add(path, root, supplied, ownerId = session.id) {
    if (seen.has(path)) return seen.get(path);
    if (++lookups > MAX_ENTRIES * 2) tooLarge();
    const rel = relative(root, path);
    if (!safeName(rel)) return null;
    let file;
    try { file = supplied || await storedFileInfo(ownerId, path); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }
    if (!file.info.isFile() || (file.canonicalTarget || await realpath(path)) !== path) return null;
    if (!roots.has(root)) roots.set(root, 'files/' + (roots.size + 1));
    const name = roots.get(root) + '/' + rel;
    const node = { name, path, root, file, ownerId, size: file.info.size, links: new Map() };
    seen.set(path, node);
    put(name, node);
    if (/\.(?:md|markdown|html?|css|svg|m?js)$/i.test(name)) docs.push(node);
    return node;
  }
  if (story) {
    const refs = new Set();
    renderMarkdown(story, { linkHref(href, { explicit }) {
      const file = sessionFileLink(href, session.id, host);
      if (file) {
        if (!file.path.endsWith('/')) refs.add(file.path);
      } else if (!/^(?:https?:)?\/\//i.test(href) && isFileReference(href) && !href.endsWith('/') && (explicit || hasKnownFileExtension(href))) refs.add(localFilePath(href));
      return href;
    } });
    if (refs.size > MAX_ENTRIES) tooLarge();
    for (const ref of refs) {
      const resolved = await resolveFile(session, ref, { host });
      if (!resolved) { skipped.add(ref); continue; }
      const path = resolved.target;
      const node = await add(path, dirname(path), null, resolved.ownerId);
      if (node) destinations.set(ref, node);
      else skipped.add(ref);
    }
  } else {
    if (!await add(entry.path, dirname(entry.path), entry.file)) throw Object.assign(Error('Report unavailable'), { status: 404 });
  }
  for (const doc of docs) {
    if (doc.size > MAX_DOCUMENT || (scanned += doc.size) > 32 * 1024 ** 2) tooLarge();
    doc.data = await storedFileRead(doc.path, doc.file, doc.size);
    const text = doc.data.toString('utf8');
    for (const href of dependencies(text, extname(doc.name))) {
      const rel = localFilePath(href.replaceAll('&amp;', '&'));
      if (!rel || isAbsolute(rel) || rel.includes('\\')) continue;
      const path = join(dirname(doc.path), rel);
      if (!safeName(relative(doc.root, path)) || !Object.hasOwn(types, extname(path).toLowerCase())) continue;
      const node = await add(path, doc.root, null, doc.ownerId);
      if (node) doc.links.set(rel, node);
      else if (!markdown.test(doc.name) || text.includes('](' + href)) skipped.add(href);
    }
  }
  const offline = (text, links, base) => renderMarkdown(text, { linkHref(href) {
    const file = links === destinations && sessionFileLink(href, session.id, host);
    if (!file && !isFileReference(href)) return href;
    const node = links.get(file ? file.path : localFilePath(href));
    if (!node) return null;
    return urlPath(relative(base, node.name + (markdown.test(node.name) ? '.html' : ''))) + (href.match(/#.*$/)?.[0] || '');
  } });
  for (const doc of docs) {
    if (markdown.test(doc.name)) generated(doc.name + '.html', reportPage(basename(doc.name),
      offline(doc.data.toString('utf8'), doc.links, dirname(doc.name))));
  }
  const title = story ? 'Session report' : basename(entry.path);
  const links = [...seen.values()].map(n => '<li><a href="' + urlPath(n.name + (markdown.test(n.name) ? '.html' : '')) +
    '">' + escapeHtml(n.name.split('/').slice(2).join('/')) + '</a></li>').join('');
  generated('index.html', reportPage(title, (story ? offline(story, destinations, '.') : '<h1>' + escapeHtml(title) + '</h1>') +
    (links ? '<h2>Included files</h2><ul>' + links + '</ul>' : '') +
    (skipped.size ? '<p>Unavailable local references: ' + [...skipped].map(escapeHtml).join(', ') + '</p>' : '')));
  res.writeHead(200, { 'content-type': 'application/zip', 'cache-control': 'private, no-store',
    'content-disposition': fileDisposition((story ? session.id + '-report' : title) + '.zip', { download: true }) });
  await pipeline(Readable.from(zip(entries)), res);
}
