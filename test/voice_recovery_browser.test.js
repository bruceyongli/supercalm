import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createVoiceControlReplay } from '../src/voice_control_replay.js';
import { wavFromPcm } from '../src/tts_native.js';
import { updateFixture } from './fixtures/voice_update.mjs';

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const ledger = createVoiceControlReplay(), actions = [];
  let starts = 0, handled = 0, stops = 0;
  await updateFixture(page, (method, body) => {
    if (method === 'start') {
      if (++starts === 2) return {status:503, json:{error:'fixture startup unavailable'}};
      return {json:{voiceId:'voice-'+starts, preparationId:'ready', confirmationRequired:true,
        current:{reportId:100}, actionKey:'key-'+starts, say:'First report is ready.'}};
    }
    if (method === 'action') {
      actions.push(body);
      if (actions.length === 1) return {status:409,json:{error:'The displayed report changed.'}};
      const cached = ledger.get('action',body);
      if (cached) return {json:cached};
      handled++;
      ledger.record('action',body,200,{status:'dismissed'});
      return {status:503,json:{error:'Acknowledgement lost after processing'}};
    }
    if (method === 'stop') stops++;
  });
  const tone = Buffer.alloc(72000); // 1.5 seconds: retain a measurable plateau under parallel browser load
  for (let i = 0; i < tone.length / 2; i++) tone.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 440 / 24000) * 16000), i * 2);
  const pitch = await page.evaluate(async frame => {
    const { createPcmQueue } = await import('./voice-stream.js');
    const context = new window.AudioContext({ sampleRate: 24000 });
    await context.resume();
    const analyser = context.createAnalyser(); analyser.fftSize = 2048; analyser.connect(context.destination);
    const observed = { get state() { return context.state; }, get currentTime() { return context.currentTime; },
      destination: analyser, createBuffer: context.createBuffer.bind(context), createBufferSource: context.createBufferSource.bind(context) };
    const queue = createPcmQueue(observed, { rate: 1.75 });
    queue.push(frame); queue.setRate(1.75); queue.seal();
    // Observe actual audio, not one arbitrary wall-clock instant. Concurrent
    // browser suites can delay the 800ms timer beyond a short tone's ending.
    // A silent buffer must still FAIL; a sped-up 770Hz signal must still FAIL.
    const samples = new Float32Array(analyser.fftSize), deadline = performance.now() + 4000;
    while (performance.now() < deadline) {
      analyser.getFloatTimeDomainData(samples);
      if (samples.filter(sample => Math.abs(sample) > .001).length > samples.length * .95) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    let crossings = 0;
    for (let i = 0; i < samples.length - 1; i++) if (samples[i] <= 0 && samples[i + 1] > 0) crossings++;
    queue.stop(); analyser.disconnect(); await context.close();
    return crossings * context.sampleRate / samples.length;
  }, { index: 0, audio: wavFromPcm(tone).toString('base64'), model: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice', engine: 'qwen', backend: 'faster-ggml',
    precision: 'BF16', streaming: 'native-pcm-frames', voice: 'Ryan', prosody_profile: 'steady-v3',
    phrase_index: 0, frame_index: 0, native_startup_one_frames: 2 });
  assert.ok(Math.abs(pitch - 440) < 10, `real WebAudio must retain 440Hz, not the sped-up 770Hz voice (${pitch})`);

  await page.click('#open');
  await page.waitForFunction(() => window.clip);
  await page.evaluate(() => window.clip.onended());
  await page.click('[data-dismiss]');
  await page.click('[data-confirm]');
  await page.getByText('The displayed report changed.').waitFor();
  assert.equal(handled, 0, 'stale dismiss never changes another report');
  assert.equal(actions.length, 1, 'no automatic retry of a stale click');
  await page.click('[data-cancel]');
  await page.click('[data-dismiss]');
  await page.click('[data-confirm]');
  await page.getByText('Acknowledgement lost after processing').waitFor();
  assert.equal(handled, 1);
  assert.equal(await page.evaluate(() => window.voice.isVoiceModeActive()), true);
  for (const viewport of [{width:390,height:844},{width:1024,height:768},{width:1440,height:900}]) {
    await page.setViewportSize(viewport);
    const button = await page.locator('[data-confirm]').boundingBox();
    assert.ok(button.x >= 0 && button.x+button.width <= viewport.width && button.y+button.height <= viewport.height);
    assert.ok((await page.locator('[data-status]').boundingBox()).height <= 100);
  }
  await page.click('[data-confirm]');
  await page.locator('h2').filter({hasText:'Report dismissed'}).waitFor();
  assert.equal(actions.length, 3);
  assert.deepEqual(actions[1],actions[2], 'manual retry reuses the request and exact report');
  assert.equal(actions[2].reportId,100);
  assert.equal(actions[2].sessionId,'first');
  assert.equal(handled,1);
  const stopped = page.waitForResponse(r=>r.url().endsWith('/voice/stop'));
  await page.click('[data-close]'); await stopped;
  await page.evaluate(() => window.update);
  assert.equal(stops,1);
  await page.click('#open');
  await page.getByText('fixture startup unavailable').waitFor();
  assert.equal(await page.evaluate(() => window.voice.isVoiceModeActive()),true);
  await page.click('[data-close]');
  await page.evaluate(() => window.update);
  assert.deepEqual(await page.evaluate(() => window.ended),['closed','closed']);
  console.log('voice_recovery_browser.test ok');
} finally { await browser.close(); }
