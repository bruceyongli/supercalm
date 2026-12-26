// Read the controller's synchronized session ledger off the HTTP/audio thread.
// Only conversation rows and published Story reports are eligible. No shell,
// tool logs, execution events, attachments or filesystem traversal.
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { scrubSupervisorText } from './agents/supervisor/scrub.js';

const db = new DatabaseSync(workerData, { readOnly: true });
db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=150; PRAGMA cache_size=-4096');
const sessions = db.prepare('SELECT id,title FROM sessions WHERE project_id=? AND execution_dormant=0 ORDER BY (id=?) DESC,last_activity DESC LIMIT 101');
const messages = db.prepare("SELECT ts,direction,substr(text,1,8000) body FROM messages WHERE session_id=? AND ts<=? AND direction IN ('in','out') AND (delivery_state IS NULL OR delivery_state='sent') AND coalesce(source,'') NOT IN ('auto','system','tool') ORDER BY ts DESC LIMIT 401");
const reports = db.prepare("SELECT ts,'out' direction,1 report,substr(body,1,8000) body FROM session_story_reports WHERE session_id=? AND ts<=? ORDER BY ts DESC LIMIT 151");
const stop = new Set('we us my in on of to at an or as if by so be been them they he she its can could did does do explain find from have has had how is it me more our please tell that their there these this about the and for what when where which who why with would was were you your are project session conversation history 我们 什么 这个 那个 请问 如何 为什么 一下 之前 项目 以前 的是 可以'.split(' '));
function terms(text) {
  const words = new Set();
  for (const raw of text.normalize('NFKC').toLowerCase().match(/[a-z0-9][a-z0-9_.-]*|\p{Script=Han}+/gu) || []) {
    const word = raw.replace(/[._-]+$/, '');
    if (word.length < 2 || stop.has(word)) continue;
    if (/^\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) {
        const pair = word.slice(i - 1, i + 1);
        if (!stop.has(pair)) words.add(pair);
      }
    } else {
      words.add(word);
      for (const part of word.split(/[._-]/)) if (part.length > 2 && !stop.has(part)) words.add(part);
    }
  }
  return [...words].slice(0, 32);
}
function clean(text) {
  return scrubSupervisorText(text)
    .replace(/(?:^|\n).*(?:password|secret|api[_ -]?key|authorization|access[_ -]?token|private key|密码|密钥)\s*[:=].*/gi, ' [redacted] ')
    .replace(/(?:\/Users\/|\/home\/|file:\/\/)\S+/g, '[path]')
    .replace(/\s+/g, ' ').trim();
}

// Stop fetching large message bodies as soon as this thread fills its quota.
function* newest(id, time) {
  const chat = messages.iterate(id, time), story = reports.iterate(id, time);
  try {
    let a = chat.next().value, b = story.next().value;
    while (a || b) {
      if (!b || (a && a.ts >= b.ts)) { yield a; a = chat.next().value; }
      else { yield b; b = story.next().value; }
    }
  } finally { chat.return(); story.return(); }
}

let cache;
function load({ projectId, sessionId, before }) {
  const key = JSON.stringify([projectId, sessionId, before]);
  if (cache?.key === key && Date.now() - cache.at < 20000) return cache;
  const threads = sessions.all(projectId, sessionId);
  if (threads[0]?.id !== sessionId) throw Error('Scope changed');
  const rows = [];
  let remaining = 5_000_000, limited = threads.length > 100;
  // Split the budget across threads. Reuse space left by shorter threads.
  let scanned = 0;
  for (const thread of threads.slice(0, 100)) {
    const time = before || Number.MAX_SAFE_INTEGER;
    const title = clean(thread.title).slice(0, 100) || thread.id;
    const seen = new Set();
    const quota = Math.floor(remaining / (Math.min(100, threads.length) - scanned));
    let used = 0, chatCount = 0, reportCount = 0;
    for (const row of newest(thread.id, time)) {
      if (row.report ? ++reportCount > 150 : ++chatCount > 400) { limited = true; continue; }
      if (used >= quota || remaining <= 0) { limited = true; break; }
      const text = clean(row.body);
      if (!text || seen.has(text)) continue;
      seen.add(text);
      used += text.length; remaining -= text.length;
      rows.push({ sessionId: thread.id, title, ts: row.ts, role: row.direction === 'in' ? 'Owner' : 'Agent', text,
        normalized: text.normalize('NFKC').toLowerCase() });
    }
    scanned++;
  }
  return cache = { key, at: Date.now(), rows, limited, threads: scanned };
}

function search(scope, question, last) {
  const { rows, threads, limited } = load(scope);
  const recentDecision = /(?:what did we decide last time|上次.{0,8}(?:决定|定了|确定))/i.test(question);
  const tokens = recentDecision ? [] : terms(question);
  if (question && !recentDecision && (!tokens.length || /^(?:and |what about |how about |why |那|还有|为什么)/i.test(question)))
    for (const t of terms(last).slice(0, 5)) if (!tokens.includes(t)) tokens.push(t);
  const matches = [], counts = new Map();
  if (question) for (const row of rows) {
    if (recentDecision) {
      const at = row.normalized.search(/\b(?:decided|decision|agreed|chosen|chose|approved|selected)\b|确定|选用|决定|敲定|定稿/);
      if (at >= 0) matches.push({ row, at, found: [] });
      continue;
    }
    const found = [];
    for (const token of tokens) {
      let at = row.normalized.indexOf(token);
      if (token.length <= 3 && /^[a-z0-9]/.test(token)) {
        while (at >= 0 && (/[a-z0-9]/.test(row.normalized[at-1] || '') || /[a-z0-9]/.test(row.normalized[at+token.length] || '')))
          at = row.normalized.indexOf(token, at + 1);
      }
      if (at < 0) continue;
      counts.set(token, (counts.get(token) || 0) + 1);
      found.push({ token, at });
    }
    if (found.length) matches.push({ row, found });
  }
  for (const hit of matches) {
    hit.score = 0;
    let best = 0;
    for (const { token, at } of hit.found) {
      const weight = Math.log(1 + rows.length / counts.get(token)) * Math.min(2, token.length / 3);
      hit.score += weight;
      if (weight > best) { best = weight; hit.at = at; }
    }
    if (hit.row.sessionId === scope.sessionId) hit.score *= 1.08;
  }
  const sources = [], perThread = new Map();
  matches.sort((a, b) => b.score - a.score || b.row.ts - a.row.ts);
  for (const { row, at, score } of matches) {
    if (score < matches[0].score * .3) break;
    const n = perThread.get(row.sessionId) || 0;
    if (n >= 2) continue;
    const excerpt = row.text.slice(Math.max(0, at - 58), at + 155);
    if (sources.some(s => s.excerpt === excerpt)) continue;
    sources.push({ sessionId: row.sessionId, title: row.title, ts: row.ts, role: row.role, excerpt });
    perThread.set(row.sessionId, n + 1);
    if (sources.length === 3) break;
  }
  return { sources, threads, limited };
}

parentPort.on('message', ({ id, scope, question, last }) => {
  try { parentPort.postMessage({ id, result: search(scope, question, last) }); }
  catch { parentPort.postMessage({ id, result: null }); }
});
