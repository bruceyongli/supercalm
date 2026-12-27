import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
const assets = new Map(['story-view.js', 'story-request.js', 'common.js', 'session-indicator.js', 'provider-issue.js', 'markdown-inline.js', 'file-reference.js', 'tts-player.js',
  'report-player.js', 'voice-stream.js', 'vendor/omni/omni-speech.mjs', 'vendor/omni/voice-core.mjs']
  .map(name => ['/' + name, readFileSync(new URL('../web/' + name, import.meta.url))]));
const calls = []; let legacyCalls = 0;
const script = '版本 1.2 已发布，中文报告保持中文，收到第一段语音就开始播放。';
let mode = 'unavailable', streams = 0, held;
const packet = index => 'event: audio\ndata: ' + JSON.stringify({
  engine: 'ming', backend: 'gb10-cuda', precision: 'BF16', streaming: 'ming-pcm16', sample_rate: 44100,
  model: 'inclusionAI/Ming-3.0-tts-0.5B', voice: '灵小柔', index, audio: Buffer.alloc(88200).toString('base64'),
}) + '\n\n';
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://fixture').pathname;
  if (assets.has(path)) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(assets.get(path)); return; }
  if (path === '/voicemode.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end('export function stopVoiceMode() {} export async function startVoiceMode(options) { await fetch("/fixture-start", {method:"POST",body:JSON.stringify(options)}); }'); return;
  }
  if (path === '/fixture-start') { let text = ''; for await (const chunk of req) text += chunk; calls.push(JSON.parse(text)); res.end('{}'); return; }
  if (mode !== 'unavailable' && path.endsWith('/voice-report')) {
    res.end(JSON.stringify({ status: 'ready', language: 'zh', parts: mode === 'multi' ? [script, script] : [script] })); return;
  }
  if (path === '/api/tts/stream') {
    let body = ''; for await (const chunk of req) body += chunk;
    assert.equal(JSON.parse(body).text, script.replace('1.2', '1点2'));
    streams++;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(packet(0)); held = res;
    if (mode === 'multi') res.end('event: done\ndata: {"frames":1}\n\n');
    return;
  }
  if (path.includes('voice-report') || path.includes('/tts')) { legacyCalls++; res.writeHead(500); res.end(); return; }
  if (path === '/api/session/s_voice/story') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ sessionId: 's_voice', status: 'waiting', events: [
      { kind: 'report', ts: 5, body: 'The previous round is finished.' },
      { kind: 'you', ts: 8, body: 'Improve the current voice report.' },
      { kind: 'report', ts: 10, body: 'The new voice answer now streams immediately. You can ask for details.' },
    ], meta: { source: 'transcript', file: '/fixture.jsonl' } })); return;
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<div id="story"></div><script type="module">const story=await import("/story-view.js");story.initStoryView({sessionId:"s_voice",panel:document.querySelector("#story")});</script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.locator('[data-story-listen]').last().waitFor();
  assert.deepEqual(await page.locator('[data-story-listen]').allTextContents(), ['Listen', 'Listen']);
  await page.locator('[data-story-listen]').last().click();
  await page.locator('.story-narration [data-retry]').waitFor();
  assert.equal(legacyCalls, 1, 'unavailable explanation does not silently start voice mode');
  assert.equal(calls.length,0);
  await page.locator('.story-narration [data-follow]').click();
  for (let n = 0; !calls.length && n < 100; n++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(calls, [{ focusSessionId: 's_voice', source: 'session-explain', reportTs: 10 }], 'the chosen Story report enters the same interactive assistant');
  assert.equal(legacyCalls, 1, 'follow-up does not retry a failed inline request');
  mode = 'ready';
  const listen = page.locator('[data-story-listen]').last();
  const toggle = page.locator('.voice-stream button');
  const seek = page.locator('.voice-stream input');
  await listen.click();
  await page.waitForFunction(() => document.querySelector('.voice-stream input')?.valueAsNumber > 0.05);
  assert.equal(held.writableEnded, false, 'playback clock advances while final frames are withheld');
  assert.equal(await page.locator('.story-narration p').textContent(), script);
  await toggle.click();
  assert.equal(await toggle.textContent(), 'Play');
  held.end(packet(1) + 'event: done\ndata: {"frames":2}\n\n');
  await page.waitForFunction(() => document.querySelector('.voice-stream input').max === '2');
  await seek.evaluate(input => {
    input.value = 1.7;
    for (const type of ['input', 'change']) input.dispatchEvent(new Event(type));
  });
  await toggle.click();
  await page.getByRole('button', { name: 'Replay', exact: true }).waitFor();
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('.voice-stream input').valueAsNumber < 1);
  assert.equal(streams, 1, 'pause, seek and replay use the same audio');
  await listen.click();
  await listen.click();
  await page.waitForFunction(() => document.querySelector('.voice-stream input')?.valueAsNumber > 0.05);
  held.end();
  await page.locator('.story-narration [data-retry]').waitFor();
  assert.equal(streams, 2);
  assert.equal(legacyCalls, 1, 'unexpected EOF never regenerates the report');
  await page.locator('.story-narration [data-retry]').click();
  await toggle.waitFor();
  await listen.click();
  for (let n = 0; !held.destroyed && n < 100; n++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(held.destroyed, 'closing the report cancels the upstream response');
  mode = 'multi';
  await listen.click();
  await page.getByText('Part 2 of 2', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Replay', exact: true }).waitFor();
  assert.equal(streams, 5, 'each part is fetched only once and plays through its tail');
  await page.evaluate(async () => (await import('/tts-player.js')).stopAllPlayback());
  assert.equal(await page.locator('.story-narration').count(), 0);
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
console.log('voice_report_playback_browser.test ok');
