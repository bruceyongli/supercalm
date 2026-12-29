// Native Codex question contracts. Async tools acknowledge delivery, not an operator answer.
export function codexQuestionCall(payload) {
  const name = String(payload?.name || '').split('.').at(-1);
  if (payload?.type !== 'function_call' || !['request_user_input', 'request_user_input_async'].includes(name)) return null;
  let args;
  try { args = typeof payload.arguments === 'string' ? JSON.parse(payload.arguments) : payload.arguments; } catch { return null; }
  if (!args || typeof args !== 'object') return null;
  const mode = name.endsWith('_async') ? 'async' : 'blocking';
  const raw = Array.isArray(args.questions) && args.questions.length ? args.questions : [args];
  const questions = raw.slice(0, 8).map((q, index) => ({
    id: String(q.id ?? index),
    header: String(q.header || '').slice(0, 100),
    question: String(q.question || q.title || q.prompt || 'Needs your decision').slice(0, 4000),
    multiSelect: !!(q.multiSelect || q.multi_select),
    options: (Array.isArray(q.options) ? q.options : []).slice(0, 16).map(o => typeof o === 'string'
      ? { label: o.slice(0, 1000) }
      : { label: String(o?.label || o?.key || '').slice(0, 1000), ...(o?.key != null ? { key: String(o.key) } : {}), description: String(o?.description || '').slice(0, 2000) }),
  }));
  if (new Set(questions.map(q => q.id)).size !== questions.length) questions.forEach((q, i) => { q.id = String(i); });
  return { id: payload.call_id, mode, questions };
}

export function questionMirror(questions) {
  return questions.map(q => [q.question, ...q.options.map(o => `- ${o.label}`)].join('\n')).join('\n\n');
}

export function storedQuestion(session) {
  try { return typeof session?.structured_question === 'string' ? JSON.parse(session.structured_question) : session?.structured_question || null; } catch { return null; }
}

const singleLine = value => String(value ?? '').replace(/\s+/g, ' ').trim();

// Validate the whole native call before touching the pane. Old option-only clients
// didn't send question_id, so require an unambiguous exact title in that case.
export function asyncAnswerText(prompt, rows) {
  if (!prompt?.questions?.length || rows.length !== prompt.questions.length) return null;
  const lines = [];
  for (const [index, q] of prompt.questions.entries()) {
    const row = rows[index], title = singleLine(q.question);
    if (row?.ask_id !== prompt.id || singleLine(row.question) !== title) return null;
    if (row.question_id == null ? prompt.questions.some(other => other !== q && singleLine(other.question) === title)
      : String(row.question_id) !== q.id) return null;
    let answer;
    if (typeof row.text === 'string') {
      if (row.question_id == null || row.values?.length || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.text)) return null;
      answer = row.text.trim().replace(/\r\n?|\n/g, '\n  ');
      if (!answer || row.text.length > 4000) return null;
    } else {
      const values = row.values;
      if (!Array.isArray(values) || !values.length || values.length > (q.multiSelect ? q.options.length : 1)) return null;
      const labels = values.map(value => q.options.find(o => o.label === value?.label &&
        (!value.key || String(o.key) === String(value.key)))?.label);
      if (labels.some(label => !singleLine(label)) || new Set(labels).size !== labels.length) return null;
      answer = labels.map(singleLine).join(', ');
    }
    lines.push(`${title}: ${answer}`);
  }
  return lines.join('\n');
}

// One line per question, indented continuation lines for literal multiline answers.
// Native history outlives structured_question (the latest call only). Never fan a
// bare message out across a group, even if there's only one free-text field.
export function questionAnswers(questions, text) {
  const body = String(text ?? '').trim();
  if (!body || !questions?.length) return [];
  const lines = body.split(/\r?\n(?!  )/);
  const entries = questions.map((q, i) => {
    const question = q.question ?? q.body;
    const prefix = singleLine(question) + ': ';
    if (!lines[i]?.startsWith(prefix)) return null;
    const answer = lines[i].slice(prefix.length).replace(/\r?\n  /g, '\n').trim();
    return answer && { id: q.questionId ?? q.id, question, answer };
  });
  return lines.length === questions.length && entries.every(Boolean) ? entries : [];
}

export function resolveQuestionRows(rows, reply) {
  const answers = questionAnswers(rows, reply?.body);
  // Some older clients sent only the selected label. An arbitrary follow-up
  // can also close a prompt, so only link an exact single-question choice.
  const [only] = rows;
  if (!answers.length && rows.length === 1 && reply?.body && only.options?.some(o => o.label === reply.body)) {
    answers.push({ id: only.questionId, question: only.body, answer: reply.body });
  }
  for (const [i, row] of rows.entries()) {
    const value = answers[i]?.answer || (rows.length === 1 && reply?.body);
    if (value) Object.assign(row, { answered: true, answeredWith: value });
    else row.closed = true;
  }
  if (answers.length) Object.assign(reply, { replyToAskId: only.askId, replyAnswers: answers });
}

// Edits are normal follow-up messages. Keep the quoted question readable in
// the CLI and never consume a newer pending prompt with an older correction.
export function answerUpdate(text) {
  const match = /^> \*\*Question(?: ([1-8]))?\*\*\n((?:> [^\n]*\n)+)\nUpdated answer: ([\s\S]+)$/.exec(text);
  if (!match) return null;
  return { question: match[2].slice(0, -1).replace(/^> /gm, ''), answer: match[3], updated: true,
    ...(match[1] ? { number: Number(match[1]) } : {}) };
}

export function questionEvents(prompt) {
  return (prompt?.questions || []).map((q, index) => ({
    kind: 'ask', ts: prompt.ts, askId: prompt.id, askMode: prompt.mode,
    questionId: q.id, questionIndex: index,
    title: q.header ? `Needs your decision — ${q.header}` : 'Needs your decision',
    body: q.question, options: q.options, multiSelect: q.multiSelect,
    ...questionStatus(prompt, q.id),
  }));
}

export function questionStatus(prompt, id) {
  const answer = prompt.answers?.find?.(a => a.id === id)?.answer ||
    (prompt.questions.length === 1 ? prompt.answeredWith : undefined);
  return prompt.answered && !answer ? { closed: true, answered: false, answeredWith: undefined }
    : { answered: !!prompt.answered, answeredWith: answer };
}

export function questionProjection(session) {
  const prompt = storedQuestion(session);
  const pending = prompt?.mode === 'async' && !prompt.answered && session.status !== 'exited';
  return {
    pending_input: !!pending,
    ...(pending ? { category: 'decision', question: prompt.questions.map(q => q.question).join('\n'),
      summary: 'The agent has a question for you.', option_events: questionEvents(prompt) } : { option_events: [] }),
  };
}
