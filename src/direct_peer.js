// Node has no WebRTC implementation. A single sandboxed Chrome process supplies
// libwebrtc to BB1. Debugging is pipe-only. No listener, persistent browser data,
// external signaling service or third-party JS. Each connection has its own
// incognito context (and therefore independent long-lived SSE socket budget).
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { cleanDescription } from '../web/direct-protocol.js';

function chrome() {
  const profile = mkdtempSync(join(tmpdir(), 'supercalm-rtc-'));
  const proc = spawn(process.env.AIOS_RTC_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ['--headless', '--no-proxy-server', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-extensions', '--disable-sync', '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--remote-debugging-pipe', '--user-data-dir=' + profile, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      env: { HOME: process.env.HOME, TMPDIR: tmpdir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } });
  const calls = new Map(), sessions = new Map();
  let sequence = 0, buffer = '', closed = false;
  const stop = () => { if (!proc.killed) proc.kill(); };
  const cleanup = () => {
    if (closed) return;
    closed = true;
    process.off('exit', stop);
    for (const call of calls.values()) call.reject(Error('RTC endpoint stopped'));
    for (const release of sessions.values()) release();
    try { rmSync(profile, { force: true, recursive: true, maxRetries: 2 }); } catch {}
  };
  process.once('exit', stop);
  proc.once('close', cleanup);
  proc.on('error', stop);
  proc.stdio[3].on('error', stop);
  proc.stdio[4].on('error', stop);
  proc.stdio[4].setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!raw) continue;
      const message = JSON.parse(raw);
      if (message.method === 'Runtime.bindingCalled' && message.params.name === 'peerFinished')
        sessions.get(message.sessionId)?.();
      const call = calls.get(message.id);
      if (!call) continue;
      if (message.error || message.result?.exceptionDetails) call.reject(Error('RTC operation failed'));
      else call.resolve(message.result);
    }
  });
  function send(method, params = {}, sessionId) {
    if (closed || proc.killed) return Promise.reject(Error('Endpoint closed'));
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('RTC operation timed out')), 8000);
      calls.set(id, { resolve, reject, timeout });
      proc.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    }).finally(() => { clearTimeout(calls.get(id)?.timeout); calls.delete(id); });
  }
  return { send, sessions, stop, get closed() { return closed || proc.killed; } };
}

export function createDirectHost(port) {
  let browser, count = 0, idle;
  const url = 'http://127.0.0.1:' + port + '/aios/api/version';
  async function answer(input) {
    const offer = cleanDescription({ type: 'offer', sdp: input?.sdp });
    if (count >= 8) throw Error('Direct capacity reached');
    if (!browser || browser.closed) browser = chrome();
    const host = browser, proof = randomBytes(32).toString('hex');
    clearTimeout(idle); count++;
    let browserContextId, sessionId, released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(expiry);
      host.sessions.delete(sessionId);
      if (browserContextId) host.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
      if (!--count) idle = setTimeout(() => browser.stop(), 30000).unref();
    };
    const expiry = setTimeout(release, 60 * 60 * 1000).unref();
    try {
      ({ browserContextId } = await host.send('Target.createBrowserContext', { disposeOnDetach: true }));
      const { targetId } = await host.send('Target.createTarget', { url: 'about:blank', browserContextId });
      ({ sessionId } = await host.send('Target.attachToTarget', { targetId, flatten: true }));
      host.sessions.set(sessionId, release);
      const invoke = (method, params) => host.send(method, params, sessionId);
      await invoke('Runtime.enable');
      await invoke('Runtime.addBinding', { name: 'peerFinished' });
      await invoke('Page.navigate', { url });
      const evaluate = async expression => (await invoke('Runtime.evaluate', {
        expression, returnByValue: true, awaitPromise: true,
      })).result.value;
      for (let i = 0; await evaluate('location.href') !== url; i++) {
        if (i >= 50) throw Error('Endpoint unavailable');
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      // Only the validated SDP string and random challenge are serialized.
      const answer = await evaluate('import("/aios/direct-endpoint.js").then(m=>m.accept(' +
        JSON.stringify(offer) + ',' + JSON.stringify(proof) + '))');
      return { answer, proof };
    } catch (error) { release(); throw error; }
  }
  return { answer, close() { clearTimeout(idle); browser?.stop(); } };
}

// Chromium may transparently repeat a POST on a pooled loopback socket if
// response headers were lost. Reject the second attempt before routing it.
// This ID is a replay guard only. It never grants permission.
const writes = new Map();
export function repeatedWrite(req) {
  const id = req.headers['x-supercalm-write'];
  if (!id || req.method === 'GET') return false;
  const now = Date.now();
  if (!/^[a-f0-9-]{36}$/.test(id)) return true;
  for (const [key, until] of writes) {
    if (until > now) break;
    writes.delete(key);
  }
  if (writes.has(id) || writes.size >= 16384) return true;
  writes.set(id, now + 60000);
  return false;
}
