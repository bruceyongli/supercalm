import { OmniASR } from './vendor/omni/omni-asr.mjs';

import { joinSpeech } from './common.js';

export function speechDocument(text, segments) {
  // The gateway mirrors the SDK's blank-line separators. Retain a deliberately
  // structured edit (including line breaks inside a single segment).
  if (segments.length < 2) return text;
  const parts = text.split(/\r?\n[ \t]*\r?\n/);
  return parts.length > 1 && parts.length <= segments.length ? joinSpeech(parts) : text;
}

// Revisions are display-only. Keep them out of the editable/submittable input.
export function dictationPreview(asr, update) {
  const edits = new Map();
  return event => {
    if (event?.event === 'document_final') return update(speechDocument(event.text, asr.segments));
    if (event) {
      const id = event.segment_id;
      if (!Number.isInteger(id) || id < 0 || id > asr.segments.length
        || edits.get(id)?.revision > event.revision) return;
      edits.set(id, event);
    }
    const segments = [...asr.segments, asr.draft];
    update(joinSpeech(segments.map((text, id) => edits.get(id)?.text ?? text)));
  };
}

export async function openDictation({ processing, agent, query, langs, signal, preview, interrupted }) {
  const params = new URLSearchParams(query);
  const asr = new OmniASR({ base: 'api/voice/input/sessions', headers: {}, appId: 'supercalm',
    continuous: true, processing, onTranscript: data => { if (!data.final) display(); },
    onEdit: event => display(event) });
  const display = dictationPreview(asr, preview);
  const start = asr.client.start.bind(asr.client);
  asr.client.start = options => start({ ...options, processing, agent,
    sessionId: params.get('session') || undefined, projectId: params.get('project') || undefined, langs });
  signal.throwIfAborted();
  signal.addEventListener('abort', () => void asr.stop(), { once: true });
  await asr.listen();
  signal.throwIfAborted();
  asr.done.catch(error => { if (!signal.aborted) interrupted(error, joinSpeech(asr.segments)); });
  asr.media?.getAudioTracks()[0]?.addEventListener('ended', () => {
    if (!asr.settled && !asr.finishing) asr.fail(Error('Microphone disconnected'));
  }, { once: true });
  return async () => {
    const done = await asr.finish();
    return { text: done.aios_rejected ? '' : speechDocument(done.text, asr.segments), rejected: done.aios_rejected, raw_text: asr.confirmedText };
  };
}
