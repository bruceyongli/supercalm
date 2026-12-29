// A session owns a private Unix socket, not an open port on the device. The
// publisher alone knows its app's loopback origin and any upstream credentials.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { chmod, lstat } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { previewAddress } from './preview_address.js';
import { mountHtml, mountStyles } from './live_app_mount.js';

const invalid = () => Error('Live app unavailable');
const maxDocument = 16 * 1024 * 1024;

export function appPath(path) {
  if (typeof path !== 'string' || !/^\/(?!\/)/.test(path) || path.length > 8192 ||
      /[\\#\0-\x20\x7f]/.test(path)) throw invalid();
  const pathname = path.split('?')[0];
  if (/%(?:2f|5c|00)/i.test(pathname) || pathname.split('/').some(x => /^\.{1,2}$/.test(decodeURIComponent(x)))) throw invalid();
  return path;
}

// Only publish a dedicated local web app. Never follow a redirect with its
// credentials. A narrower allowlist is useful when serving one project.
export function localApp({ url, headers = {}, allow = () => true }) {
  const u = new URL(url);
  if (u.protocol !== 'http:' || !['127.0.0.1','[::1]','localhost'].includes(u.hostname)
      || !u.port || +u.port < 1024 || ['8793','8794'].includes(u.port) || u.username || u.password || u.hash || u.search)
    throw Error('Use the dedicated loopback HTTP app URL without credentials or query parameters');
  if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
  const { origin } = u;
  const read = async (path, signal) => {
    const target = new URL(appPath(path), origin);
    if (target.origin !== origin || allow(new URL(target)) !== true) return new Response(null, {status:403});
    return fetch(target, { signal, headers, redirect:'error' });
  };
  return { entry:appPath(u.pathname), read };
}

export async function shareLiveApp(options) {
  const { minutes = 120, replace } = options;
  const sid = process.env.AIOS_SESSION_ID, root = process.env.AIOS_SESSION_STORAGE;
  if (!/^s_[\w-]+$/.test(sid || '') || !root || !Number.isFinite(minutes) || minutes <= 0 || minutes > 120) throw invalid();
  const { entry, read } = options.read ? options : localApp(options);
  appPath(entry);
  if (entry.includes('?') || typeof read !== 'function') throw invalid();
  const tmp = join(root, 'tmp');
  const id = replace ?? randomBytes(6).toString('hex');
  if (replace != null) await ownedSocket(previewAddress(tmp, id));
  const path = previewAddress(tmp, id, 'a');
  const clients = new Set();
  let timer, finish, stopped = false;
  const closed = new Promise(resolve => { finish = resolve; });
  const close = () => {
    if (stopped) return closed;
    stopped = true;
    clearTimeout(timer);
    server.close(() => finish());
    for (const socket of clients) socket.destroy();
    return closed;
  };
  const server = http.createServer(async (req, res) => {
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    try {
      if (req.method === 'POST' && req.url === '/') {
        res.writeHead(200, { 'content-type':'text/event-stream', 'x-preview-entry':encodeURIComponent(entry) });
        res.write('1');
        const heartbeat = setInterval(() => res.write('1'), 7000);
        res.once('close', () => clearInterval(heartbeat));
        return;
      }
      if (req.method !== 'GET') throw invalid();
      const response = await read(appPath(req.url), abort.signal);
      if (!response.ok || !response.body || response.redirected) {
        await response.body?.cancel();
        res.writeHead(response.status >= 400 ? response.status : 404); res.end(); return;
      }
      res.writeHead(200, { 'content-type':response.headers.get('content-type') || 'application/octet-stream' });
      res.flushHeaders();
      await pipeline(response.body, res, {signal:abort.signal});
    } catch {
      if (res.headersSent) res.destroy();
      else { res.writeHead(502); res.end(); }
    }
  });
  server.maxConnections = 32;
  server.on('connection', s => { clients.add(s); s.once('close', () => clients.delete(s)); });
  await once(server.listen(path), 'listening');
  try { await chmod(path, 0o600); } catch (error) { await close(); throw error; }
  server.on('error', close);
  const expiresAt = Date.now() + Math.round(minutes * 60000);
  timer = setTimeout(close, expiresAt - Date.now());
  return {href:'/aios/live-preview.html?session=' + sid + '&id=' + id, expiresAt, closed, close};
}

async function ownedSocket(path) {
  const info = await lstat(path);
  if (!info.isSocket() || info.uid !== process.getuid() || (info.mode & 0o077)) throw invalid();
}

// The controller and worker never accept an upstream host, port, cookie or
// arbitrary request headers. The worker reconstructs a GET on the session socket.
export async function serveLiveApp(res, tmp, id, { path, mount, gzip, active }) {
  const socketPath = previewAddress(tmp, id, 'a');
  try { await ownedSocket(socketPath); }
  catch (error) { if (!path && error.code === 'ENOENT') return false; throw error; }
  if (!active() || res.destroyed) throw invalid();
  const request = http.request({socketPath, method:path ? 'GET' : 'POST', path:path ? appPath(path) : '/', agent:false});
  const stop = () => request.destroy(invalid());
  res.once('close', stop);
  request.setTimeout(45000, stop);
  const connected = once(request, 'response');
  request.on('error', () => {});
  request.end();
  try {
    const [source] = await connected;
    if (!active()) throw invalid();
    if (source.statusCode !== 200) {
      if (!path) throw invalid();
      res.writeHead(source.statusCode >= 400 && source.statusCode < 600 ? source.statusCode : 502,
        { 'cache-control':'no-store', 'content-type':'text/plain; charset=utf-8' });
      res.end('App resource unavailable');
      return true;
    }
    const headers = {'cache-control':'private, no-store, no-transform', 'x-content-type-options':'nosniff', 'x-accel-buffering':'no'};
    if (!path) {
      const entry = appPath(decodeURIComponent(source.headers['x-preview-entry']));
      res.writeHead(200, { ...headers, 'content-type':'text/event-stream' });
      res.write('data: ' + JSON.stringify({app:entry}) + '\n\n');
      for await (const _ of source) {
        if (!active() || res.destroyed) break;
        if (!res.write('data: =\n\n')) await once(res, 'drain', {signal:AbortSignal.timeout(10000)});
      }
      res.end();
      return true;
    }
    const type = source.headers['content-type'] || 'application/octet-stream';
    const mime = type.split(';')[0].trim().toLowerCase();
    if (mime === 'text/event-stream') request.setTimeout(0);
    let body = source;
    if (mime === 'text/html' || mime === 'text/css') {
      const chunks = []; let bytes = 0;
      for await (const chunk of source) {
        bytes += chunk.length;
        if (bytes > maxDocument) throw invalid();
        chunks.push(chunk);
      }
      const text = Buffer.concat(chunks).toString('utf8');
      body = [Buffer.from(mime === 'text/html' ? mountHtml(text, mount) : mountStyles(text, mount))];
    }
    if (!active() || res.destroyed) throw invalid();
    const compress = gzip && /^(?:text\/(?:html|css|javascript)|application\/(?:json|javascript))$/.test(mime);
    res.writeHead(200, {...headers, 'content-type':type, ...(compress && {'content-encoding':'gzip'})});
    if (compress) await pipeline(body, createGzip({level:2}), res);
    else await pipeline(body, res);
    return true;
  } finally {
    res.off('close', stop);
    request.destroy();
  }
}
