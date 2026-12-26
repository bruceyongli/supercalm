import http from 'node:http';
import { route, json, readJson } from './server.js';
import { sparkEnabled } from './spark.js';
import { omniRequest, omniProfile, omniHttpError } from './omni_client.js';
import { getSpeech, getVoiceOverride, getVoiceConfig } from './model_providers.js';
import { resolveChain } from './voice_chain.js';
import { voiceProviders, availabilityMap } from './voice_providers.js';
import { createNativeSpeechDecoder, nativeTextParts, speechRequest, SPEECH_TRANSPORT, PCM_BYTES_PER_SECOND, SAMPLE_RATE, wavFromPcm, textForPreparedSpeech } from './tts_native.js';

// TTS for the voice concierge. Two backends:
//   'spark' (default) — authenticated loopback proxy → Omni, explicitly tts_only.
//   'local'           — the macOS `say` + ffmpeg service on host (fast, robotic).
// Native failures retain the report for manual retry, never silently change its voice.
// Flip the default instantly with AIOS_TTS_BACKEND=local (no redeploy needed).
const TTS_PORT = Number(process.env.AIOS_TTS_PORT || 17071);
const LOCAL_VOICE = process.env.AIOS_LOCAL_TTS_VOICE || 'alloy'; // safe alias for the macOS-say fallback
const TTS_BACKEND = (process.env.AIOS_TTS_BACKEND || 'spark').toLowerCase();
const TTS_FORMATS = new Set(['mp3', 'wav', 'aac', 'aiff', 'flac', 'opus', 'pcm']);

// The live TTS chain config, for Settings → Voice to SHOW what's actually active (developers were told
// "Spark is configured" but saw an empty form — this surfaces the real service). All env-derived.
export function voiceConfig() {
  const ov = getVoiceOverride();
  return { backend: TTS_BACKEND, ttsEngine: 'ming', ttsVoice: 'auto', ttsInstruct: '',
    localTtsPort: TTS_PORT, localVoice: LOCAL_VOICE, sparkDisabled: !!ov?.sparkDisabled };
}

function normalizeFormat(format) {
  const value = String(format || '').trim().toLowerCase();
  return TTS_FORMATS.has(value) ? value : 'mp3';
}

function proxyTtsHeaders(upstreamHeaders = {}, source = 'spark') {
  const out = {
    'content-type': upstreamHeaders['content-type'] || 'audio/mpeg',
    'cache-control': 'no-store',
    'x-aios-tts-source': source,
  };
  for (const name of ['x-tts-engine', 'x-tts-backend', 'x-tts-model', 'x-tts-precision', 'x-tts-speaker', 'x-tts-sample-rate', 'x-tts-language', 'x-tts-timings']) {
    if (upstreamHeaders[name]) out[name] = upstreamHeaders[name];
  }
  return out;
}

// Buffered and live playback use the same upstream contract and validation.
async function readSpeech(part, signal, emit, onDrain) {
  const decoder = createNativeSpeechDecoder(part.trim());
  const response = await omniRequest('POST', '/voice/turns', { body: speechRequest(part),
    signal, maxBytes: 36000000, timeout: 60000,
    onChunk(chunk, upstream) {
      if (!String(upstream.headers['content-type']).startsWith('text/event-stream')) throw new Error('Expected native speech stream');
      let writable = true;
      decoder.feed(chunk, event => { if (event.pcm) writable = emit(event) && writable; });
      if (!writable && !upstream.isPaused()) {
        upstream.pause();
        onDrain(() => upstream.resume());
      }
    },
  });
  if (response.status !== 200) throw omniHttpError(response);
  return decoder.finish();
}

async function speakSpark(text, signal) {
  const pcm = [], segments = [];
  let headers, bytes = 0;
  for (const part of nativeTextParts(text)) {
    const offset = bytes / PCM_BYTES_PER_SECOND;
    const spoken = await readSpeech(part, signal, event => {
      bytes += event.pcm.length;
      if (bytes > 32000000) throw new Error('Prepared speech exceeds limit');
      pcm.push(event.pcm);
      return true;
    });
    headers = spoken.headers;
    for (const segment of spoken.segments) segments.push({ ...segment, index: segments.length, start: offset + segment.start, end: offset + segment.end });
  }
  return { audio: wavFromPcm(Buffer.concat(pcm), SAMPLE_RATE), headers, segments };
}

function speakLocal(text) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify({ model: 'tts-local', voice: LOCAL_VOICE, input: text, response_format: 'mp3', speed: 1.0 }));
    const up = http.request(
      { host: '127.0.0.1', port: TTS_PORT, path: '/v1/audio/speech', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': payload.length }, timeout: 20000 },
      (r) => {
        const ch = [];
        r.on('data', (c) => ch.push(c));
        r.on('end', () => {
          const buf = Buffer.concat(ch);
          if ((r.statusCode || 0) >= 400) return reject(new Error(`local tts ${r.statusCode}: ${buf.toString('utf8').slice(0, 200)}`));
          resolve(buf);
        });
      }
    );
    up.on('error', reject);
    up.on('timeout', () => up.destroy(new Error('local tts timeout')));
    up.write(payload);
    up.end();
  });
}

// OpenAI-compatible /v1/audio/speech (the Settings → Voice speech provider): the no-Spark TTS path —
// OpenAI/local Kokoro-FastAPI/openedai-speech/speaches all speak this shape. Speaking-style
// `instructions` (per-request instruct wins over the saved config) go out only when set: OpenAI's
// newer TTS (gpt-4o-mini-tts+) honors them; servers that don't know the param never see it.
async function speakProvider(sp, text, format, instruct = '') {
  const style = String(instruct || sp.tts_instructions || '').slice(0, 300);
  const r = await fetch(sp.base_url + '/v1/audio/speech', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(sp.api_key ? { authorization: `Bearer ${sp.api_key}` } : {}) },
    body: JSON.stringify({ model: sp.tts_model || 'tts-1', input: text, voice: sp.tts_voice || 'alloy', response_format: format, ...(style ? { instructions: style } : {}) }),
    signal: AbortSignal.timeout(25000),
  });
  if (!r.ok) throw new Error(`provider tts ${r.status}: ${(await r.text().catch(() => '')).slice(0, 160)}`);
  return { audio: Buffer.from(await r.arrayBuffer()), contentType: r.headers.get('content-type') || '' };
}

// Which server-side TTS providers to try, in order. Normally the resolved TTS chain (Speaks selection),
// filtered to the ones the SERVER can run (spark/cloud/macos — 'browser' is client-side). A `b.backend`
// value forces ONE provider (the Settings/ops Test buttons: spark | provider/api → cloud | local → macos).
async function ttsServerChain(b) {
  const forced = b.backend ? ({ spark: 'spark', provider: 'cloud', api: 'cloud', local: 'macos' })[b.backend] : null;
  if (forced) return [forced];
  const avail = availabilityMap(await voiceProviders());
  const cfg = getVoiceConfig();
  return resolveChain({ capability: 'tts', primary: cfg.tts.primary, fallbacks: cfg.tts.fallbacks, avail })
    .filter((id) => id !== 'browser'); // browser TTS is the client's job
}

// Browser POSTs text here; we synthesize and return audio, walking the resolved TTS chain with fallback.
export async function synthesizeSpeech(b, signal = AbortSignal.timeout(120000)) {
  const text = textForPreparedSpeech(String(b.text || '').slice(0, 4000));
  if (!text.trim()) throw new Error('text required');
  const format = normalizeFormat(b.response_format || b.format || 'mp3');

  const chain = await ttsServerChain(b);
  if (!b.backend && getVoiceConfig().tts.primary === 'spark' && chain[0] !== 'spark') {
    throw Object.assign(new Error('The selected Omni voice proxy is not configured. Your report is kept; no voice fallback.'), { status: 503, noFallback: true });
  }
  let audio = null, responseHeaders = null, lastErr = '', segments = [];
  for (const name of chain) {
    try {
      if (name === 'spark') {
        if (!sparkEnabled()) continue;
        const r = await speakSpark(text, signal);
        audio = r.audio; segments = r.segments || []; responseHeaders = proxyTtsHeaders(r.headers, 'spark'); break;
      }
      if (name === 'cloud') {
        const speech = getSpeech({ redact: false });
        if (!(speech?.enabled && speech.base_url)) continue;
        const r = await speakProvider(speech, text, format, b.instruct);
        audio = r.audio; responseHeaders = proxyTtsHeaders({}, 'api');
        responseHeaders['x-tts-backend'] = 'api'; responseHeaders['x-tts-engine'] = speech.tts_model || 'tts-1';
        if (r.contentType) responseHeaders['content-type'] = r.contentType; break;
      }
      if (name === 'macos') {
        audio = await speakLocal(text); responseHeaders = proxyTtsHeaders({}, 'local');
        responseHeaders['x-tts-engine'] = 'local'; responseHeaders['x-tts-backend'] = 'macos-say'; break;
      }
    } catch (e) {
      if (name === 'spark') throw Object.assign(e, { noFallback: true });
      lastErr = e.message; console.error(`[aios] tts ${name} failed, falling through:`, e.message);
      if (b.readyOnly && name === chain[0]) throw e; // do not ring with a silently downgraded voice
    }
  }
  if (!audio) throw new Error('tts unavailable: ' + (lastErr || 'no server TTS provider available — using device voice'));
  return { audio, headers: responseHeaders || proxyTtsHeaders({}, 'unknown'), segments };
}

route('POST', '/api/tts', async (req, res) => {
  const b = await readJson(req).catch(() => ({}));
  if (!String(b.text || '').trim()) return json(res, 400, { error: 'text required' });
  try {
    const ctrl = new AbortController();
    res.once('close', () => { if (!res.writableEnded) ctrl.abort(); });
    const { audio, headers } = await synthesizeSpeech(b, AbortSignal.any([ctrl.signal, AbortSignal.timeout(120000)]));
    res.writeHead(200, headers); res.end(audio);
  } catch (e) { json(res, e.status || 502, { error: e.message, noFallback: !!e.noFallback, retryAfterMs: e.retryAfterMs }); }
});

route('POST', '/api/tts/stream', async (req, res) => {
  const b = await readJson(req).catch(() => ({}));
  const text = String(b.text || '').slice(0, 4000);
  if (!text.trim()) return json(res, 400, { error: 'text required' });
  // Streaming only works via Spark, so it kicks in only when Spark is the EFFECTIVE primary server-TTS
  // (the resolved TTS chain leads with spark). Otherwise 409 → the client uses single-shot /api/tts,
  // which walks the full chain (cloud/macos). So a user whose Speaks primary is cloud never gets spark
  // audio on long text.
  const chain = await ttsServerChain(b);
  if (chain[0] !== 'spark' || !sparkEnabled()) return json(res, 409, { error: 'streaming requires the spark backend' });
  return streamNativeSpeech(textForPreparedSpeech(text), res);
});

// Known text is published once by the caller. Only validated audio crosses
// this boundary, even if Omni echoes the input or needs several requests.
export async function relayNativeSpeech(text, { signal, emit, onDrain }) {
  let frames = 0, bytes = 0, segmentBase = 0, speaker;
  for (const part of nativeTextParts(text)) {
    const offset = bytes / PCM_BYTES_PER_SECOND;
    const result = await readSpeech(part, signal, event => {
      bytes += event.pcm.length;
      if (bytes > 32000000 || frames >= 10000) throw new Error('Native audio exceeds limit');
      if (!frames) emit('metadata', { transport: SPEECH_TRANSPORT, sampleRate: SAMPLE_RATE, engine: 'ming', voice: 'auto' });
      return emit('audio', { ...event.data, index: frames++, start: offset + event.data.start,
        segmentIndex: segmentBase + event.data.segmentIndex, pageStart: event.data.index === 0 });
    }, onDrain);
    speaker ??= result.speaker;
    segmentBase += result.segments.length;
  }
  return { text, frames, speaker };
}

async function streamNativeSpeech(text, res) {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 240000);
  const disconnect = () => { if (!res.writableEnded) ctrl.abort(); };
  res.on('close', disconnect); res.on('error', disconnect);
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  try {
    const { frames } = await relayNativeSpeech(text, { signal: ctrl.signal, onDrain: resume => res.once('drain', resume),
      emit(event, data) {
        if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-aios-tts-source': 'spark' });
        return send(event, data);
      } });
    send('done', { text, frames }); res.end();
  } catch (error) {
    if (!res.destroyed) {
      if (!res.headersSent) json(res, error.status || 503, { error: error.message, noFallback: true, retryAfterMs: error.retryAfterMs });
      else { send(error.retry ? 'retry' : 'error', { ...error.retry, detail: error.message, partial: true }); res.end(); }
    }
  } finally {
    clearTimeout(timeout); res.off('close', disconnect); res.off('error', disconnect);
  }
}

function localHealth() {
  return new Promise((resolve) => {
    const up = http.request({ host: '127.0.0.1', port: TTS_PORT, path: '/api/health', method: 'GET', timeout: 6000 }, (r) => {
      const ch = [];
      r.on('data', (c) => ch.push(c));
      r.on('end', () => { try { resolve(JSON.parse(Buffer.concat(ch).toString('utf8'))); } catch { resolve(null); } });
    });
    up.on('error', () => resolve(null));
    up.on('timeout', () => { up.destroy(); resolve(null); });
    up.end();
  });
}

route('GET', '/api/tts/health', async (req, res) => {
  const vc = voiceConfig(); // effective config, not raw env — health must describe what /api/tts actually does
  if (vc.backend === 'spark' && sparkEnabled()) {
    try {
      const h = await omniProfile();
      return json(res, 200, { ok: h.tts?.ready === true && h.tts.streaming === SPEECH_TRANSPORT,
        backend: 'spark', engine: vc.ttsEngine, voice: 'auto', tts_available: h.tts?.ready === true,
        ...h.tts, extensions: h.extensions });
    } catch (e) {
      return json(res, 502, { ok: false, backend: 'spark', error: e.message });
    }
  }
  const h = await localHealth();
  json(res, h ? 200 : 502, { ok: !!h, backend: 'local', tts_available: !!(h && h.tts_available), engine: h && h.tts_engine });
});

console.log(`[aios] tts proxy ready (backend=${TTS_BACKEND}${TTS_BACKEND === 'spark' ? ` -> Spark Ming TTS` : ` -> 127.0.0.1:${TTS_PORT} say`})`);
