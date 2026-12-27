import { OmniASR } from './vendor/omni/omni-asr.mjs';
import { joinSpeech } from './common.js';

// Revisions are display-only. Keep them out of the editable/submittable input.
export function dictationPreview(asr, update) {
  const edits = new Map();
  let documentReady = false;
  return event => {
    if (documentReady) return;
    // Only segment previews need joining. The editor owns paragraph boundaries
    // in the complete snapshot, even when it kept a paragraph per segment.
    if (event?.event === 'document_final') {
      documentReady = true;
      return update(event.text);
    }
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
  asr.done.catch(error => { if (!signal.aborted) interrupted(error, asr.confirmedText); });
  asr.media?.getAudioTracks()[0]?.addEventListener('ended', () => {
    if (!asr.settled && !asr.finishing) asr.fail(Error('Microphone disconnected'));
  }, { once: true });
  return async () => {
    const done = await asr.finish();
    return { text: done.aios_rejected ? '' : done.text, rejected: done.aios_rejected, raw_text: asr.confirmedText };
  };
}
