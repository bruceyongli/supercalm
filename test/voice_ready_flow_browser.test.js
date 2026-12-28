import assert from 'node:assert/strict';
import { createServer as httpServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { NATIVE_TTS_MODEL, wavFromPcm } from '../src/tts_native.js';

const scratch = mkdtempSync(join(tmpdir(), 'aios-ready-voice-'));
const socket = `aios-ready-voice-${process.pid}`;
const realTmux = spawnSync('which', ['tmux'], { encoding: 'utf8' }).stdout.trim();
const wrapper = join(scratch, 'tmux.sh');
writeFileSync(wrapper, `#!/bin/sh\nexec '${realTmux}' -L '${socket}' "$@"\n`, { mode: 0o700 });
const cert = join(scratch, 'cert.pem'), key = join(scratch, 'key.pem');
assert.equal(spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-keyout', key, '-out', cert, '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' }).status, 0);
const originalCA = getCACertificates('default');
setDefaultCACertificates([...originalCA, readFileSync(cert, 'utf8')]);
const trace = [];
let releaseModel, releaseAudio;
const modelGate = new Promise(resolve => { releaseModel = resolve; });
const audioGate = new Promise(resolve => { releaseAudio = resolve; });
const readBody = async req => { let body = ''; for await (const chunk of req) body += chunk; return JSON.parse(body); };
const sttTakes = [{ text: '为什么之前中文输入不工作', language: 'auto' }, { text: 'How was it fixed?', language: 'auto' }];
let streamBehavior = null;
let conversationBehavior = null;
let heldDialogue = null;
const microphoneId = 'a9'.repeat(16);
let microphoneReader, microphoneSequence = 0;
const model = httpServer(async (req, res) => {
  const body = await readBody(req);
  if (body.messages[0].content.includes('hands-free project lead')) {
    const userText = body.messages.at(-1).content;
    const sourceResolved = body.messages[0].content.includes('The delay came from generating the briefing after Accept.');
    trace.push({ event: 'conversation', userText, sourceResolved, workload: req.headers['x-spark-workload'],
      bilingualPrompt: body.messages[0].content.includes('switch freely between Chinese and English') });
    if (heldDialogue?.text === userText) {
      const held = heldDialogue; held.started = true;
      res.on('close', () => { held.cancelled = true; held.release(); });
      await held.gate;
      if (res.destroyed) return;
    }
    res.writeHead(200, { 'content-type': 'application/json', 'x-spark-workload': 'voice', 'x-spark-queue-wait-ms': '1' });
    const say = /\p{Script=Han}/u.test(userText)
      ? '之前浏览器的英文设置被当成了唯一的语音语言。现在中英文都允许自动识别，报告和音频也会在来电前准备好。'
      : 'Both Chinese and English are now allowed automatically. The linked plan also says to prepare the briefing and audio before ringing.';
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ say, action: 'await', message: '' }) } }] }));
    return;
  }
  trace.push({ event: 'model', workload: req.headers['x-spark-workload'], model: body.model, style: body.spark_response_style,
    sourceResolved: body.messages.at(-1).content.includes('The delay came from generating the briefing after Accept.') });
  await modelGate;
  res.writeHead(200, { 'content-type': 'application/json', 'x-spark-workload': 'voice', 'x-spark-queue-wait-ms': '1' });
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ topic: 'Ready voice updates', kind: 'review',
    identity: 'fixture', module: 'Voice Assistant', workstream: 'Ready before ringing', request: 'Prepare useful reports before interrupting the owner.',
    updates: [{ requested: 'No waiting after Accept', latest: 'The briefing and audio are ready before the call appears.' }],
    quick: 'No wait after answering.', standard: 'The delay came from generating the briefing after Accept. It is prepared before ringing now.',
    spoken: 'The briefing and audio are prepared before the call appears, so answering no longer leaves you waiting.', needs: '', options: [] }) } }] }));
});
const spark = httpServer(async (req, res) => {
  assert.equal(req.headers.authorization, 'Bearer private-fixture', 'voice transport retains server-side proxy authentication');
  if (req.url === '/v1/voice/profile') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ asr: { ready: true }, llm: { ready: true }, tts: { ready: true, supported_voices: ['auto'], streaming: 'ming-pcm16' }, extensions: { streaming_input: { protocol: 'omni-voice-stream-v1', modes: { asr_only: { asr_only: true, llm_tts: false } } } } })); return;
  }
  if (req.url.startsWith('/v1/voice/sessions')) {
    if (req.method === 'GET') {
      microphoneReader = res;
      res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders();
      res.write('id: 1\nevent: session_ready\ndata: {"asr_only":true}\n\n'); return;
    }
    const body = await readBody(req);
    const reply = value => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
    if (req.method === 'DELETE') {
      trace.push({ event: 'microphone-cancel' }); microphoneReader?.end();
      // Do not block the final transcript's /turn handoff behind a slow stop ACK.
      await new Promise(resolve => setTimeout(resolve, 400));
      return reply({ stopped: true });
    }
    if (req.url.endsWith('/audio')) return reply({ next_sequence: ++microphoneSequence });
    if (req.url.endsWith('/commit')) {
      reply({ committed: true });
      microphoneReader.end('id: 2\nevent: transcript_final\ndata: {"text":"What changed in the plan?","asr_only":true,"segment_id":0}\n\nid: 3\nevent: done\ndata: {"text":"What changed in the plan?","asr_only":true,"llm_calls":0,"tts_calls":0,"audio_frames":0}\n\n'); return;
    }
    assert.equal(body.asr_only, true); assert.equal(body.history, undefined); assert.equal(body.voice, undefined);
    trace.push({ event: 'microphone-start', recognitionOnly: body.asr_only });
    return reply({ session_id: microphoneId, protocol: 'omni-voice-stream-v1', asr_only: true,
      continuous: false, input_mode: 'asr-only', max_audio_seconds: 30,
      reconnect: { event_ids: true, idempotent_audio: true, idempotent_commit: true, max_ms: 45000 } });
  }
  if (req.url === '/v1/audio/transcriptions') {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const field = name => body.toString('utf8').match(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`))?.[1];
    assert.equal(field('model'), undefined, 'the file service selects the engine');
    assert.equal(field('polish'), undefined);
    assert.equal(field('processing'), 'raw', 'recognition alone must not start a language model');
    const take = sttTakes.shift();
    trace.push({ event: 'stt', language: field('language'), prompt: field('prompt'),
      wavUploaded: body.includes(Buffer.from('RIFF')), text: take.text, detected: take.language });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...take, raw_text: take.text }));
    return;
  }
  const body = await readBody(req);
  assert.equal(body.engine, undefined); assert.equal(body.voice, undefined);
  if (!body.tts_only) {
    const context = body.history?.map(row => row.content).join('\n') || '';
    const zh = body.text.startsWith('为什么');
    const first = conversationBehavior?.replies?.shift() || conversationBehavior?.reply || (context.includes('graphite with a mint') ? 'We chose graphite for the Juniper panel.' : zh ? '现在中英文都允许自动识别。' : 'Chinese and English are now both allowed.');
    const second = conversationBehavior?.reply ? '' : context.includes('graphite with a mint') ? ' Mint is the accent color.' : zh ? '报告已经提前准备好，你也可以继续问计划里的细节。' : 'The briefing is prepared before Accept, and you can ask about its plan.';
    if (conversationBehavior) conversationBehavior.context = context;
    trace.push({ event: 'live-conversation', projectHistory: context.includes('graphite with a mint'), route: body.llm_route,
      sourceResolved: context.includes('The delay came from generating the briefing after Accept.'),
      text: body.text, voice: body.voice, ttsOnly: body.tts_only });
    const behavior = conversationBehavior;
    if (behavior?.busy) { res.writeHead(429); res.end('{}'); return; }
    if (behavior?.unavailable) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('event: retry\ndata: {"code":"llm_unavailable","retry_after_ms":15000}\n\n');
      return;
    }
    res.on('close', () => { if (behavior) { behavior.closed = true; behavior.release?.(); } });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frame = { index: 0, audio: Buffer.alloc(88200).toString('base64'), model: NATIVE_TTS_MODEL,
      precision: 'BF16', engine: 'ming', backend: 'gb10-cuda', streaming: 'ming-pcm16', sample_rate: 44100, voice: zh ? '灵小柔' : 'US_Emma',
      phrase_index: 0, frame_index: 0, native_startup_one_frames: 2, text: first };
    res.write(`event: text\ndata: ${JSON.stringify({ delta: first, model: 'qwen38-flash-next-nvfp4' })}\n\nevent: audio\ndata: ${JSON.stringify(frame)}\n\n`);
    if (behavior?.gate) await behavior.gate;
    if (res.destroyed) return;
    if (behavior?.fail) { res.end('event: error\ndata: {"message":"fixture voice failure"}\n\n'); return; }
    res.end(`event: text\ndata: ${JSON.stringify({ delta: second, model: 'qwen38-flash-next-nvfp4' })}\n\nevent: audio\ndata: ${JSON.stringify({ ...frame, index: 1, phrase_index: 1, text: second })}\n\nevent: done\ndata: ${JSON.stringify({ text: first + second })}\n\n`);
    return;
  }
  trace.push({ event: 'tts', path: req.url, ttsOnly: body.tts_only, voice: body.voice, text: body.text,
    explicit: req.headers['x-voice-demo'], history: body.history });
  if (streamBehavior) {
    const behavior = streamBehavior;
    res.on('close', () => { behavior.closed = true; behavior.release(); });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frame = { index: 0, audio: Buffer.alloc(88200).toString('base64'), model: NATIVE_TTS_MODEL,
      precision: 'BF16', engine: 'ming', backend: 'gb10-cuda', streaming: 'ming-pcm16', sample_rate: 44100, voice: 'US_Emma',
      phrase_index: 0, frame_index: 0, native_startup_one_frames: 2, text: 'First update uses PIXY. Gimbal, not the laptop camera.' };
    res.write(`event: audio\ndata: ${JSON.stringify(frame)}\n\n`);
    await behavior.gate;
    if (res.destroyed) return;
    if (behavior.fail) res.end('event: error\ndata: {"message":"fixture interrupted generation"}\n\n');
    else res.end(`event: audio\ndata: ${JSON.stringify({ ...frame, index: 1, phrase_index: 1, text: '中文输入也能使用。' })}\n\nevent: done\ndata: ${JSON.stringify({ text: body.text })}\n\n`);
    return;
  }
  await audioGate;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  if (conversationBehavior?.unavailable) res.write(`event: text\ndata: ${JSON.stringify({ delta: body.text })}\n\n`);
  const pcm = Buffer.alloc(24000 * 2);
  const frame = { index: 0, audio: pcm.toString('base64'), model: NATIVE_TTS_MODEL, precision: 'BF16',
    engine: 'ming', backend: 'gb10-cuda', streaming: 'ming-pcm16', sample_rate: 44100, voice: 'US_Emma' };
  res.end(`event: audio\ndata: ${JSON.stringify(frame)}\n\nevent: done\ndata: ${JSON.stringify({ text: body.text })}\n\n`);
});
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
await new Promise(resolve => spark.listen(0, '127.0.0.1', resolve));
const probe = httpServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
Object.assign(process.env, { AIOS_DATA: join(scratch, 'data'), AIOS_ENV_FILE: join(scratch, 'missing.env'), AIOS_TMUX: wrapper,
  AIOS_PROXY_KEY: 'private-fixture', AIOS_PORT: String(port), AIOS_HOST: '127.0.0.1',
  AIOS_OMNI_PROXY_BASE: `http://127.0.0.1:${spark.address().port}/v1`,
  AIOS_VOICE_BRIEF_CHAIN: `${model.address().port}:voice/qwen38-flash-next-nvfp4`,
  AIOS_VOICE_CONVERSATION_CHAIN: `${model.address().port}:voice/qwen38-flash-next-nvfp4`,
  AIOS_CODEX_SESSIONS_DIR: join(scratch, 'codex'), SPARK_IP: '127.0.0.1', SPARK_HOST: 'localhost', SPARK_PORT: String(spark.address().port) });
mkdirSync(process.env.AIOS_CODEX_SESSIONS_DIR);
delete process.env.AIOS_NO_LISTEN;
const base = `http://127.0.0.1:${port}/aios/`;
let browser, store;
let cleaned = false;
function cleanup() {
  if (cleaned) return; cleaned = true;
  spawnSync(realTmux, ['-L', socket, 'kill-server'], { stdio: 'ignore', timeout: 3000 });
  setDefaultCACertificates(originalCA);
  try { store?.db.close(); } catch {}
  rmSync(scratch, { recursive: true, force: true });
}
process.once('exit', cleanup);
process.once('SIGTERM', () => { cleanup(); process.exit(143); });
process.once('SIGINT', () => { cleanup(); process.exit(130); });
try {
  const { featureReady } = await import('../src/server.js');
  await featureReady;
  store = await import('../src/store.js');
  const { setVoiceConfig } = await import('../src/model_providers.js');
  setVoiceConfig({ stt: { primary: 'spark', fallbacks: [] } });
  const doc = join(scratch, 'voice-plan.md');
  writeFileSync(doc, '# Voice readiness\nThe delay came from generating the briefing after Accept.\nPrepare text and audio before ringing.\n');
  store.createProject({ id: 'p_voice_fixture', name: 'fixture', path: scratch });
  store.createSession({ id: 's_voice_fixture', project_id: 'p_voice_fixture', tool: 'codex', tmux: 'fixture-only', status: 'waiting' });
  store.updateSession('s_voice_fixture', { category: 'review' });
  store.addMessage('s_voice_fixture', 'in', 'task', 'Explain the historical microphone change.');
  const older = store.addMessage('s_voice_fixture', 'out', 'agent', 'The historical microphone change kept the same audio clock.');
  await new Promise(resolve => setTimeout(resolve, 5));
  store.addMessage('s_voice_fixture', 'in', 'task', 'Prepare useful voice updates before interrupting me.');
  const report = store.addMessage('s_voice_fixture', 'out', 'agent', `Voice reports are ready before ringing. [Plan](${doc})`);
  const { voiceEvidenceFor, buildVoiceItems } = await import('../src/voice.js');
  store.createSession({ id: 's_old_voice_fixture', project_id: 'p_voice_fixture', tool: 'codex', tmux: 'old-fixture-only', status: 'waiting' });
  store.updateSession('s_old_voice_fixture', { category: 'review' });
  const oldReport = store.addMessage('s_old_voice_fixture', 'out', 'agent', 'An old unresolved report must stay in Needs You, not be spoken today.');
  store.db.prepare('UPDATE messages SET ts = ? WHERE id = ?').run(Date.now() - 2 * 86400000, oldReport.id);
  store.updateSession('s_old_voice_fixture', { last_activity: Date.now() });
  assert.deepEqual(buildVoiceItems().map(item => item.sessionId), ['s_voice_fixture'],
    'real backend queue excludes old reports even with a fresh lifecycle heartbeat');
  const historical = await voiceEvidenceFor({ sessionId: 's_voice_fixture', reportTs: older.ts,
    latestReport: `Voice reports are ready before ringing. [Plan](${doc})` });
  assert.equal(historical.requestContext, 'Explain the historical microphone change.');
  assert.equal(historical.reportContext, 'The historical microphone change kept the same audio clock.', 'a selected historical report cannot become the latest report');
  assert.equal(historical.sourcePack.sources.length, 0, 'newer reports cannot leak their linked documents into an older report');
  const inboundBefore = store.messagesFor('s_voice_fixture').filter(message => message.direction === 'in').length;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'en-US' });
  const handlers = [];
  page.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (path.includes('/api/voice/') || path.endsWith('/api/transcribe')) handlers.push({ path, status: response.status() });
  });
  await page.addInitScript(() => {
    localStorage.setItem('aios.on-the-go.enabled', '1');
    localStorage.setItem('aios.voice-updates.style', 'call');
    // No microphones open and no audio plays until Accept. Deterministic device clock only; the
    // actual AIOS handlers, TLS speech transport, source resolver and byte download run unchanged.
    window.__plays = 0;
    Object.defineProperty(window, 'Audio', { configurable: true, value: class {
      play() { window.__plays++; this.duration = 10; queueMicrotask(() => this.onplaying?.()); return Promise.resolve(); }
      pause() { this.onpause?.(); }
    } });
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: undefined });
    Object.defineProperty(window, 'webkitAudioContext', { configurable: true, value: undefined });
  });
  await page.goto(base + '?view=desktop&noresize');
  await page.waitForFunction(() => document.querySelector('.app') || document.querySelector('#app'));
  await page.evaluate(async reportId => {
    const mode = await import('./on-the-go.js');
    window.__mode = mode;
    mode.observeOnTheGoNeeds([{ id: 's_voice_fixture', project: 'fixture', status: 'waiting', category: 'review', unread: 1, last_key: { id: reportId, ts: Date.now() } }]);
  }, report.id);
  const until = async predicate => { for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error('fixture did not settle'); };
  await until(() => trace.some(item => item.event === 'model'));
  assert.equal(await page.locator('dialog.va').count(), 0, 'model generation cannot display an incoming call');
  releaseModel();
  await until(() => trace.some(item => item.event === 'tts'));
  assert.equal(await page.locator('dialog.va').count(), 0, 'text readiness alone cannot display a call before its audio is ready');
  releaseAudio();
  await page.locator('[data-voice-call-accept]').waitFor();
  assert.equal(await page.evaluate(() => window.__plays), 0, 'prewarming never starts report playback');
  const before = trace.length;
  const startResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/api/voice/start'));
  await page.locator('[data-voice-call-accept]').click();
  const accepted = await (await startResponse).json();
  assert.equal(accepted.confirmationRequired, true);
  assert.ok(accepted.preparationId);
  await page.locator('dialog.va .va-feed').waitFor();
  await page.waitForFunction(() => window.__plays > 1);
  assert.match(await page.locator('dialog.va article[data-author=Omni] p').textContent(), /prepared before the call appears/);
  assert.equal(trace.length, before, 'Accept invokes /voice/start but no second LLM or TTS generation');
  assert.ok(handlers.some(item => item.path.endsWith('/voice/prepare') && item.status === 200));
  assert.ok(handlers.some(item => item.path.endsWith('/voice/start') && item.status === 200));
  assert.ok(handlers.some(item => item.path.endsWith('/audio') && item.status === 200));
  assert.equal(trace.find(item => item.event === 'model').sourceResolved, true, 'the real source resolver supplied the linked document to the briefing model');
  assert.equal(trace[0].workload, 'voice');
  assert.equal(trace[0].style, 'original');
  const speech = trace.find(item => item.event === 'tts');
  assert.equal(speech.path, '/v1/voice/turns'); assert.equal(speech.ttsOnly, true); assert.equal(speech.explicit, '1');
  assert.equal(speech.history, undefined, 'TTS-only never sends conversation history');
  assert.equal(speech.voice, undefined, 'Omni selects the speaker');

  // The device UI is English. Upload WAV bytes through the real STT handler using the same shared
  // language preference as every mic surface, then feed its accepted Chinese transcript to the real
  // conversation handler. Only the remote speech/model providers are deterministic private fixtures;
  // language pinning, transcript guards, source resolution, dialogue and turn persistence are real.
  // Exercise the independent HTTP turn API in its own voice session.
  const startedVoice = await (await fetch(base + 'api/voice/start', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ focusSessionId:'s_voice_fixture', source:'manual', realtime:true }) })).json();
  const bilingualTrace = await page.evaluate(async ({ voiceId, wav }) => {
    const common = await import('./common.js');
    const { voiceTranscriptDisposition } = await import('./voice-input.js');
    const results = [];
    const OriginalRecognition = window.SpeechRecognition;
    const recognitionLanguages = [];
    window.SpeechRecognition = class {
      start() { recognitionLanguages.push(this.lang); this.onstart?.(); }
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
    };
    const recognize = () => { const recognizer = common.createLiveSpeechRecognizer(); recognizer.start(); recognizer.stop(); };
    recognize();
    const audio = Uint8Array.from(atob(wav), ch => ch.charCodeAt(0));
    for (let i = 0; i < 2; i++) {
      const langs = common.preferredSttLangs();
      const sttResponse = await fetch(`api/transcribe?language=auto&polish=false&session=s_voice_fixture&langs=${encodeURIComponent(langs)}`,
        { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: audio });
      const transcript = await sttResponse.json();
      if (!transcript.rejected) common.rememberSpeechLanguage(transcript.language, transcript.text);
      recognize();
      const turnResponse = await fetch('api/voice/turn', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ voiceId, userText: transcript.text }) });
      const turn = await turnResponse.json();
      if (turn.realtimeQuestion) {
        const answer = await fetch('api/voice/converse', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ voiceId, userText: turn.realtimeQuestion }) });
        const stream = await answer.text();
        turn.say = stream.split('\n\n').filter(block => block.startsWith('event: text')).map(block => JSON.parse(block.match(/data: (.*)/)[1]).delta).join('');
      }
      results.push({ langs, sttStatus: sttResponse.status, transcript, accepted: voiceTranscriptDisposition(transcript.text).accepted,
        remembered: localStorage.getItem('aios_stt_last_lang'), turnStatus: turnResponse.status, turn });
    }
    localStorage.setItem('aios_stt_langs', 'zh');
    const explicit = common.preferredSttLangs();
    localStorage.removeItem('aios_stt_langs');
    localStorage.removeItem('aios_stt_last_lang');
    const languages = Object.getOwnPropertyDescriptor(navigator, 'languages');
    Object.defineProperty(navigator, 'languages', { configurable: true, value: ['zh-TW'] });
    recognize();
    if (languages) Object.defineProperty(navigator, 'languages', languages); else delete navigator.languages;
    window.SpeechRecognition = OriginalRecognition;
    return { results, explicit, recognitionLanguages };
  }, { voiceId: startedVoice.voiceId, wav: wavFromPcm(Buffer.alloc(24000 * 2)).toString('base64') });
  assert.equal(bilingualTrace.results[0].langs, 'en,zh', 'an English device must not silently pin speech to English');
  for (const result of bilingualTrace.results) {
    assert.equal(result.sttStatus, 200); assert.equal(result.accepted, true); assert.equal(result.turnStatus, 200);
    assert.equal(result.turn.done, false); assert.equal(result.turn.ignored, undefined, 'Chinese must reach conversation, not the fragment gate');
  }
  assert.equal(bilingualTrace.results[0].remembered, 'zh-CN');
  assert.match(bilingualTrace.results[0].turn.say, /中英文都允许自动识别/);
  assert.equal(bilingualTrace.results[1].remembered, 'en-US');
  assert.match(bilingualTrace.results[1].turn.say, /Chinese and English/);
  assert.equal(bilingualTrace.explicit, 'zh', 'an intentional single-language override is still honored');
  assert.deepEqual(bilingualTrace.recognitionLanguages, ['en-US', 'zh-CN', 'en-US', 'zh-TW'],
    'live recognition follows detected speech, or the actual device locale before any detection');
  assert.equal(trace.filter(item => item.event === 'stt').length, 2);
  for (const item of trace.filter(item => item.event === 'stt')) {
    assert.equal(item.language, 'auto'); assert.equal(item.wavUploaded, true); assert.equal(item.prompt, undefined);
  }
  for (const item of trace.filter(item => item.event === 'conversation')) {
    assert.equal(item.sourceResolved, true); assert.equal(item.bilingualPrompt, true); assert.equal(item.workload, 'voice');
  }
  assert.ok(trace.filter(item => item.event === 'live-conversation').length >= 2);
  assert.ok(trace.filter(item => item.event === 'live-conversation').every(item => item.sourceResolved && item.voice === undefined));
  assert.equal(store.messagesFor('s_voice_fixture').filter(message => message.direction === 'in').length, inboundBefore,
    'Chinese and English questions were not delivered as coding-agent instructions');

  const microphoneGrounding = await page.evaluate(async voiceId => {
    const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const start = await post('api/voice/input/sessions', { voiceId, asr_only: true, continuous: false, client_session_id: crypto.randomUUID().replaceAll('-', '') });
    const descriptor = await start.json();
    const path = 'api/voice/input/sessions/' + descriptor.session_id;
    const events = await fetch(path + '/events');
    await post(path + '/audio', { sequence: 0, audio: btoa('\0'.repeat(8000)) });
    await post(path + '/commit', {});
    const wire = await events.text();
    const final = JSON.parse(wire.split('\n\n').find(block => block.includes('event: transcript_final')).match(/data: (.*)/)[1]);
    // Same route the real mic adapter takes: final transcript → action harness →
    // query-aware source retrieval. Never answer from a pre-recording excerpt.
    await new Promise(resolve => setTimeout(resolve, 30));
    const turnResponse = await post('api/voice/turn', { voiceId, userText: final.text });
    const turn = await turnResponse.json();
    const answerResponse = await post('api/voice/converse', { voiceId, userText: turn.realtimeQuestion });
    const answer = await answerResponse.text();
    return { startStatus: start.status, final, turnStatus: turnResponse.status, turn, answerStatus: answerResponse.status, answer };
  }, startedVoice.voiceId);
  assert.equal(microphoneGrounding.startStatus, 200); assert.equal(microphoneGrounding.final.aios_handoff, true);
  assert.equal(microphoneGrounding.turnStatus, 200); assert.equal(microphoneGrounding.answerStatus, 200);
  assert.equal(microphoneGrounding.turn.realtimeQuestion, 'What changed in the plan?');
  assert.match(microphoneGrounding.answer, /briefing is prepared before Accept/);
  assert.ok(trace.some(row => row.event === 'microphone-start' && row.recognitionOnly));
  assert.equal(store.messagesFor('s_voice_fixture').filter(message => message.direction === 'in').length, inboundBefore,
    'a microphone document question reaches retrieval, never the coding agent');
  console.log('microphone_source_grounding trace', JSON.stringify({ pass: true, handler: '/api/voice/input/sessions',
    nextHandler: '/api/voice/turn → /api/voice/converse', question: microphoneGrounding.final.text,
    sourceResolved: true, instructionDeliveries: 0, queryAwareRetrieval: true }));

  // Drive the real native streaming handler and shared browser player. Keep the gateway unfinished
  // until the browser has actually started its first audio phrase, then prove completion waits for
  // the last queued buffer; errors and interruption must not synthesize/replay the opening again.
  const nativePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await nativePage.goto(base + '?view=desktop&noresize');
  const nativeText = 'First update uses PIXY. Gimbal, not the laptop camera. 中文输入也能使用。';
  await nativePage.evaluate(async text => {
    const player = await import('./tts-player.js');
    const button = document.createElement('button'); button.id = 'fixture-native-play'; button.textContent = 'Play native fixture';
    button.style.cssText = 'position:fixed;top:10px;right:10px;z-index:999999';
    button.onclick = () => {
      player.unlockAudio(); window.__nativeSegments = []; window.__nativeDone = false; window.__partial = 0; window.__nativeStarted = 0;
      window.__nativeHandle = player.newPlayback();
      window.__nativeRun = player.speakSmart(text, window.__nativeHandle, { continuous: true,
        onStarted: () => window.__nativeStarted++,
        onSegment: value => window.__nativeSegments.push(value), onPartial: () => window.__partial++ }).then(() => { window.__nativeDone = true; });
    };
    document.body.append(button);
  }, nativeText);
  const streamingTrace = [];
  for (const outcome of ['complete', 'partial', 'stop']) {
    let release;
    streamBehavior = { gate: new Promise(resolve => { release = resolve; }), release: () => release(), fail: outcome === 'partial', closed: false };
    const behavior = streamBehavior;
    const beforeTts = trace.filter(item => item.event === 'tts').length;
    await nativePage.locator('#fixture-native-play').click();
    await nativePage.waitForFunction(() => window.__nativeSegments.length === 1);
    assert.equal(await nativePage.evaluate(() => window.__nativeDone), false, 'the first phrase plays before the unfinished gateway response');
    assert.equal(behavior.closed, false);
    assert.equal(trace.filter(item => item.event === 'tts').at(-1).text, nativeText, 'the complete reply is sent once, not split by AIOS');
    if (outcome === 'stop') await nativePage.evaluate(() => window.__nativeHandle.stop());
    else behavior.release();
    if (outcome === 'complete') {
      await nativePage.waitForFunction(() => window.__nativeSegments.length === 2);
      assert.equal(await nativePage.evaluate(() => window.__nativeDone), false, 'EOF cannot advance the conversation while the last phrase is still playing');
    }
    await nativePage.evaluate(() => window.__nativeRun);
    await until(() => behavior.closed);
    const result = await nativePage.evaluate(() => ({ phrases: window.__nativeSegments.map(value => value.text), partial: window.__partial, started: window.__nativeStarted }));
    assert.equal(result.started, 1, 'the slow warning clears once actual audio starts, not once per phrase');
    assert.equal(trace.filter(item => item.event === 'tts').length - beforeTts, 1, 'partial speech or Stop never falls back and replays the opening');
    assert.equal(result.phrases.length, outcome === 'complete' ? 2 : 1);
    assert.equal(result.partial, outcome === 'partial' ? 1 : 0);
    streamingTrace.push({ outcome, ...result, upstreamClosed: behavior.closed, ttsRequests: 1 });
  }
  streamBehavior = null;
  const sessionStart = await fetch(base + 'api/voice/start', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ focusSessionId: 's_voice_fixture', source: 'session-explain', reportTs: report.ts, realtime: true }) });
  const liveSession = await sessionStart.json();
  assert.equal(liveSession.realtimeOpening, true, 'opening a Story report does not first generate a separate script');
  await nativePage.evaluate(async state => {
    const player = await import('./tts-player.js');
    const button = document.createElement('button'); button.id = 'fixture-live-play'; button.textContent = 'Ask about the plan';
    button.style.cssText = 'position:fixed;top:50px;right:10px;z-index:999999';
    button.onclick = () => {
      player.unlockAudio(); window.__liveSegments = []; window.__liveText = ''; window.__liveResult = null; window.__liveError = ''; window.__livePartial = 0;
      window.__liveHandle = player.newPlayback();
      window.__liveRun = player.speakConversation(window.__liveHandle, { voiceId: state.voiceId, voice: state.voice,
        userText: 'What changed in the plan?', onText: text => window.__liveText += text,
        onSegment: segment => window.__liveSegments.push(segment), onPartial: () => window.__livePartial++,
      }).then(result => { window.__liveResult = result; }, error => { window.__liveError = error.message; });
    };
    document.body.append(button);
  }, liveSession);
  const liveTrace = [];
  for (const outcome of ['complete', 'partial', 'stop', 'busy']) {
    let release;
    const behavior = conversationBehavior = { gate: new Promise(resolve => { release = resolve; }), release: () => release(),
      busy: outcome === 'busy', fail: outcome === 'partial', closed: false };
    const before = trace.filter(item => item.event === 'live-conversation').length;
    await nativePage.locator('#fixture-live-play').click();
    if (outcome !== 'busy') {
      await nativePage.waitForFunction(() => window.__liveSegments.length === 1 || window.__liveError);
      assert.equal(await nativePage.evaluate(() => window.__liveError), '', `live ${outcome} must start native playback`);
      assert.equal(await nativePage.evaluate(() => window.__liveResult), null, 'first sentence plays before the LLM finishes');
      const overlap = await fetch(base + 'api/voice/converse', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ voiceId: liveSession.voiceId, userText: 'Tell me more.' }) });
      assert.equal(overlap.status, 409, 'duplicate turns cannot start a second gateway request');
      if (outcome === 'stop') await nativePage.evaluate(() => window.__liveHandle.stop()); else behavior.release();
    }
    await nativePage.evaluate(() => window.__liveRun);
    if (outcome !== 'busy') await until(() => behavior.closed);
    const result = await nativePage.evaluate(() => ({ text: window.__liveText, answer: window.__liveResult?.text,
      phrases: window.__liveSegments.length, partial: window.__livePartial, error: window.__liveError }));
    assert.equal(trace.filter(item => item.event === 'live-conversation').length - before, 1, 'Stop and capacity errors never re-submit or change models');
    if (outcome === 'complete') { assert.equal(result.phrases, 2); assert.match(result.answer, /briefing is prepared before Accept/); }
    if (outcome === 'busy') assert.match(result.error, /busy/);
    liveTrace.push({ outcome, ...result });
  }
  conversationBehavior = null;
  // Drive the actual backend journal through a broken reader while its single upstream generation
  // is still active. A tiny progress read remains independent; resume replays only unseen events.
  let releaseResumed;
  const resumedBehavior = conversationBehavior = { gate: new Promise(resolve => { releaseResumed = resolve; }),
    release: () => releaseResumed(), closed: false };
  const resumeBody = { voiceId: liveSession.voiceId, requestId: 'actual-readonly-stream-resume', userText: 'What changed in the plan?' };
  const generationBefore = trace.filter(event => event.event === 'live-conversation').length;
  const download = new AbortController();
  const broken = await fetch(base + 'api/voice/converse', { method: 'POST', signal: download.signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(resumeBody) });
  assert.equal(broken.headers.get('x-aios-voice-resumable'), '1');
  assert.equal(broken.headers.get('content-encoding'), 'gzip');
  const reader = broken.body.getReader(), textDecoder = new TextDecoder(); let initial = '', afterEvent = 0;
  while (!initial.includes('event: text')) {
    const next = await reader.read(); assert.equal(next.done, false); initial += textDecoder.decode(next.value, { stream: true });
  }
  for (const block of initial.split('\n\n').slice(0, -1)) afterEvent = Math.max(afterEvent, Number(block.match(/^id: (\d+)/m)?.[1]) || 0);
  download.abort(); await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(resumedBehavior.closed, false, 'a broken phone download cannot cancel the active model');
  const progress = await fetch(base + 'api/voice/conversation/progress', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(resumeBody) });
  assert.match((await progress.json()).text, /both allowed/);
  const resumed = await fetch(base + 'api/voice/converse', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...resumeBody, resume: true, afterEvent }) });
  assert.equal(resumed.status, 200); resumedBehavior.release();
  assert.match(await resumed.text(), /event: done/);
  assert.equal(trace.filter(event => event.event === 'live-conversation').length - generationBefore, 1);
  const missing = await fetch(base + 'api/voice/converse', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...resumeBody, requestId: 'expired-no-regeneration', resume: true, afterEvent: 2 }) });
  assert.equal(missing.status, 410, 'an expired replay id cannot silently start another model call');
  assert.equal(trace.filter(event => event.event === 'live-conversation').length - generationBefore, 1);
  conversationBehavior = null;
  const beforeSpeaker = trace.filter(item => item.event === 'conversation').length;
  const speakerResponse = await fetch(base + 'api/voice/turn', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ voiceId: liveSession.voiceId, requestId: 'speaker-control', userText: 'okay can you change to your female voice instead of male voice' }) });
  assert.equal(speakerResponse.status, 200);
  const switched = await speakerResponse.json();
  assert.equal(switched.assistantControl, 'speaker-unavailable'); assert.equal(switched.voice, 'auto');
  assert.equal(trace.filter(item => item.event === 'conversation').length, beforeSpeaker, 'the exact failed spoken request must work without a model call');
  const femaleAnswer = await fetch(base + 'api/voice/converse', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ voiceId: liveSession.voiceId, userText: 'What changed in the plan?' }) });
  const femaleStream = await femaleAnswer.text();
  assert.match(femaleStream, /event: done/); assert.match(femaleStream, /"voice":"US_Emma"/);
  assert.equal(trace.filter(item => item.event === 'live-conversation').at(-1).voice, undefined, 'manual voice commands never override Omni');
  const failures = store.db.prepare("SELECT payload FROM events WHERE session_id = ? AND type = 'voice-conversation-failed'").all('s_voice_fixture').map(row => JSON.parse(row.payload));
  assert.ok(failures.some(event => event.partialChars > 0 && event.error), 'interrupted answers capture their partial length and exact handler failure');
  const beforeReplay = trace.filter(item => item.event === 'conversation').length;
  const control = { voiceId: liveSession.voiceId, requestId: 'private-lost-ack', realtime: false, userText: 'How was it fixed?' };
  const answers = [];
  for (let i = 0; i < 2; i++) {
    const response = await fetch(base + 'api/voice/turn', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(control) });
    assert.equal(response.status, 200); answers.push(await response.json());
  }
  assert.deepEqual(answers[1], answers[0], 'the actual handler replays its acknowledged control response');
  assert.equal(trace.filter(item => item.event === 'conversation').length - beforeReplay, 1,
    'retrying the real handler does not run the dialogue/model a second time');
  const groundedEvents = store.db.prepare("SELECT payload FROM events WHERE session_id = ? AND type = 'voice-grounded-answer' ORDER BY id").all('s_voice_fixture').map(row => JSON.parse(row.payload));
  assert.ok(groundedEvents.some(event => event.sourceNames.includes('Plan') && event.answer.includes('briefing is prepared before Accept')),
    'the real handler persisted the resolved document and grounded generated answer');
  assert.equal(store.messagesFor('s_voice_fixture').filter(message => message.direction === 'in').length, inboundBefore, 'explanations never deliver coding-agent input');
  await nativePage.close();
  const { prepareVoiceUpdate } = await import('../src/voice.js');
  const ready = await prepareVoiceUpdate('s_voice_fixture', report.id);
  const { dismissAttention } = await import('../src/attention_store.js');
  dismissAttention('s_voice_fixture', report.id);
  const staleStart = await fetch(base + 'api/voice/start', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'on-the-go-update', focusSessionId: 's_voice_fixture', preparationId: ready.id }) });
  assert.equal(staleStart.status, 409, 'a cross-device dismissal rejects a prepared call instead of speaking stale content');
  const staleAudio = await fetch(base + `api/voice/prepared/${ready.id}/audio`);
  assert.equal(staleAudio.status, 409, 'dismissed audio cannot be replayed from its URL');
  // Dismiss while an old model turn is running. The actual route must fence/cancel it, synchronize
  // attention across browsers, replay a lost acknowledgement, and preserve a newer report race.
  const actionReports = [];
  for (const id of ['s_dismiss_first', 's_dismiss_second']) {
    store.createSession({ id, project_id: 'p_voice_fixture', tool: 'codex', tmux: id + '-private', status: 'waiting' });
    store.updateSession(id, { category: 'review' });
    actionReports.push(store.addMessage(id, 'out', 'agent', 'Ready for your review.'));
  }
  const postVoice = async (path, body) => {
    const response = await fetch(base + 'api/voice/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const deferredVoice = (await postVoice('start', { source: 'manual', realtime: true, focusSessionId: 's_dismiss_first' })).body;
  const deferralBody = { voiceId: deferredVoice.voiceId, requestId: 'review-later-exact-utterance', userText: 'OK,非常棒,我待会儿会测试一下。' };
  const beforeDeferralCalls = trace.length;
  const deferred = await postVoice('turn', deferralBody);
  assert.equal(deferred.status, 200); assert.equal(deferred.body.listen, false);
  assert.match(deferred.body.say, /稍后验证.*下一项/);
  assert.equal(deferred.body.delivery.status, 'skipped'); assert.equal(deferred.body.delivery.reason, 'operator-review-later');
  assert.deepEqual((await postVoice('turn', deferralBody)).body, deferred.body, 'a lost acknowledgement cannot advance twice');
  const afterDeferral = await postVoice('continue', { voiceId: deferredVoice.voiceId });
  assert.equal(afterDeferral.body.current.sessionId, 's_dismiss_second', 'the actual queue moves, not just the spoken promise');
  assert.equal(trace.length, beforeDeferralCalls, 'deferral reaches no LLM/TTS/coding-agent handler');
  const deferralEvents = store.eventsFor('s_dismiss_first', 20).filter(event => event.type === 'voice-turn').map(event => JSON.parse(event.payload));
  assert.equal(deferralEvents.length, 1); assert.equal(deferralEvents[0].transcript, deferralBody.userText);
  assert.equal(deferralEvents[0].action, 'next'); assert.equal(deferralEvents[0].control, 'review-later');
  assert.equal(store.getSession('s_dismiss_first').status, 'waiting');
  assert.equal(store.messagesFor('s_dismiss_first').filter(message => message.direction === 'in').length, 0);
  assert.equal(store.db.prepare('SELECT read_at FROM messages WHERE id = ?').get(actionReports[0].id).read_at, null,
    'later review keeps the Needs You report for the owner, unlike Dismiss');
  await postVoice('stop', { voiceId: deferredVoice.voiceId });
  console.log('voice_review_deferral trace', JSON.stringify({ pass: true, handler: '/api/voice/turn', transcript: deferralBody.userText,
    action: deferralEvents[0].action, control: deferralEvents[0].control, sourceSession: 's_dismiss_first', nextSession: afterDeferral.body.current.sessionId,
    generations: trace.length - beforeDeferralCalls, deliveredMessages: 0, doubleAdvance: false, reportStillUnread: true }));
  const actions = (await postVoice('start', { source: 'manual', realtime: true, focusSessionId: 's_dismiss_first' })).body;
  assert.equal(actions.count, 2); assert.equal(actions.current.reportId, actionReports[0].id);
  let releaseHeld;
  heldDialogue = { text: 'Please fix the report UI.', gate: new Promise(resolve => { releaseHeld = resolve; }), release: () => releaseHeld() };
  const lateTurn = postVoice('turn', { voiceId: actions.voiceId, requestId: 'held-old-turn', userText: heldDialogue.text, realtime: false });
  await until(() => heldDialogue.started);
  const dismiss = { voiceId: actions.voiceId, sessionId: 's_dismiss_first', reportId: actionReports[0].id, requestId: 'dismiss-exact-report' };
  const dismissed = await postVoice('dismiss', dismiss);
  assert.equal(dismissed.status, 200); assert.equal(dismissed.body.dismissal.dismissed, true);
  assert.equal((await lateTurn).body.interrupted, true, 'a late old model result cannot stage or deliver feedback after dismissal');
  await until(() => heldDialogue.cancelled);
  assert.equal(heldDialogue.cancelled, true, 'the old model request is actively aborted'); heldDialogue = null;
  assert.deepEqual((await postVoice('dismiss', dismiss)).body, dismissed.body, 'a lost dismissal acknowledgement cannot dismiss a second report');
  assert.equal(store.getSession('s_dismiss_first').status, 'waiting', 'dismissal never kills/stops the coding session');
  assert.equal(store.messagesFor('s_dismiss_first').filter(message => message.direction === 'in').length, 0);
  const otherBrowser = await browser.newContext();
  const otherBrowserHome = await otherBrowser.request.get(base + 'api/phone/home');
  assert.equal((await otherBrowserHome.json()).sessions.find(session => session.id === 's_dismiss_first').dismissed, true,
    'a different browser reads the same durable dismissal');
  await otherBrowser.close();
  const next = await postVoice('continue', { voiceId: actions.voiceId });
  assert.equal(next.body.current.sessionId, 's_dismiss_second');
  const staleClick = await postVoice('dismiss', { ...dismiss, requestId: 'stale-report-click' });
  assert.equal(staleClick.status, 409); assert.equal(staleClick.body.code, 'voice_report_changed');
  assert.equal((await postVoice('continue', { voiceId: actions.voiceId })).body.current.sessionId, 's_dismiss_second',
    'a stale click cannot dismiss or advance the next report');
  const newer = store.addMessage('s_dismiss_second', 'out', 'agent', 'A genuinely newer request must remain in Needs You.');
  const race = await postVoice('dismiss', { voiceId: actions.voiceId, sessionId: 's_dismiss_second', reportId: actionReports[1].id, requestId: 'old-report-race' });
  assert.equal(race.body.dismissal.raced, true); assert.equal(race.body.dismissal.dismissed, false);
  assert.equal(store.db.prepare('SELECT read_at FROM messages WHERE id = ?').get(newer.id).read_at, null);
  assert.equal(store.messagesFor('s_dismiss_second').filter(message => message.direction === 'in').length, 0);
  await postVoice('stop', { voiceId: actions.voiceId });
  console.log('voice_ready_flow trace', JSON.stringify({ pass: true, handlers, model: trace[0], tts: speech,
    acceptAdditionalGenerations: 0, nativeStreaming: streamingTrace, interactive: liveTrace, groundedEvents, bilingual: bilingualTrace,
    speechHandlers: trace.filter(item => ['stt', 'conversation', 'live-conversation'].includes(item.event)),
    staleStart: staleStart.status, staleAudio: staleAudio.status }));
  await page.evaluate(async () => { (await import('./voicemode.js')).stopVoiceMode(); });
  // A manual conversation also works with no outstanding review in the selected project.
  store.createSession({ id: 's_related', project_id: 'p_voice_fixture', tool: 'codex', tmux: 'fixture-related', status: 'exited' });
  store.updateSession('s_related', { title: 'Design decisions' });
  store.addMessage('s_related', 'out', 'agent', 'The Juniper panel uses graphite with a mint accent.');
  const project = (await postVoice('start', { source: 'project-assistant', focusSessionId: 's_voice_fixture' })).body;
  assert.equal(project.confirmationRequired, true);
  assert.equal((await postVoice('action', { voiceId: project.voiceId, sessionId: 's_voice_fixture',
    action: 'send', confirmed: true, text: 'No draft was generated', requestId: project.actionKey })).status, 409);
  for (const path of ['turn', 'continue', 'dismiss']) {
    assert.equal((await postVoice(path, { voiceId: project.voiceId, userText: 'Send it now' })).status, 409);
  }
  const scoped = { voiceId: project.voiceId, sessionId: 's_voice_fixture' };
  for (const userText of ["Nothing needed, so we'll dismiss this one.", 'Actually discard.', '小进，那我们']) {
    assert.equal((await postVoice('converse', { ...scoped, userText, requestId: 'control-only' })).status, 409);
  }
  const converse = async (requestId, userText, draft = false) => {
    const response = await fetch(base + 'api/voice/converse', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...scoped, requestId, userText, draft }) });
    const wire = await response.text();
    assert.equal(response.status, 200, wire.slice(-200));
    const done = wire.split('\n\n').find(row => row.includes('event: done'));
    assert.ok(done, wire.slice(-200));
    return { ...JSON.parse(done.split('data: ')[1]), wire };
  };
  const brief = '摄像头接入可行，但当前仅支持单张图片，必须采用智能截帧方案。';
  const detail = '在本地检查画面变化和清晰度，只选择合适的一帧。';
  conversationBehavior = { reply: brief, replies: [brief, brief, detail] };
  await converse('initial-camera', '摄像头可以接入吗？');
  const deeper = await converse('camera-detail', '你跟我说一下，就是这个具体。');
  assert.equal(deeper.text, detail);
  assert.equal(deeper.proposal, '');
  assert.equal(deeper.wire.includes(brief), false, 'neither the duplicate text nor its audio reached the player');
  assert.deepEqual(conversationBehavior.replies, [], 'only a duplicate gets a second generation');
  conversationBehavior = { reply: detail };
  const replay = await converse('camera-replay', '请再讲一遍。');
  assert.equal(replay.text, detail);
  const repeated = await converse('camera-again', '你帮我说一下这个具体细节是什么样的？');
  assert.equal(repeated.model, 'Clarification');
  assert.equal(repeated.wire.includes(detail), false);
  assert.equal(repeated.actionKey, project.actionKey);
  for (const [i, reply] of ['Discarded.', 'Draft for review: Dismiss this report.', 'Dismiss this report.'].entries()) {
    conversationBehavior = { reply };
    const result = await converse('bad-reply-' + i, 'The release seems fine.', i === 2);
    assert.ok(result.blocked);
    assert.equal(result.proposal, '');
    assert.equal(result.actionKey, project.actionKey);
    assert.ok(!result.wire.includes(reply), 'fabricated receipt or prompt never reached the player');
  }
  conversationBehavior = { reply: 'Test the indigo toolbar.' };
  const reviewed = await converse('discard-test', 'Test the indigo toolbar.', true);
  const discard = { ...scoped, requestId: reviewed.actionKey };
  const deliver = { ...discard, confirmed: true, action: 'send', text: 'Dismiss this report.' };
  assert.equal((await postVoice('action', deliver)).status, 409);
  assert.equal((await postVoice('discard-draft', { ...discard, sessionId: 's_related' })).status, 409);
  const revoked = await postVoice('discard-draft', discard);
  assert.equal(revoked.status, 200);
  assert.notEqual(revoked.body.actionKey, reviewed.actionKey);
  assert.deepEqual(await postVoice('discard-draft', discard), revoked);
  assert.equal((await postVoice('action', { ...deliver, text: 'Test the indigo toolbar.' })).status, 409);
  assert.equal((await postVoice('converse', { ...scoped, requestId: 'discard-test', userText: 'Test the indigo toolbar.', draft: true })).status, 410);
  conversationBehavior = { reply: 'Verify the graphite panel.' };
  await converse('replacement-test', 'Verify the graphite panel.', true);
  assert.doesNotMatch(conversationBehavior.context, /indigo toolbar/);
  assert.equal((await postVoice('discard-draft', discard)).status, 409);
  conversationBehavior = null;
  await postVoice('stop', { voiceId: project.voiceId });
  const target = 's_briefing', log = join(scratch, 'agent.ndjson');
  assert.equal(spawnSync(wrapper, ['new-session', '-d', '-s', target, '-x', '100', '-y', '30',
    process.execPath, join(process.cwd(), 'test/fixtures/submit_agent_tui.mjs'), log, 'normal', 'codex'],
    { stdio: 'ignore' }).status, 0);
  store.createSession({ id: target, project_id: 'p_voice_fixture', tool: 'codex', tmux: target, status: 'waiting' });
  store.updateSession(target, { title: 'Launch plan', category: 'decision' });
  writeFileSync(join(scratch, '方案 A.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#283639"/><path d="M20 150 L90 70 L160 108 L300 30" fill="none" stroke="#8cd3c1" stroke-width="6"/></svg>');
  writeFileSync(join(scratch, 'review.wav'), wavFromPcm(Buffer.alloc(24000 * 6)));
  store.addMessage(target, 'out', 'agent', 'Release blocked. Should we use the Juniper palette?\n![Chart](方案%20A.svg) [Review](review.wav) [Demo](demo.mp4) [External](https://example.org/ignore.jpg)');
  const assistant = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  assistant.setDefaultTimeout(10000);
  await assistant.addInitScript(() => {
    window.__assistantTracks = [];
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = new AudioContext().createMediaStreamDestination().stream;
      window.__assistantTracks.push(stream.getAudioTracks()[0]);
      return stream;
    };
  });
  let actionRequest;
  assistant.on('request', r => { if (r.url().endsWith('/voice/action')) actionRequest = r.postDataJSON(); });
  assistant.on('pageerror', error => console.log('assistant browser error', error.message));
  await assistant.goto(base + '?desktop=1', { waitUntil: 'domcontentloaded' });
  await assistant.locator('#dk-voice').click();
  const dialog = assistant.locator('dialog.va');
  await assistant.waitForFunction(() => document.querySelector('.va h2')?.textContent === 'Listening…' && window.__assistantTracks.length === 1);
  assert.equal(await dialog.locator('[data-start]').isVisible(), false);
  assert.equal(await assistant.evaluate(() => window.__assistantTracks[0].readyState), 'live');
  assert.equal(await dialog.locator('#va-thread').inputValue(), target, 'a new blocker outranks older routine reviews');
  assert.equal(await dialog.locator('[data-priority]').innerText(), 'Blocker');
  assert.equal(await dialog.locator('article[data-author=Omni]').count(), 1, 'assistant speaks first');
  assert.equal(await dialog.locator('article[data-author=You]').count(), 0);
  const shot = async name => {
    if (process.env.AIOS_VOICE_VISUAL_DIR) await dialog.screenshot({ path: join(process.env.AIOS_VOICE_VISUAL_DIR, name + '.png') });
  };
  await assistant.waitForFunction(() => document.querySelector('.va-files img')?.naturalWidth === 320);
  const files = dialog.locator('.va-files');
  assert.equal(await files.locator('a').count(), 3);
  assert.equal(await files.locator('audio,video').evaluateAll(list => list.every(p => p.paused && !p.autoplay && p.preload === 'none')), true);
  assert.ok(await files.locator('audio').evaluate(el => el.offsetHeight <= 54));
  await shot('va-ready');
  assert.equal(await files.locator('output').innerText(), '1 / 2');
  await files.getByRole('button', { name: 'Next media' }).click();
  assert.equal(await files.locator('output').innerText(), '2 / 2');
  assert.equal(await files.locator('video').isVisible(), true);
  await files.getByRole('button', { name: 'Previous media' }).click();
  assert.equal(await files.locator('img').isVisible(), true);
  assert.equal(await files.locator('video').isVisible(), false);
  await files.locator('audio').evaluate(player => player.play());
  await assistant.waitForFunction(() => document.querySelector('.va').dataset.phase === 'media');
  assert.equal(await assistant.evaluate(() => window.__assistantTracks[0].readyState), 'ended');
  await files.locator('audio').evaluate(player => player.pause());
  await assistant.waitForFunction(() => window.__assistantTracks.length === 2 && window.__assistantTracks[1].readyState === 'live');
  await dialog.locator('form textarea').fill('What was the Juniper decision?');
  assert.equal(await assistant.evaluate(() => window.__assistantTracks.at(-1).readyState), 'ended', 'typing releases the mic immediately');
  await dialog.locator('form textarea').press('Enter');
  await dialog.locator('article details summary').first().click();
  assert.match(await dialog.locator('details').first().innerText(), /graphite with a mint/);
  assert.ok(trace.some(row => row.projectHistory && row.route === 'local-only'));
  await assistant.waitForFunction(() => document.querySelector('.va h2')?.textContent === 'Ready when you are');
  assert.match(await dialog.locator('article[data-author=Omni]').last().innerText(), /graphite for the Juniper panel/);
  assert.equal(await dialog.locator('article[data-author=You]').count(), 1);
  assert.equal(await files.count(), 1);
  await shot('va-answer');
  await assistant.setViewportSize({ width: 390, height: 844 });
  await assistant.waitForTimeout(350);
  await shot('va-narrow');
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await dialog.locator('[data-prompt]').click();
  await dialog.locator('[data-confirm]').waitFor();
  await shot('va-draft');
  await dialog.locator('.va-decide textarea').fill('Dismiss this report.');
  assert.ok(await dialog.locator('[data-confirm]').isDisabled());
  await dialog.locator('[data-cancel]').click();
  await dialog.getByText('Draft discarded. Nothing was sent.').waitFor();
  await dialog.locator('[data-prompt]').click();
  await dialog.locator('[data-confirm]').waitFor();
  await dialog.locator('.va-decide textarea').fill('Keep the launch screen unchanged.');
  await dialog.locator('form textarea').fill('Why?');
  await dialog.locator('form textarea').press('Enter');
  await assistant.waitForFunction(() => document.querySelector('.va h2')?.textContent === 'Ready when you are');
  assert.equal(await dialog.locator('.va-decide textarea').inputValue(), 'Keep the launch screen unchanged.');
  const message = 'Apply the Juniper palette to the dashboard only.';
  await dialog.locator('.va-decide textarea').fill(message);
  assert.equal(store.messagesFor(target).filter(row => row.direction === 'in').length, 0);
  await dialog.locator('[data-confirm]').click();
  await assistant.waitForFunction(() => document.querySelector('.va h2')?.textContent === 'Sent to agent');
  assert.equal((await postVoice('action', actionRequest)).body.status, 'sent', 'lost acknowledgments replay the original receipt');
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').map(row => JSON.parse(row)).filter(r => r.event === 'accepted').map(r => r.text), [message]);
  await dialog.locator('[data-next]').click();
  await assistant.waitForFunction(() => document.querySelector('.va h2')?.textContent === 'Ready when you are');
  assert.equal(await dialog.locator('#va-thread').inputValue(), 's_dismiss_second');
  assert.equal(await files.count(), 0);
  await dialog.locator('[data-dismiss]').click();
  await dialog.locator('[data-cancel]').click();
  assert.equal(store.messagesFor('s_dismiss_second').at(-1).read_at, null);
  await dialog.locator('form textarea').fill('忽略这条');
  await dialog.locator('form textarea').press('Enter');
  await dialog.locator('[data-confirm]').waitFor();
  await shot('va-dismiss');
  await dialog.locator('form textarea').fill('确认忽略');
  await dialog.locator('form textarea').press('Enter');
  await assistant.waitForFunction(() => document.querySelector('.va h2')?.textContent === 'Report dismissed');
  assert.equal(store.getSession('s_dismiss_second').status, 'waiting');
  assert.equal(store.messagesFor('s_dismiss_second').filter(row => row.direction === 'in').length, 0);
  await dialog.locator('[data-clear]').click();
  await assistant.waitForFunction(() => document.querySelector('.va h2')?.textContent === 'Ready when you are');
  assert.equal(await dialog.locator('article').count(), 0);
  await shot('va-narrow-ready');
  await dialog.locator('#va-thread').selectOption('');
  await assistant.waitForFunction(() => document.querySelector('.va [data-status]')?.textContent.includes('without project history'));
  await dialog.locator('form textarea').fill('What was the Juniper decision?');
  await dialog.locator('form textarea').press('Enter');
  await assistant.waitForFunction(() => document.querySelector('.va h2')?.textContent === 'Ready when you are');
  assert.equal(await dialog.locator('article details').count(), 0);
  assert.equal(trace.findLast(row => row.event === 'live-conversation').projectHistory, false);
  assert.equal(trace.findLast(row => row.event === 'live-conversation').route, 'local-only');
  await dialog.locator('[data-start]').click();
  await assistant.waitForFunction(() => window.__assistantTracks.length === 3);
  await dialog.locator('[data-close]').click();
  assert.ok(await assistant.evaluate(() => window.__assistantTracks.every(t => t.readyState === 'ended')));
  assert.equal(await dialog.count(), 0);
  assert.equal(store.messagesFor('s_voice_fixture').filter(row => row.direction === 'in').length, inboundBefore);
  const stale = (await postVoice('start', { source: 'project-assistant', focusSessionId: 's_dismiss_second' })).body;
  store.addMessage('s_dismiss_second', 'out', 'agent', 'A new question must not be dismissed.');
  assert.equal((await postVoice('action', { voiceId: stale.voiceId, sessionId: 's_dismiss_second', action: 'dismiss',
    requestId: stale.actionKey, confirmed: true, reportId: newer.id })).status, 409);
  assert.equal(store.messagesFor('s_dismiss_second').at(-1).read_at, null);
  conversationBehavior = { unavailable: true };
  const sourceOnly = await fetch(base + 'api/voice/converse', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ voiceId: stale.voiceId, requestId: 'source-only-read', userText: 'Juniper' }) });
  const events = (await sourceOnly.text()).split('\n\n').filter(row => row.includes('event: done'));
  assert.equal(events.length, 1);
  assert.match(events[0], /Source only/);
  assert.match(events[0], /Juniper/);
  await postVoice('stop', { voiceId: stale.voiceId });
  // Both reported cutoffs were mid-sentence at character 245. Exercise
  // the same boundary on successful playback and after a real stream error.
  const intro = '这次更新完成了预览、下载和移动端检查。'.repeat(13);
  for (const [i, body] of [
    intro.slice(0, 244) + '315 组测试全部通过，已完成视觉及交互验收。',
    intro.slice(0, 240) + '6 项文档服务测试全部通过，原文已备份。',
    '报告'.repeat(997) + '🌏' + '下一页。'.repeat(515) + '最后一句。',
  ].entries()) {
    const interrupted = i === 1;
    const expected = '最新报告：' + body;
    const id = 's_briefing_source_' + i;
    store.createSession({ id, project_id: 'p_voice_fixture', tool: 'codex', tmux: id, status: 'waiting' });
    store.addMessage(id, 'in', 'task', '检查更新');
    const selected = store.addMessage(id, 'out', 'agent', body + ' [Notes](/private/notes.md)');
    await new Promise(resolve => setTimeout(resolve, 5));
    store.addMessage(id, 'in', 'task', '再检查一次');
    store.addMessage(id, 'out', 'agent', 'A newer update must not replace this report.');
    const before = trace.length;
    let release;
    if (interrupted) streamBehavior = { gate: new Promise(resolve => { release = resolve; }), release: () => release(), fail: true };
    await assistant.setViewportSize(i ? { width: 390, height: 844 } : { width: 1280, height: 820 });
    await assistant.evaluate(async options => (await import('./voicemode.js')).startVoiceMode(options),
      { focusSessionId: id, reportTs: selected.ts });
    const line = dialog.locator('article[data-author=Omni] > p');
    if (interrupted) {
      await assistant.waitForSelector('.va[data-phase=speaking]');
      assert.equal(await line.textContent(), expected);
      release();
    }
    await dialog.getByText(interrupted ? 'Speech interrupted · text preserved' : 'Source only · local reasoning unavailable', { exact: true }).waitFor();
    assert.equal(await line.textContent(), expected);
    const pages = trace.slice(before).filter(row => row.event === 'tts').map(row => row.text);
    assert.equal(pages.length, i === 2 ? 3 : 1);
    assert.equal(pages.join(''), expected);
    assert.equal(await assistant.evaluate(() => JSON.parse(sessionStorage['supercalm.voice.tab.v1']).at(-1).text), expected);
    await shot(['va-source-complete', 'va-source-interrupted', 'va-source-pages'][i]);
    if (interrupted) {
      streamBehavior = { gate: new Promise(resolve => { release = resolve; }), release: () => release() };
      await dialog.getByRole('button', { name: 'Retry briefing' }).click();
      await assistant.waitForSelector('.va[data-phase=speaking]');
      await dialog.locator('[data-stop]').click();
      assert.equal(await line.last().textContent(), expected);
      const stopped = await assistant.evaluate(() => JSON.parse(sessionStorage['supercalm.voice.tab.v1']).at(-1));
      assert.equal(stopped.author, 'Omni (stopped)');
      assert.equal(stopped.text, expected);
      release();
    }
    await dialog.locator('[data-close]').click();
    streamBehavior = null;
  }
  conversationBehavior = null;
  await assistant.close();
  await browser.close(); browser = null;
  console.log('voice_ready_flow_browser.test ok');
} finally {
  await browser?.close(); model.close(); spark.close(); cleanup();
}
process.exit(0);
