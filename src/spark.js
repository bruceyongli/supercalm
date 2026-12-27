import { supportsEditing, dictationContext, sparkTranscript } from './dictation.js';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile, readFile, rm, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FFMPEG } from './config.js';
import { route, json, readBody } from './server.js';
import { getSpeech, getVoiceOverride, getVoiceConfig } from './model_providers.js';
import { transcribeCodex } from './stt_codex.js';
import { resolveChain, normalizeAgentHint } from './voice_chain.js';
import { voiceProviders, availabilityMap } from './voice_providers.js';
import { guardTranscript, sttContextPrompt, normalizeLangs } from './stt_guard.js';
import { getSession, getProject } from './store.js';
import { omniRequest, omniProfile } from './omni_client.js';

export function sparkEnabled() {
  return !getVoiceOverride()?.sparkDisabled;
}

const STT_POLISH_DEFAULT = /^(1|true|yes|on)$/i.test(process.env.AIOS_STT_POLISH || 'false');
const STT_FORCE_TRANSCODE = /^(1|true|yes|on)$/i.test(process.env.AIOS_STT_TRANSCODE || 'false');

// Fallback normalizer for unsupported/failed uploads. Spark production accepts compressed
// browser audio directly, but 16 kHz mono WAV remains the safest retry format.
async function toWav(audio, ext) {
  const dir = await mkdtemp(join(tmpdir(), 'aios-stt-'));
  const inp = join(dir, 'in.' + ext);
  const out = join(dir, 'out.wav');
  try {
    await writeFile(inp, audio);
    await new Promise((resolve, reject) => {
      let err = '';
      const ff = spawn(FFMPEG, ['-y', '-hide_banner', '-i', inp, '-ac', '1', '-ar', '16000', '-f', 'wav', out], {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      ff.stderr.on('data', (d) => (err += d));
      ff.on('error', reject);
      ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${err.trim().split('\n').slice(-3).join(' | ').slice(-400)}`))));
    });
    return await readFile(out);
  } finally {
    rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function extFor(ct = '') {
  const m = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav' };
  return m[ct.split(';')[0].trim()] || 'webm';
}

function baseContentType(ct = '') {
  return ct.split(';')[0].trim().toLowerCase();
}

function sparkAcceptsAudio(ct = '') {
  return new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/m4a', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mpeg']).has(baseContentType(ct));
}

function buildMultipart(fields, fileField, fileBuf, filename, fileType) {
  const boundary = '----aios' + randomBytes(10).toString('hex');
  const pre = [];
  for (const [k, v] of Object.entries(fields)) {
    pre.push(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`);
  }
  pre.push(`--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${filename}"\r\nContent-Type: ${fileType}\r\n\r\n`);
  const body = Buffer.concat([Buffer.from(pre.join('')), fileBuf, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

function boolQuery(req, name, fallback) {
  const value = new URL(req.url, 'http://aios.local').searchParams.get(name);
  if (value == null) return fallback;
  return /^(1|true|yes|on)$/i.test(value);
}

async function transcribeWithSpark({ audio, contentType, language, processing, context, signal }) {
  const ext = extFor(contentType);
  // The file endpoint chooses its engine. A streaming Nano model ID is rejected here.
  const fields = { language, processing, response_format: 'json' };
  if (context) fields.context = JSON.stringify(context);
  const { body, contentType: multipartType } = buildMultipart(
    fields,
    'file',
    audio,
    `speech.${ext}`,
    baseContentType(contentType) || 'application/octet-stream'
  );
  return omniRequest('POST', '/audio/transcriptions', { body, contentType: multipartType, signal });
}

// OpenAI-compatible speech provider (Settings → Voice): the no-Spark STT path. Same multipart
// shape as Spark; `language` omitted when 'auto' (OpenAI rejects it), bearer only when a key exists.
async function transcribeWithProvider(sp, { audio, contentType, language, prompt }) {
  const ext = extFor(contentType);
  const fields = { model: sp.stt_model || 'whisper-1', response_format: 'json' };
  if (language && language !== 'auto') fields.language = language;
  if (prompt) fields.prompt = prompt; // OpenAI-compatible biasing prompt (context grounding)
  const { body, contentType: multipartType } = buildMultipart(
    fields, 'file', audio, `speech.${ext}`, baseContentType(contentType) || 'application/octet-stream'
  );
  const r = await fetch((sp.stt_base_url || sp.base_url) + '/v1/audio/transcriptions', {
    method: 'POST',
    headers: { 'content-type': multipartType, ...(sp.api_key ? { authorization: `Bearer ${sp.api_key}` } : {}) },
    body,
    signal: AbortSignal.timeout(120000),
  });
  return { status: r.status, body: Buffer.from(await r.arrayBuffer()) };
}

function speechContext(sid, pid, agent, extra) {
  const session = sid ? getSession(sid) : null;
  const projectId = session?.project_id || pid;
  return { session, project: projectId ? getProject(projectId) : null, agent, extra };
}

async function liveMode(agent) {
  const cfg = getVoiceConfig().stt;
  const providers = await voiceProviders();
  const chain = resolveChain({ capability: 'stt', ...cfg, avail: availabilityMap(providers), agentHint: normalizeAgentHint(agent) });
  if (chain[0] !== 'spark') return null;
  const profile = await omniProfile(), stream = profile.extensions?.streaming_input;
  const mode = stream?.modes?.dictation;
  if (!profile.asr?.ready || stream?.protocol !== 'omni-voice-stream-v1' || !mode?.asr_only
    || !mode.continuous || mode.llm_tts !== false) return null;
  return supportsEditing(profile, 'dictation') ? 'dictation' : 'raw';
}

route('GET', '/api/voice/dictation', async (req, res) => {
  const agent = new URL(req.url, 'http://aios.local').searchParams.get('agent');
  json(res, 200, { processing: await liveMode(agent) });
});

export async function prepareDictation({ sessionId, projectId, agent, langs, processing }) {
  if (await liveMode(agent) !== processing) throw Object.assign(Error('Dictation settings changed. Try again.'), { status: 409 });
  const allowed = normalizeLangs(langs ?? process.env.AIOS_STT_LANGS);
  const context = processing === 'dictation' ? dictationContext(speechContext(sessionId, projectId, agent)) : undefined;
  return { alive: () => true, dictation: true, context, language: allowed.length === 1 ? allowed[0] : 'auto',
    reject: text => guardTranscript(text, { langs: allowed }).rejected };
}

// Browser records audio and POSTs the raw bytes here. We resolve the STT chain (provider registry +
// the user's Hears-you selection, matching the session agent) and walk it, each falling through only on
// an eligible failure. See docs/specs/voice-providers-redesign.md.
route('POST', '/api/transcribe', async (req, res) => {
  const ct = req.headers['content-type'] || 'audio/webm';
  const url = new URL(req.url, 'http://aios.local');
  let language = url.searchParams.get('language') || 'auto';
  const processing = url.searchParams.get('processing') ?? (boolQuery(req, 'polish', STT_POLISH_DEFAULT) ? 'dictation' : 'raw');
  if (!['raw', 'verbatim', 'clean', 'dictation', 'professional'].includes(processing))
    return json(res, 400, { error: 'Invalid speech processing mode' });
  const polish = ['dictation', 'professional'].includes(processing);
  const agentHint = normalizeAgentHint(url.searchParams.get('agent'));
  const backend = url.searchParams.get('backend');
  const forced = backend === 'provider' ? 'cloud' : backend === 'spark' ? 'spark' : null;
  // Operator 2026-08-12 ("what the heck kind of language … it's not actually read the context"):
  // dictation is grounded in the operator's languages + the real session/project context, and every
  // backend's output goes through guardTranscript before it can become a task/reply/title.
  // `langs` = the languages dictation may legitimately be in (client sends en/zh + device languages;
  // env AIOS_STT_LANGS overrides the default). One single lang → hard-pin recognition instead of auto.
  const langs = normalizeLangs(url.searchParams.get('langs') ?? process.env.AIOS_STT_LANGS ?? '');
  if (language === 'auto' && langs.length === 1) language = langs[0];
  let source = {};
  try {
    source = speechContext(url.searchParams.get('session'), url.searchParams.get('project'), url.searchParams.get('agent'),
      (url.searchParams.get('context') || '').slice(0, 300));
  } catch {}
  const prompt = sttContextPrompt({ ...source, langs });
  // Reject wrong-language/stock-hallucination output; hand the raw text back for diagnostics. 200 —
  // "heard nothing usable" is a normal outcome every mic surface already handles as empty input.
  const finish = (out) => {
    const verdict = guardTranscript(out.text, { langs });
    if (!verdict.ok) {
      console.error('[aios] stt rejected (%s)', verdict.rejected);
      return json(res, 200, { ...out, text: '', raw_text: out.raw_text || verdict.raw, rejected: verdict.rejected });
    }
    return json(res, 200, out);
  };
  let audio;
  try {
    audio = await readBody(req, 40 * 1024 * 1024);
  } catch (e) {
    return json(res, 413, { error: 'audio too large' });
  }
  if (audio.length < 500) return json(res, 400, { error: 'no audio captured — the recording was empty' });
  console.error('[aios] transcribe: ct=%s bytes=%d agent=%s langs=%s ctx=%s', ct, audio.length, agentHint || '-', langs.join('+') || '-', prompt ? 'y' : '-');

  const speech = getSpeech({ redact: false });
  const avail = availabilityMap(await voiceProviders());
  const cfg = getVoiceConfig();
  // Diagnostics exercise only the provider being tested, regardless of the saved chain.
  const candidates = forced
    ? (avail[forced]?.available ? [forced] : [])
    : resolveChain({ capability: 'stt', primary: cfg.stt.primary, fallbacks: cfg.stt.fallbacks, avail, agentHint });
  if (!candidates.length) {
    return json(res, 502, { error: 'no speech-to-text available — sign in to Codex, enable Spark, add a cloud provider in Settings → Voice, or use on-device dictation' });
  }

  // Cancel server work the moment the browser gives up (today it kept uploading + falling back).
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ctrl.abort(); });
  let wavP = null; // transcode once, lazily, shared across candidates that need WAV
  const getWav = () => (wavP ||= toWav(audio, extFor(ct)));

  const errors = [];
  for (const name of candidates) {
    if (ctrl.signal.aborted) break;
    try {
      if (name === 'browser') {
        // The server can't run on-device STT — tell the client to use its live recognizer. Any real
        // audio the client captured is already available to it (live.getText()).
        return json(res, 409, { useBrowser: true, error: 'use on-device dictation', backend: 'browser' });
      }
      if (name === 'codex') {
        const { text } = await transcribeCodex(await getWav(), { signal: ctrl.signal });
        return finish({ text, raw_text: text, polished_text: '', language, polish, transcoded: true, backend: 'codex' });
      }
      if (name === 'spark') {
        const out = await runSpark({ audio, ct, language, processing, source, getWav, signal: ctrl.signal });
        if (out) return finish(out);
        errors.push('spark: no result');
      } else if (name === 'cloud') {
        const out = await runProvider({ speech, audio, ct, language, polish, prompt, getWav });
        if (out) return finish(out);
        errors.push('cloud: no result');
      }
    } catch (e) {
      // Typed subscription failures + spark/cloud throws all fall through to the next candidate.
      console.error(`[aios] stt ${name} failed, falling through:`, e.kind ? `${e.kind}: ${e.message}` : e.message);
      errors.push(`${name}: ${e.kind || e.message}`);
    }
  }
  json(res, 502, { error: 'transcription failed (all sources): ' + errors.join('; ').slice(0, 400) });
});

// Spark candidate: direct if it accepts the container, else transcode; returns the normalized response
// object or null (caller falls through). Throws only on a hard error worth logging.
async function runSpark({ audio, ct, language, processing, source, getWav, signal }) {
  if (processing !== 'raw' && !supportsEditing(await omniProfile(), processing)) processing = 'raw';
  const context = ['dictation', 'professional'].includes(processing) ? dictationContext(source) : undefined;
  const options = { language, processing, context, signal };
  let r, transcoded = false;
  if (!STT_FORCE_TRANSCODE && sparkAcceptsAudio(ct)) r = await transcribeWithSpark({ ...options, audio, contentType: ct });
  // Only retry a rejected container. Never replay a completed recording on a
  // lost response, admission failure, or unsupported editing option.
  if (!r || (extFor(ct) !== 'wav' && (r.status === 415 || ([400, 422].includes(r.status)
    && /decode|codec|format|container|audio recognition failed/i.test(r.body.toString('utf8')))))) {
    r = await transcribeWithSpark({ ...options, audio: await getWav(), contentType: 'audio/wav' });
    transcoded = true;
  }
  if (r.status !== 200) { console.error('[aios] spark transcription failed:', r.status); return null; }
  const payload = JSON.parse(r.body.toString('utf8'));
  if (typeof payload.text !== 'string' && typeof payload.raw_text !== 'string') throw Error('Invalid file transcript');
  return { ...sparkTranscript(payload, processing), language: payload.language || language, timings: payload.timings,
    polish: ['dictation', 'professional'].includes(processing), transcoded, backend: 'spark' };
}

// Provider candidate: original audio first (as before), then one WAV retry (local servers that only
// accept wav). Returns the normalized response object or null.
async function runProvider({ speech, audio, ct, language, polish, prompt, getWav }) {
  let r = await transcribeWithProvider(speech, { audio, contentType: ct, language, prompt });
  let transcoded = false;
  if (r.status >= 400) {
    try { r = await transcribeWithProvider(speech, { audio: await getWav(), contentType: 'audio/wav', language, prompt }); transcoded = true; } catch {}
  }
  if (r.status >= 400) { console.error('[aios] cloud stt failed:', r.status); return null; }
  return normalizeSttPayload(r.body.toString('utf8'), { backend: 'cloud', language, polish, transcoded });
}

function normalizeSttPayload(txt, { backend, language, polish, transcoded }) {
  let payload = {};
  try { payload = JSON.parse(txt); } catch { payload = { text: txt }; }
  const text = polish
    ? payload.polished_text || payload.text || payload.raw_text || ''
    : payload.raw_text || payload.text || '';
  return {
    text: String(text).trim(),
    raw_text: payload.raw_text || '',
    polished_text: payload.polished_text || '',
    language: payload.language || language,
    timings: payload.timings || undefined,
    model: payload.model || undefined,
    polish,
    transcoded,
    backend,
  };
}

// Full voice state for Settings → Voice: the provider registry (caps + live status), the current
// TTS/STT selection, and the resolved chains. Booleans/labels only — never tokens/accounts.
route('GET', '/api/voice/state', async (req, res) => {
  const providers = await voiceProviders();
  const avail = availabilityMap(providers);
  const cfg = getVoiceConfig();
  json(res, 200, {
    providers,
    config: cfg,
    resolved: {
      tts: resolveChain({ capability: 'tts', primary: cfg.tts.primary, fallbacks: cfg.tts.fallbacks, avail }),
      stt: resolveChain({ capability: 'stt', primary: cfg.stt.primary, fallbacks: cfg.stt.fallbacks, avail }),
    },
  });
});

// Diagnostics: confirm Supercalm -> Spark reachability.
route('GET', '/api/spark/health', async (req, res) => {
  const profile = await omniProfile();
  json(res, 200, { status: profile.asr?.ready && profile.tts?.ready && profile.llm?.ready ? 200 : 503,
    via: profile.ingress ? 'Spark · ' + profile.ingress : 'unavailable', profile });
});

route('GET', '/api/voice/profile', async (_req, res) => json(res, 200, await omniProfile()));

console.log('[aios] spark transcription proxy ready');
