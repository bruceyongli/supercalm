// Observe only bounded newly-written native rollout bytes. No model call, terminal heuristics or
// full-history parsing is needed to make async questions visible while the coding agent keeps working.
import { open } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { codexRolloutFiles, pickRolloutByUuid } from './codex_rollouts.js';
import { continuationCodexSessions } from './storage_continuation.js';
import { answerUpdate, codexQuestionCall, storedQuestion, questionEvents, questionStatus, questionAnswers } from './codex_question.js';
import { codexUserContent } from './codex_goal_context.js';
import * as store from './store.js';
import { createAttentionReport, clearAttentionDismissal, attentionUnreadCount, markAttentionReportRead } from './attention_store.js';
import { sessionStatusPayload } from './session_projection.js';
import { bus } from './bus.js';

const readers = new Map();
let files = [], inventoryAt = 0, inventoryFlight = null;
const MAX_BYTES = 1024 * 1024;
const replyAfter = store.db.prepare(`SELECT text FROM messages WHERE session_id=? AND direction='in'
  AND ts>=? AND coalesce(source,'') NOT IN ('auto','system','tool','supervisor') AND coalesce(delivery_state,'sent') IN ('sent','queued')
  AND (coalesce(client_message_id,'') NOT LIKE 'question-%' OR client_message_id=?)
  ORDER BY id LIMIT 1`);

const firstReply = (sid, prompt) => replyAfter.get(sid, prompt.ts, `question-${prompt.id}`.slice(0, 128));

function resolution(prompt, text) {
  const answers = questionAnswers(prompt.questions, text);
  if (!answers.length && prompt.questions.length === 1 && text) answers.push({ id: prompt.questions[0].id, answer: text });
  return { answered: true, answers };
}

export function rememberCodexQuestion(sid, prompt) {
  const session = store.getSession(sid);
  if (!session || session.agent_since && (session.tool !== 'codex' || !(prompt.ts >= session.agent_since)) || prompt.mode !== 'async' || !prompt.id) return null;
  const previous = storedQuestion(session);
  if (previous?.id === prompt.id || Number(previous?.ts || 0) > prompt.ts) return previous;
  const reply = firstReply(sid, prompt);
  const answered = !!reply;
  let report = null;
  if (!answered) {
    report = createAttentionReport(sid, prompt.questions.map(q => q.question).join('\n'));
    if (report.created) clearAttentionDismissal(sid);
  }
  const current = { ...prompt, answered, reportId: report?.message?.id || null, ...(answered ? resolution(prompt, reply.text) : {}) };
  const updated = store.updateSession(sid, { structured_question: JSON.stringify(current),
    ...(!answered ? { last_activity: Math.max(Number(session.last_activity) || 0, Number(prompt.ts) || 0) } : {}) });
  store.addEvent(sid, 'codex-async-question', { call_id: prompt.id, questions: prompt.questions.length, answered });
  bus.emit('session-status', sessionStatusPayload(updated, { source: 'codex-async-question', extra: {
    unread: attentionUnreadCount(sid),
    ...(report?.created ? { dismissed: false, last_key: report.message } : {}),
  } }));
  bus.emit('changed');
  return current;
}

export function resolveCodexQuestion(sid, text) {
  const session = store.getSession(sid), prompt = storedQuestion(session);
  if (prompt?.mode !== 'async' || prompt.answered) return;
  text ??= firstReply(sid, prompt)?.text;
  if (!text || answerUpdate(text)) return;
  const updated = store.updateSession(sid, { structured_question: JSON.stringify({ ...prompt, ...resolution(prompt, text) }) });
  if (prompt.reportId) markAttentionReportRead(prompt.reportId);
  bus.emit('session-status', sessionStatusPayload(updated, { source: 'codex-question-answered', extra: { unread: attentionUnreadCount(sid) } }));
  bus.emit('changed');
}

export function overlayCodexQuestions(session, events) {
  const prompt = storedQuestion(session);
  if (!prompt) return events;
  const reply = !prompt.answered && firstReply(session.id, prompt);
  const authoritative = reply ? { ...prompt, ...resolution(prompt, reply.text) } : prompt;
  const existing = events.filter(e => e.kind === 'ask' && e.askId === prompt.id);
  const patched = events.map(e => {
    if (e.kind === 'you' && e.clientMessageId === `question-${prompt.id}`.slice(0, 128)) {
      const answers = questionAnswers(prompt.questions, e.body ?? e.text);
      if (answers.length) return { ...e, replyToAskId: prompt.id, replyAnswers: answers };
    }
    if (e.kind !== 'ask' || e.askId !== prompt.id || !authoritative.answered || e.answered || e.closed) return e;
    return { ...e, ...questionStatus(authoritative, e.questionId) };
  });
  // Keep a pending question visible even if subsequent work moved it outside the recent Story page.
  return !existing.length && !authoritative.answered ? [...patched, ...questionEvents(authoritative)].sort((a, b) => a.ts - b.ts) : patched;
}

// The Story adapter already parsed these exact native calls. Persist the latest pending call
// before exposing its controls, so a quick answer cannot race a second network-disk scan.
export function rememberStoryQuestions(session, events) {
  const pending = events.filter(e => e.kind === 'ask' && e.askMode === 'async' && e.askId && !e.answered && !e.closed && !e.historical);
  const latest = pending.reduce((a, e) => !a || e.ts >= a.ts ? e : a, null);
  if (!latest) return;
  const rows = pending.filter(e => e.askId === latest.askId).sort((a, b) => a.questionIndex - b.questionIndex);
  if (rows.some((e, index) => e.questionIndex !== index)) return; // never bind a partial group
  rememberCodexQuestion(session.id, { id: latest.askId, mode: 'async', ts: latest.ts,
    questions: rows.map(e => ({ id: e.questionId, header: String(e.title || '').replace(/^Needs your decision(?: — )?/, ''),
      question: e.body, options: e.options || [], multiSelect: !!e.multiSelect })) });
}

export async function refreshCodexQuestions(session, { file: suppliedFile = null } = {}) {
  if (session?.tool !== 'codex' || (!suppliedFile && !session.codex_uuid)) return;
  let reader = readers.get(session.id);
  if (!reader || reader.uuid !== session.codex_uuid || (suppliedFile && reader.file !== suppliedFile)) {
    reader = { uuid: session.codex_uuid, file: suppliedFile, offset: null, partial: '', decoder: new StringDecoder('utf8'), busy: false };
    readers.set(session.id, reader);
    if (readers.size > 200) readers.delete(readers.keys().next().value);
  }
  if (reader.busy) return;
  reader.busy = true;
  try {
    if (!reader.file) {
      const local = continuationCodexSessions(session.id);
      if (!local && Date.now() - inventoryAt > 30_000) {
        inventoryFlight ||= codexRolloutFiles().then(result => { files = result; inventoryAt = Date.now(); }).finally(() => { inventoryFlight = null; });
        await inventoryFlight;
      }
      reader.file = pickRolloutByUuid(local ? await codexRolloutFiles(local) : files, session.codex_uuid);
      if (!reader.file) return;
    }
    const handle = await open(reader.file, 'r');
    try {
      const { size } = await handle.stat();
      if (size === reader.offset) return;
      const previousOffset = reader.offset;
      const start = Math.max(previousOffset != null && previousOffset <= size ? previousOffset : 0, size - MAX_BYTES);
      const skipped = previousOffset == null || start !== previousOffset;
      const buffer = Buffer.alloc(size - start);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      if (skipped) reader.decoder = new StringDecoder('utf8');
      let chunk = reader.decoder.write(buffer.subarray(0, bytesRead));
      if (skipped && start > 0) chunk = chunk.slice(chunk.indexOf('\n') + 1);
      const lines = ((skipped ? '' : reader.partial) + chunk).split('\n');
      reader.partial = lines.pop().slice(-MAX_BYTES); reader.offset = start + bytesRead;
      for (const line of lines) {
        let item; try { item = JSON.parse(line); } catch { continue; }
        if (item.type !== 'response_item') continue;
        const prompt = codexQuestionCall(item.payload);
        if (prompt?.mode === 'async') rememberCodexQuestion(session.id, { ...prompt, ts: Date.parse(item.timestamp) || Date.now() });
        else if (item.payload?.type === 'message' && item.payload.role === 'user') {
          const pending = storedQuestion(store.getSession(session.id));
          if (pending && Date.parse(item.timestamp) > pending.ts) {
            const { text } = codexUserContent(item.payload);
            if (text.trim() && !/^\s*\[Supervisor\]/i.test(text)) resolveCodexQuestion(session.id, text);
          }
        }
      }
    } finally { await handle.close(); }
  } catch (e) {
    if (e.code === 'ENOENT') reader.file = null;
  } finally { reader.busy = false; }
}
