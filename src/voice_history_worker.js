// Read the controller's synchronized session ledger off the HTTP/audio thread.
// Only conversation rows and published Story reports are eligible. No shell,
// tool logs, execution events, attachments or filesystem traversal.
import { voiceTerms as terms } from './voice_focus.js';
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { scrubSupervisorText } from './agents/supervisor/scrub.js';

const db = new DatabaseSync(workerData, { readOnly: true });
db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=150; PRAGMA cache_size=-4096');
const sessions = db.prepare('SELECT id,title FROM sessions WHERE project_id=? AND execution_dormant=0 ORDER BY (id=?) DESC,last_activity DESC LIMIT 101');
const messages = db.prepare("SELECT ts,direction,substr(text,1,8000) body FROM messages WHERE session_id=? AND ts<=? AND direction IN ('in','out') AND (delivery_state IS NULL OR delivery_state='sent') AND coalesce(source,'') NOT IN ('auto','system','tool') ORDER BY ts DESC LIMIT 401");
const reports = db.prepare("SELECT ts,'out' direction,1 report,substr(body,1,14000) body FROM session_story_reports WHERE session_id=? AND ts<=? ORDER BY ts DESC LIMIT 151");
function clean(text) {
  return scrubSupervisorText(text)
    .replace(/\nAttached files available locally to this coding CLI:[\s\S]*$/, '')
    .replace(/\[([^\]\n]+)\]\(https?:\/\/[^)\n]+\)/g, '$1')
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
      rows.push({ sessionId: thread.id, title, ts: row.ts, role: row.direction === 'in' ? 'Owner' : 'Agent', report: !!row.report, text,
        normalized: text.normalize('NFKC').toLowerCase() });
    }
    scanned++;
  }
  return cache = { key, at: Date.now(), rows, limited, threads: scanned };
}

function search(scope, question, last) {
  const { rows, threads, limited } = load(scope);
  const recentDecision = /(?:what did we decide last time|上次.{0,8}(?:决定|定了|确定))/i.test(question);
  const asksChoice = /选了|选用|决定|确定|采用|定了|最后|最终|\b(?:decid\w*|chose|choose|chosen|agreed|selected|settle on)\b/i.test(question);
  const decision = /\b(?:decided|decision|agreed|chosen|chose|approved|selected|shipped|deployed|default)\b|确定|选用|决定|敲定|定稿|采用|已.{0,4}上线|实际使用|默认|最终|收藏/;
  const tokens = recentDecision ? [] : terms(question);
  const explicit = new Set(tokens);
  if (question && !recentDecision && (!tokens.length || /^(?:and |what about |how about |why |那|还有|为什么)/i.test(question))) {
    for (const t of terms(last).slice(0, 16)) if (!tokens.includes(t)) tokens.push(t);
  }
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
    if (found.length && (!explicit.size || found.some(hit => explicit.has(hit.token)))) matches.push({ row, found });
  }
  for (const hit of matches) {
    if (recentDecision) { hit.score = 1; continue; }
    // Rank a passage, not an entire long report. A hit near the bottom of a
    // table cannot make an unrelated opening paragraph the best evidence.
    const weights = hit.found.map(({token}) => [token,
      Math.log(1 + rows.length / counts.get(token)) * Math.min(2, token.length / 3)
      * (!explicit.size || explicit.has(token) ? 1 : .25)]);
    hit.score = 0;
    const text = hit.row.normalized;
    for (let start = 0; start < text.length; start += 150) {
      const passage = text.slice(start, start + 270);
      let score = 0, at = Infinity;
      for (const [term, weight] of weights) {
        const index = passage.indexOf(term);
        if (index < 0) continue;
        at = Math.min(at, index);
        score += weight;
      }
      if (asksChoice && decision.test(passage)) score *= 1.6;
      if (score > hit.score) { hit.at = start + at; hit.score = score; }
      if (start + 270 >= text.length) break;
    }
    if (asksChoice && hit.row.report) hit.score *= 1.3;
    if (hit.row.sessionId === scope.sessionId) hit.score *= 1.08;
  }
  const sources = [], perThread = new Map();
  matches.sort((a, b) => b.score - a.score || b.row.ts - a.row.ts);
  for (const { row, at, score } of matches) {
    if (score < matches[0].score * .3) break;
    const n = perThread.get(row.sessionId) || 0;
    if (n >= 2) continue;
    const excerpt = row.text.slice(Math.max(0, at - 60), at + 260);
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
