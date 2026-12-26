import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from 'playwright';

// The direct peer test checks the real ICE link. Here, gate each network event
// independently to reproduce a transfer breaking mid-reply with deterministic audio.
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('https://voice.test/**', route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (!file) return route.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width">' });
    if (!/^[\w./-]+\.(?:m?js|css)$/.test(file) || file.includes('..')) return route.abort();
    return route.fulfill({ path: join('web', file), contentType: file.endsWith('.css') ? 'text/css' : 'text/javascript' });
  });
  await page.goto('https://voice.test/');
  await page.evaluate(async () => {
    window.supercalmTransport = 'WebRTC direct · UDP · host / prflx';
    window.supercalmDirectRtt = async () => 18;
    window.attempts = []; window.probes = 0;
    window.addEventListener('supercalm-reconnect', () => { window.retryClicked = true; });
    const { openAssistant } = await import('./voice-assistant.js');
    const encode = new TextEncoder();
    window.send = (id, event, data) => window.writer.enqueue(encode.encode('id: ' + id + '\nevent: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'));
    window.packet = index => ({ index, streaming:'ming-pcm16', engine:'ming', backend:'gb10-cuda',
      precision:'BF16', sample_rate:44100, model:'inclusionAI/Ming-3.0-tts-0.5B', voice:'灵小柔', audio:btoa('\0'.repeat(44100)) });
    window.fetch = async (path, init) => {
      if (path === 'api/version') { window.probes++; return Response.json({}); }
      if (path.endsWith('/profile')) return Response.json({ asr: { ready:true }, llm: { ready:true }, tts: { ready:true } });
      if (path.endsWith('/threads')) return Response.json({ threads: [], agenda: [] });
      if (path.endsWith('/start')) return Response.json({ voiceId:'test', confirmationRequired:true, streamInput:false });
      if (!path.endsWith('/converse')) return Response.json({});
      window.attempts.push(JSON.parse(init.body));
      const headers = { 'content-type':'text/event-stream', 'x-aios-voice-resumable':'1' };
      if (window.attempts.length === 1) headers['x-supercalm-transport'] = 'webrtc';
      return new Response(new ReadableStream({ start(c) { window.writer = c; } }), { headers });
    };
    openAssistant({ controller: new AbortController() });
  });
  const dialog = page.locator('dialog.va');
  const shot = async name => {
    if (process.env.AIOS_VOICE_VISUAL_DIR) await dialog.screenshot({ path: join(process.env.AIOS_VOICE_VISUAL_DIR, name + '.png') });
  };
  await dialog.locator('.va-info summary').click();
  await page.waitForFunction(() => document.querySelector('[data-route]').textContent === 'WebRTC');
  assert.equal(await dialog.locator('[data-delay]').innerText(), '18 ms');
  assert.equal(await dialog.locator('[data-buffer]').innerText(), 'Waiting for audio');
  assert.equal(await page.evaluate(() => window.probes), 0);
  await page.evaluate(() => {
    send(1, 'text', { delta:'The mobile dashboard is ready. ' });
    send(2, 'audio', packet(0));
    send(3, 'audio', packet(1));
  });
  await page.waitForFunction(() => document.querySelector('.va').dataset.phase === 'speaking');
  await shot('diagnostics-direct');
  await page.waitForFunction(() => document.querySelector('[data-buffer]').textContent === 'Buffering…');
  await page.evaluate(() => {
    window.supercalmTransport = 'HTTPS fallback · direct path unavailable';
    window.dispatchEvent(new Event('supercalm-transport'));
  });
  await page.waitForFunction(() => document.querySelector('[data-delay]').textContent.endsWith('ms'));
  assert.equal(await dialog.locator('[data-route]').innerText(), 'WebRTC', 'a change to the workspace does not relabel an existing stream');
  assert.equal(await dialog.locator('[data-link]').innerText(), 'HTTPS fallback');
  await dialog.locator('[data-reconnect]').click();
  assert.equal(await page.evaluate(() => window.retryClicked), true);
  await page.evaluate(() => window.writer.close());
  await page.waitForFunction(() => attempts.length === 2);
  await page.evaluate(() => {
    send(3, 'audio', packet(1));
    send(4, 'text', { delta:'Would you like to review it?' });
    send(5, 'audio', packet(2));
    send(6, 'done', { text:'The mobile dashboard is ready. Would you like to review it?' });
    window.writer.close();
  });
  await page.waitForFunction(() => document.querySelector('.va').dataset.phase === 'idle');
  assert.equal(await dialog.locator('[data-route]').innerText(), 'WebRTC → HTTPS');
  assert.equal(await dialog.locator('[data-retries]').innerText(), '1');
  assert.match(await dialog.locator('[data-gaps]').innerText(), /^1 · max /);
  const [first, second] = await page.evaluate(() => window.attempts);
  assert.equal(second.requestId, first.requestId);
  assert.equal(second.afterEvent, 3);
  assert.equal(second.resume, true);
  await shot('diagnostics-fallback');
  await page.setViewportSize({ width: 320, height: 650 });
  assert.ok(await dialog.locator('.va-info').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await dialog.locator('[data-close]').click();
  assert.deepEqual(errors, []);
  console.log('voice_diagnostics_browser.test ok');
} finally { await browser.close(); }
