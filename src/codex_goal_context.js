// Codex records automatic goal continuations as user-role messages. Match
// only a complete native envelope, never keywords in an operator's request.
const goalEnvelope = /^\s*<codex_internal_context\s+source\s*=\s*(["'])goal\1\s*>[\s\S]*?<\/codex_internal_context>\s*$/;

export function codexGoalContext(text) {
  return typeof text === 'string' && goalEnvelope.test(text);
}

export function codexUserContent(payload) {
  const parts = (payload.content || []).filter(c => c.type === 'input_text' || c.type === 'text');
  const visible = parts.filter(c => !codexGoalContext(c.text));
  return { text: visible.map(c => c.text || '').join('\n'), goal: parts.length !== visible.length };
}
