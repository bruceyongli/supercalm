// Spark editing is a capability of the active voice gateway. Older gateways
// still support raw recognition. Never send project history as an editor prompt.
export function supportsEditing(profile, processing) {
  const ext = profile?.extensions?.dictation;
  return ext?.protocol === 'omni-edit-v1' && ext.local_only !== false && ext.modes?.includes(processing);
}

export function dictationContext({ project, session, extra } = {}) {
  const clip = (text, n) => [...String(text || '').replace(/\s+/g, ' ').trim()].slice(0, n).join('');
  const topic = clip([project?.name, session?.title, extra].filter(Boolean).join(' · '), 180);
  const vocabulary = [...new Set(['SuperCalm', project?.name, session?.tool]
    .map(value => clip(value, 48)).filter(Boolean))];
  return { application: 'SuperCalm', ...(topic ? { topic } : {}), vocabulary };
}

export function sparkTranscript(payload, processing) {
  // An empty edited result can be intentional (e.g. noise removed).
  const text = String(payload.text ?? payload.raw_text ?? '').trim();
  return { text, raw_text: payload.raw_text ?? text, polished_text: payload.polished_text ?? '',
    processing: payload.processing ?? processing, model: payload.model,
    edit_calls: payload.edit_calls, edit_status: payload.edit_status, edit_ms: payload.edit_ms };
}
