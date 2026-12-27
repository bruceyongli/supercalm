import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { createDirectHost, repeatedWrite } from '../src/direct_peer.js';
import { allowed, directAddress } from '../web/direct-protocol.js';

for (const path of ['https://other/', '/aios/api/direct/offer', '/aios/api/session/s_x/../input',
  '/aios/api/session/s_x%2fother/input', '/aios/api/session/s_x/integrate', '/aios/api/capability/mint',
  '/aios/api/session/s_x/kill']) {
  for (const method of ['GET', 'POST']) assert.equal(allowed(method, path), false);
}
// Verify the whole RFC 6598 prefix and its two adjacent ranges.
for (let octet = 63; octet <= 128; octet++) {
  const address = [100, octet, 0, 1].join('.');
  assert.equal(directAddress(address), octet === 63 || octet === 128);
  assert.equal(directAddress('::ffff:' + address), false);
}
for (const ip of ['fd7a:115c:a1e0::99', '127.0.0.1', '::1'])
  assert.equal(directAddress(ip), false);
if (!existsSync(process.env.AIOS_RTC_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')) {
  console.log('RTC endpoint browser not installed. Policy checks passed.');
  process.exit(0);
}
let host, writes = 0, directOffers = 0;
const app = createServer(async (req, res) => {
  if (repeatedWrite(req)) { res.writeHead(409); return res.end(); }
  const path = req.url.split('?')[0];
  if (path === '/aios/') {
    res.setHeader('content-type', 'text/html');
    return res.end('<base href="/aios/"><script type=module>import {connectWorkspace} from "./direct.js"; connectWorkspace(); window.events=new EventSource("api/events"); events.addEventListener("update",e=>window.update=e.data);</script>');
  }
  if (/^\/aios\/direct(?:-protocol|-endpoint)?\.js$/.test(path)) {
    res.setHeader('content-type', 'text/javascript');
    return res.end(await readFile('web/' + path.split('/').at(-1)));
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  if (path === '/aios/api/direct/offer') {
    directOffers++;
    try {
      const answer = await host.answer(JSON.parse(body));
      assert.doesNotMatch(answer.answer.sdp, /typ relay/);
      return res.end(JSON.stringify(answer));
    } catch (error) { console.error(error); res.writeHead(503); return res.end(); }
  }
  if (path === '/aios/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const timer = setInterval(() => res.write('event: update\ndata: ' + Date.now() + '\n\n'), 150);
    res.on('close', () => clearInterval(timer));
    return;
  }
  if (path === '/aios/api/tts/stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-aios-voice-resumable': '1' });
    res.write('event: text\ndata: 中文\n\n');
    return setTimeout(() => res.end('event: done\ndata: {}\n\n'), 200);
  }
  if (path === '/aios/api/session/s_fixture/input') {
    writes++;
    if (body.toString() === 'lost') return res.destroy();
    return res.end(body);
  }
  if (path === '/aios/api/transcribe') return res.end(body);
  if (path === '/aios/api/session/s_fixture/story') return res.end('story');
  if (path === '/aios/api/version') { res.setHeader('content-type', 'application/json'); return res.end('{}'); }
  res.writeHead(404); res.end();
});
await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
host = createDirectHost(app.address().port);
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.on('pageerror', e => console.error(e.message));
  await page.addInitScript(() => {
    const Native = RTCPeerConnection;
    window.RTCPeerConnection = class extends Native {
      constructor(config) { super(config); window.testPc = this; }
    };
    window.addEventListener('supercalm-transport', () => console.log(window.supercalmTransport));
  });
  page.on('console', message => console.log(message.text().slice(0, 140)));
  await page.goto('http://127.0.0.1:' + app.address().port + '/aios/');
  await page.waitForFunction(() => window.supercalmTransport?.startsWith('WebRTC'), null, { timeout: 18000 });
  await page.waitForFunction(async () => Number.isFinite(await window.supercalmDirectRtt()));
  let blocked = 0;
  await page.route('**/aios/api/**', route => { blocked++; return route.abort(); });
  const result = await page.evaluate(async () => {
    const before = window.update;
    const story = await (await fetch('api/session/s_fixture/story?cursor=1')).text();
    const response = await fetch('api/tts/stream', { method: 'POST', body: '{}' });
    const stream = await response.text();
    const audio = new Uint8Array(700000).fill(71);
    const received = new Uint8Array(await (await fetch('api/transcribe', { method: 'POST', body: new Blob([audio], { type: 'audio/webm' }) })).arrayBuffer());
    const input = await (await fetch('api/session/s_fixture/input', { method: 'POST', body: '你好' })).text();
    return { story, stream, input, via: response.headers.get('x-supercalm-transport'), resume: response.headers.get('x-aios-voice-resumable'),
      bytes: received.length, valid: received.every(x => x === 71), events: !!window.update && window.update !== before };
  });
  assert.deepEqual(result, { story: 'story', stream: 'event: text\ndata: 中文\n\nevent: done\ndata: {}\n\n',
    input: '你好', via: 'webrtc', resume: '1', bytes: 700000, valid: true, events: true });
  assert.equal(blocked, 0);
  await page.unroute('**/aios/api/**');
  assert.equal(await page.evaluate(() => fetch('api/session/s_fixture/input', { method: 'POST', body: 'lost' }).then(r => r.status === 409, () => true)), true);
  assert.equal(writes, 2);
  await page.evaluate(() => window.testPc.close());
  await page.waitForFunction(() => window.supercalmTransport.startsWith('HTTPS fallback'), null, { timeout: 10000 });
  assert.equal(await page.evaluate(() => window.supercalmDirectRtt()), null);
  assert.equal(await page.evaluate(async () => (await fetch('api/version')).headers.get('x-supercalm-transport')), null);
  assert.equal(await page.evaluate(async () => (await fetch('api/session/s_fixture/story')).text()), 'story');
  assert.equal(directOffers, 1);
  await page.waitForFunction(() => window.supercalmTransport.startsWith('WebRTC direct'), null, { timeout: 22000 });
  assert.equal(directOffers, 2, 'a lost peer reconnects automatically without a page reload');
  assert.equal(await page.evaluate(async () => (await fetch('api/version')).headers.get('x-supercalm-transport')), 'webrtc');
  assert.equal(writes, 2, 'reconnection does not replay writes');
  console.log('direct_peer_browser.test ok');
} finally {
  await browser.close();
  host.close(); app.closeAllConnections(); app.close();
}
