// Importable inside the agent's existing browser check. No browser launch, TCP
// listener, upstream URL, credential handoff or remote input. The app keeps
// rendering (including SSE) in its own authenticated, dedicated browser tab.
import { randomBytes } from 'node:crypto';
import { createServer, createConnection } from 'node:net';
import { chmod, lstat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { once } from 'node:events';

const MAX_FRAME = 2 * 1024 * 1024;
const validFrame = b => b.length >= 4 && b.length <= MAX_FRAME && b.readUInt16BE(0) === 0xffd8 && b.readUInt16BE(b.length - 2) === 0xffd9;
const fail = () => Error('Live preview unavailable');

function address(tmp, id) {
  if (!isAbsolute(tmp) || !/^[a-f0-9]{12}$/.test(id)) throw fail();
  const full = join(tmp, '.v-' + id);
  const short = relative(process.cwd(), full);
  const max = process.platform === 'darwin' ? 103 : 107;
  const path = Buffer.byteLength(full) <= max ? full : short;
  // Reject overlong socket names before Node can silently shorten them to the same address.
  if (Buffer.byteLength(path) > max) throw Error('Preview socket path too long');
  return path;
}

function tabReader(page, send) {
  if (page && !send) return {
    current: () => ({ url: new URL(page.url()).href }),
    capture: () => page.screenshot({type:'jpeg', quality:78, scale:'css', timeout:8000}),
  };
  if (!page && typeof send === 'function') return {
    current: async () => {
      const frame = (await send('Page.getFrameTree', {})).frameTree.frame;
      return { url: new URL(frame.url).href, frame: frame.id, loader: frame.loaderId };
    },
    capture: async () => Buffer.from((await send('Page.captureScreenshot', {format:'jpeg', quality:78, fromSurface:true})).data,'base64'),
  };
  throw Error('Pass a Playwright page or a tab-scoped Chrome DevTools send function');
}

// The stream ID only distinguishes publishers. Operator auth is required on
// every connection, even if the link was copied out of the original session.
export async function shareLivePreview({ page, send, minutes = 30 } = {}) {
  const sid = process.env.AIOS_SESSION_ID, root = process.env.AIOS_SESSION_STORAGE;
  if (!/^s_[\w-]+$/.test(sid || '') || !root || !Number.isFinite(minutes) || minutes <= 0 || minutes > 120)
    throw Error('A managed session and a duration up to 120 minutes are required');
  const reader = tabReader(page, send);
  const tab = await reader.current();
  const initial = new URL(tab.url);
  if (!['http:', 'https:'].includes(initial.protocol) || !['127.0.0.1','localhost','[::1]'].includes(initial.hostname)
      || initial.username || initial.password) throw Error('Only an already open loopback app tab can be shared');
  const id = randomBytes(6).toString('hex');
  const path = address(join(root, 'tmp'), id);
  const clients = new Set();
  let done, timer, expiry, captureTimeout, busy = false, stopped = false;
  const closed = new Promise(resolve => { done = resolve; });
  const navigated = frame => { if (frame === page.mainFrame()) close(); };
  const close = () => {
    if (stopped) return closed;
    stopped = true;
    clearTimeout(expiry); clearTimeout(timer); clearTimeout(captureTimeout);
    page?.off?.('close', close);
    page?.off?.('crash', close);
    page?.off?.('framenavigated', navigated);
    for (const socket of clients) socket.destroy();
    server.close(() => done());
    return closed;
  };
  const samePage = async () => {
    const next = await reader.current();
    if (tab.url !== next.url || tab.frame !== next.frame || tab.loader !== next.loader) throw fail();
  };
  const tick = async () => {
    if (stopped || busy || !clients.size) return;
    busy = true;
    captureTimeout = setTimeout(close, 10000);
    try {
      await samePage();
      const jpeg = await reader.capture();
      await samePage();
      if (!validFrame(jpeg)) throw fail();
      if (!stopped) {
        const line = jpeg.toString('base64') + '\n';
        for (const socket of clients) if (!socket.writableNeedDrain) socket.write(line);
      }
    } catch { close(); }
    finally {
      busy = false;
      clearTimeout(captureTimeout);
      if (!stopped && clients.size) timer = setTimeout(tick, 1000);
    }
  };
  const server = createServer(socket => {
    socket.on('error', () => socket.destroy());
    if (stopped || clients.size >= 2) return socket.destroy();
    socket.on('data', () => socket.destroy()); // one-way, no control channel
    socket.once('close', () => { clients.delete(socket); if (!clients.size) clearTimeout(timer); });
    clients.add(socket);
    if (clients.size === 1) void tick();
  });
  await once(server.listen(path), 'listening');
  try { await chmod(path, 0o600); } catch (error) { await close(); throw error; }
  server.on('error', close);
  page?.once?.('close', close);
  page?.once?.('crash', close);
  page?.on?.('framenavigated', navigated);
  if (page?.isClosed?.()) { await close(); throw fail(); }
  const expiresAt = Date.now() + Math.round(minutes * 60000);
  expiry = setTimeout(close, expiresAt - Date.now());
  return { href: '/aios/live-preview.html?session=' + sid + '&id=' + id, expiresAt, closed, close };
}

// Accept only bounded JPEG frames from the session's own socket. No request
// headers or bytes can reach the publisher. Never cache a final frame as live.
export async function streamLivePreview(res, tmp, id, active) {
  const path = address(tmp, id);
  const info = await lstat(path);
  if (!info.isSocket() || info.uid !== process.getuid() || (info.mode & 0o077) || !active() || res.destroyed) throw fail();
  const socket = createConnection(path);
  res.once('close', () => socket.destroy());
  socket.setTimeout(13000, () => socket.destroy(fail()));
  let pending = '', previous;
  socket.setEncoding('latin1');
  try {
    for await (const chunk of socket) {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      if (pending.length > Math.ceil(MAX_FRAME / 3) * 4) throw fail();
      for (const line of lines) {
        const jpeg = Buffer.from(line, 'base64');
        if (!validFrame(jpeg) || jpeg.toString('base64') !== line || !active() || res.destroyed) throw fail();
        if (!res.headersSent) res.writeHead(200, {
          'content-type':'text/event-stream', 'cache-control':'private, no-store, no-transform',
          'x-content-type-options':'nosniff', 'x-accel-buffering':'no',
        });
        const value = previous === line ? '=' : line;
        previous = line;
        if (!res.write('data: ' + value + '\n\n')) await once(res, 'drain', { signal: AbortSignal.timeout(10000) });
      }
    }
  } finally { socket.destroy(); }
  if (!res.headersSent) throw fail();
  res.end();
}
