// Spark editing is a capability of the active voice gateway. Older gateways
// still support raw recognition. Never send project history as an editor prompt.
export function supportsEditing(profile, processing) {
  const ext = profile?.extensions?.dictation;
  return ext?.protocol === 'omni-edit-v1' && ext.local_only !== false && ext.modes?.includes(processing);
}

const toolNames = new Map([['codex', 'Codex'], ['claude', 'Claude Code'], ['pi', 'Pi'], ['agy', 'Antigravity']]);
const productNames = ['Omni', 'Spark', 'WebRTC', 'Tailscale', 'Qwen', 'Nano'];

export function dictationContext({ project, session, extra, agent } = {}) {
  const clip = (text, n) => [...String(text || '').replace(/\s+/g, ' ').trim()].slice(0, n).join('');
  const topic = clip([project?.name, session?.title, extra].filter(Boolean).join(' · '), 180);
  // Keep hints short and stable for the whole take. The selected tool is
  // useful in the new-session dialog, where there is no session record yet.
  const tool = session?.tool || agent;
  const terms = ['SuperCalm', project?.name, toolNames.get(String(tool).toLowerCase()) || session?.tool];
  if (session?.execution_node !== 'local') terms.push(session?.execution_node);
  // Only include product names mentioned by this task. Don't mine past messages
  // or turn arbitrary text from the client into vocabulary.
  for (const name of productNames) {
    if (new RegExp(`\\b${name}\\b`, 'i').test(topic)) terms.push(name);
  }
  const distinct = new Map();
  for (const term of terms) {
    const word = clip(term, 48);
    if (word && !distinct.has(word.toLowerCase())) distinct.set(word.toLowerCase(), word);
  }
  const vocabulary = [...distinct.values()].slice(0, 24);
  return { application: 'SuperCalm', ...(topic ? { topic } : {}), vocabulary };
}

export function sparkTranscript(payload, processing) {
  // An empty edited result can be intentional (e.g. noise removed).
  const text = String(payload.text ?? payload.raw_text ?? '').trim();
  return { text, raw_text: payload.raw_text ?? text, polished_text: payload.polished_text ?? '',
    processing: payload.processing ?? processing, model: payload.model,
    edit_calls: payload.edit_calls, edit_status: payload.edit_status, edit_ms: payload.edit_ms };
}
