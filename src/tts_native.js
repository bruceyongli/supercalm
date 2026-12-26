// Omni owns synthesis and voice selection. Only prepared audio needs a WAV
// container. Live audio goes to the paired browser player unchanged.
import { StringDecoder } from 'node:string_decoder';
export const NATIVE_TTS_MODEL = 'inclusionAI/Ming-3.0-tts-0.5B';
export const SAMPLE_RATE = 44100;
export const PCM_BYTES_PER_SECOND = SAMPLE_RATE * 2;
export const SPEECH_TRANSPORT = 'ming-pcm16';
export function nativeVoice(value = 'auto') {
  if (!value || value === 'auto') return 'auto';
  throw Object.assign(new Error('Omni selects the voice automatically. Choose auto.'), { status: 400, noFallback: true });
}

export function speechRequest(text) {
  return { model: 'omni-voice', app_id: 'supercalm', text, tts_only: true };
}

// Preparation happens on the server, before the browser's textForTts pass. Preserve that existing
// speech fix here too: dotted versions/dates/decimals are one phrase, never sentence stops.
export function textForPreparedSpeech(text) {
  return String(text || '').replace(/(\d)\.(?=\d)/g, '$1 point ').replace(/\s{2,}/g, ' ');
}

// Only the public gateway's hard request limits, not guessed sentences or "natural" pauses.
// Ordinary assistant replies are sent whole; long read-all reports need bounded transport pages.
export function nativeTextParts(text) {
  const parts = []; let part = '', bytes = 0;
  for (const char of String(text)) {
    const size = Buffer.byteLength(char);
    if (part.length + char.length > 2000 || bytes + size > 6000) { parts.push(part); part = ''; bytes = 0; }
    part += char; bytes += size;
  }
  if (part.trim()) parts.push(part);
  return parts;
}

export function pcmFromWav(wav, sampleRate = 24000) {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Invalid native WAV frame');
  let format = false, pcm = null;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const name = wav.toString('ascii', offset, offset + 4), size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > wav.length) throw new Error('Truncated native WAV frame');
    if (name === 'fmt ') {
      if (size < 16 || wav.readUInt16LE(start) !== 1 || wav.readUInt16LE(start + 2) !== 1
        || wav.readUInt32LE(start + 4) !== sampleRate || wav.readUInt16LE(start + 14) !== 16) throw new Error('Unexpected native PCM format');
      format = true;
    }
    if (name === 'data') pcm = wav.subarray(start, start + size);
    offset = start + size + (size % 2);
  }
  if (!format || !pcm?.length || pcm.length % 2) throw new Error('Empty native PCM frame');
  return pcm;
}

export function wavFromPcm(pcm, sampleRate = 24000) {
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function createNativeSpeechDecoder(expectedText) {
  const decoder = new StringDecoder('utf8');
  const segments = [];
  let buffer = '', bytes = 0, count = 0, complete = false, speaker = '', generated = '', actualModel = '';
  const accept = block => {
    const lines = block.split(/\r?\n/);
    const name = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
    const raw = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
    if (!name || !raw) return null;
    const data = JSON.parse(raw);
    if (complete) throw new Error('Native audio after completion');
    if (name === 'error' || name === 'retry') throw Object.assign(new Error(data.message || data.detail || 'Native TTS unavailable'),
      { noFallback: true, status: name === 'retry' ? 429 : 503, retry: name === 'retry' ? data : null,
        retryAfterMs: data.retry_after_ms });
    if (name === 'text' && expectedText == null) generated += String(data.delta || '');
    if (name === 'text' && data.model) actualModel = String(data.model).slice(0, 150);
    if (name === 'audio') {
      if (data.model !== NATIVE_TTS_MODEL || data.precision !== 'BF16' || data.backend !== 'gb10-cuda'
        || data.streaming !== SPEECH_TRANSPORT || data.engine !== 'ming' || data.index !== count
        || data.sample_rate !== SAMPLE_RATE || !['灵小柔', 'US_Emma'].includes(data.voice)
        || (speaker && data.voice !== speaker) || typeof data.audio !== 'string' || data.audio.length > 117600
        || data.audio.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.audio)) throw new Error('Unexpected native TTS identity or frame order');
      const pcm = Buffer.from(data.audio, 'base64');
      if (!pcm.length || pcm.length % 2 || pcm.length > PCM_BYTES_PER_SECOND) throw new Error('Invalid Ming PCM frame');
      const start = bytes / PCM_BYTES_PER_SECOND;
      bytes += pcm.length;
      if (bytes > 24000000 || count >= 10000) throw new Error('Native audio exceeds limit');
      if (data.text || !segments.length) segments.push({ text: data.text || expectedText, start, end: start, index: segments.length });
      segments.at(-1).end = bytes / PCM_BYTES_PER_SECOND;
      speaker = data.voice; count++;
      return { event: name, data: { ...data, start, segmentIndex: segments.length - 1 }, pcm };
    }
    if (name === 'done') {
      if (data.speech_unavailable) throw Object.assign(new Error('Speech unavailable. The text was kept.'), { noFallback: true, status: 503 });
      if ((data.tts_voice && data.tts_voice !== speaker) || (data.audio_frames != null && data.audio_frames !== count)) throw new Error('Incomplete native TTS frames');
      if (!count || data.text !== (expectedText ?? generated) || !data.text) throw new Error('Incomplete native TTS response');
      complete = true;
      if (data.llm_actual_model) actualModel = String(data.llm_actual_model).slice(0, 150);
    }
    return { event: name, data };
  };
  return {
    feed(chunk, deliver) {
      buffer += Buffer.isBuffer(chunk) ? decoder.write(chunk) : String(chunk);
      buffer = buffer.replace(/\r\n/g, '\n');
      const events = []; let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        const event = accept(block);
        if (event) {
          if (deliver) deliver(event);
          else events.push(event);
        }
      }
      if (buffer.length > 1000000) throw new Error('Native event exceeds limit');
      return events;
    },
    finish() {
      buffer += decoder.end();
      if (!complete || buffer.trim()) throw new Error('Native TTS ended without completion');
      return { segments, bytes, speaker, frames: count, text: expectedText ?? generated, actualModel: actualModel || 'unknown', headers: {
        'content-type': 'audio/wav', 'x-tts-engine': 'ming', 'x-tts-model': NATIVE_TTS_MODEL,
        'x-tts-backend': 'gb10-cuda', 'x-tts-precision': 'BF16', 'x-tts-speaker': encodeURIComponent(speaker), 'x-tts-sample-rate': String(SAMPLE_RATE),
      } };
    },
  };
}

export function nativeSpeechFromSse(body, expectedText) {
  const decoder = createNativeSpeechDecoder(expectedText);
  const frames = decoder.feed(body).filter(event => event.pcm).map(event => event.pcm);
  const result = decoder.finish();
  return { ...result, audio: wavFromPcm(Buffer.concat(frames), SAMPLE_RATE) };
}
