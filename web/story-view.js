// Story view (design handoff phase 1) — plain-language rendering of the session log, toggled
// against the raw terminal. DOM contract + exact tokens from the handoff's spec.tokens.json;
// verify_story_view.mjs asserts them. Events come from GET api/session/:id/story (src/story.js).
import { api, renderMarkdown, renderLinkedText } from './common.js';
import { localFilePath, isFileReference } from './file-reference.js';
import { unlockAudio } from './tts-player.js';
import { requestStory, interruptedStoryRequest } from './story-request.js';
import { providerIssue, providerIssueInfo, PROVIDER_CONTINUE_TEXT } from './provider-issue.js';

const GLYPH = { you: '❯', sys: '○', work: '⌕', plan: '☑', note: '·', sub: '⑂', edit: '✎', fail: '✗', check: '✓', ship: '⬆', web: '⌾', report: '≡', ask: '?', stop: '⏹' };
const COLOR = { you: '#58a6ff', sys: '#3a4453', work: '#8a95a5', plan: '#79b8ff', note: '#5c6675', sub: '#9aa7b8', edit: '#d9924e', fail: '#f2554d', check: '#4ecb6c', ship: '#2fd6be', report: '#b9c4d4', ask: '#e2b23e', stop: '#e2b23e' };

let sid = null;
let panelEl = null;
let events = [];
let lastSig = '';
let showFull = false; // instant load shows recent rounds; user can expand to the full story
let rounds = 1; // how many operator rounds are loaded (‹ previous round increments; full ignores it)
let storySource = null; // 'fallback' | 'transcript' — a switch REPLACES the feed (merging both duplicated the task card)
let storyIdentity = null; // source + transcript file — a different same-source rollout also REPLACES
const responseStoryIdentity = meta => `${meta?.source || 'transcript'}|${meta?.file || meta?.binding || ''}`;
let trimmed = false;
let historyCursor = null;
let historyLoading = false;
let refreshFlight = null;
let storyGeneration = 0;
let storyAbort = new AbortController();
let mountSignal = null;
let liveUpdates = null;
let catchup = null;
let catchupFlight = null;
let historyError = '';
let working = false; // live session status — drives the calming "working" animation at the foot
let liveStatus = null; // the CLI's OWN status line while working: {verb, detail, bg} (e.g. Roosting… · 1m 57s · ↓ 6.8k tokens)
let pendingQuestion = null; // terminal-only prompt projected by the API (not part of transcript/cache)
let liveProviderIssue = null; // fresh live projection, never cached or merged into historical events
let continueAttempt = null;
let openSteps = new Set(); // indices with the steps expander open
let learnedEvidence = new Set(); // event timestamps whose exception produced a saved project rule
let learnedListenerWired = false;
const storyVideoState = new Map(); // path -> playback state preserved across live Story re-renders
// Client-side memory of asks the operator has already answered here, keyed stably per question. The story
// re-renders wholesale on every SSE 'changed' tick; without this, an answered question bounces back to its
// selection UI on the next refresh because the server story still reports it pending until the transcript
// catches up (operator report: "I chose the option card and it bounced back"). askKey survives re-renders.
const answeredAsks = new Map(); // askKey -> chosen label
const asyncChoices = new Map(); // native call id -> per-question selections
const asyncSending = new Set();
const asyncErrors = new Map();
function askKey(ev) { return ev.askId && ev.questionId != null ? `${ev.askId}|${ev.questionId}` : `${ev.ts || 0}|${String(ev.body || ev.title || '').slice(0, 48)}`; }

// "Listen to this report" — playback state lives in MODULE vars (the openSteps/answeredAsks rule:
// render() wipes the DOM wholesale every SSE tick, so buttons re-derive their label from this map;
// the Audio element itself lives in tts-player.js, never in the DOM, so re-renders can't cut audio).
let explainingSession = null; // the shared Voice Assistant owns playback and conversation state
let storyVoiceClient = null;

// Composer echoes — a send appears in the story INSTANTLY (optimistic 'you' bubble) with a read
// lifecycle: Sending / Checking until a submission receipt, Sent / Queued immediately on receipt,
// and Read only once the CLI transcript contains it. A slow Story download cannot undo delivery
// acknowledgement, and a stored row alone never claims the agent consumed the message.
// Module state (openSteps rule: survives the wholesale innerHTML re-render every SSE tick).
let sendEchoes = []; // {ts, text, state:'pending'|'read'} — bounded; read ones expire
const readMarks = new Map(); // evKey(server 'you' event) -> true → renders the ✓ read chip
const normText = (s) => String(s || '').replace(/\s+/g, ' ').trim();
// The full normalized request must match, not just its first 60 characters (distinct requests can
// share an opening). Already-visible messages cannot acknowledge a NEW send. A stored fallback
// receipt can merge the optimistic bubble, but only a native transcript marks it read.
function reconcileEchoes() {
  if (!sendEchoes.length) return false;
  let changed = false;
  for (const e of sendEchoes) {
    if (e.state !== 'pending') continue;
    const n = normText(e.text);
    const sentAt = e.acceptedAt || e.ts;
    const previousMatch = e.matchedKey;
    e.matchedKey = null;
    const hit = events.filter(ev => ev.kind === 'you' && !ev.indent && (ev.ts || 0) >= sentAt - 20000
      && (e.retryReceiptAt || !e.priorKeys.has(evKey(ev)) && !readMarks.has(evKey(ev)))
      && (ev.clientMessageId && e.clientMessageId ? ev.clientMessageId === e.clientMessageId
        : n && n === normText(ev.body || ev.text)))
      .sort((a, b) => Math.abs(a.ts - sentAt) - Math.abs(b.ts - sentAt))[0];
    if (hit) {
      if (storySource === 'transcript' && (!hit.delivery || hit.delivery === 'read')) { e.state = 'read'; readMarks.set(evKey(hit), true); changed = true; }
      else e.matchedKey = evKey(hit);
    }
    if (e.matchedKey !== previousMatch) changed = true;
  }
  const before = sendEchoes.length;
  sendEchoes = sendEchoes.filter((e) => e.state === 'pending' || Date.now() - e.ts < 600000).slice(-20);
  if (readMarks.size > 100) { const k = readMarks.keys().next().value; readMarks.delete(k); } // bound page-life growth
  return changed || sendEchoes.length !== before;
}
// Called by session.js AT the send click (before the POST resolves) — the instant-echo entry
// point. Returns the echo handle so a failed send (409 stopped / error) can cancel the ghost.
export function noteComposerSend(text, { sessionId = sid, clientMessageId = null } = {}) {
  if (!sid || sessionId !== sid || !panelEl?.isConnected || !normText(text)) return null;
  const prior = clientMessageId && sendEchoes.find(e => e.clientMessageId === clientMessageId);
  if (prior) { prior.delivery = null; render(); storyToLatest(); return prior; }
  const echo = { ts: Date.now(), text: String(text), state: 'pending', sessionId, generation: storyGeneration,
    clientMessageId, priorKeys: new Set(events.filter(ev => ev.kind === 'you').map(evKey)) };
  sendEchoes.push(echo);
  if (sendEchoes.length > 20) sendEchoes = sendEchoes.slice(-20);
  render();
  // YOUR OWN send always jumps to the tail. The no-auto-scroll rule protects READING; sending is an
  // explicit act at the conversation's newest point — when the echo landed below the fold (mid-history
  // scroll), the send looked like silent message loss (judge-blocking twice; a phone user would agree).
  storyToLatest();
  return echo;
}
export function cancelComposerSend(echo) {
  if (!echo || echo.sessionId !== sid || echo.generation !== storyGeneration) return;
  sendEchoes = sendEchoes.filter((e) => e !== echo);
  render();
}
// Show submission independently of transcript progress. A network-loss retry can refer to an event
// already visible before this click; only its idempotency receipt authorizes matching that prior event.
export function confirmComposerSend(echo, receipt) {
  if (!echo || echo.sessionId !== sid || echo.generation !== storyGeneration
      || !(receipt?.ok || receipt?.accepted || receipt?.duplicate)) return;
  echo.delivery = receipt.queued ? 'queued' : 'sent';
  if (Number.isFinite(receipt.message?.ts) && receipt.message.ts > 0) {
    echo.acceptedAt = receipt.message.ts; // server clock, even if the phone's clock is skewed
    if (receipt.duplicate) echo.retryReceiptAt = receipt.message.ts;
  }
  reconcileEchoes(); render();
  // An old in-flight Story download must not hide a reply to this newly accepted instruction.
  // Retain displayed history, cancel only obsolete reads, and fetch the recent window now.
  void refreshStory({ priority: true });
}
export function confirmComposerReceipt(clientMessageId, receipt) {
  const echo = sendEchoes.find(e => e.clientMessageId === clientMessageId);
  if (echo) confirmComposerSend(echo, receipt);
  else void refreshStory({ priority: true });
}
export function uncertainComposerSend(echo) {
  if (!echo || echo.sessionId !== sid || echo.generation !== storyGeneration) return;
  echo.delivery = 'checking'; render();
}

// General atom key for the append-MERGE. Requirement: "those messages are already loaded, why clear them
// out?" — a new send must APPEND, never re-window the story down to the newest message. ts is near-unique
// per atom; the body slice disambiguates the rare ts=0 atoms. On refresh, incoming atoms OVERWRITE matching
// keys (so answered/meta updates land) and add new ones; already-loaded atoms with no incoming match are KEPT.
function evKey(e) {
  if (e.inputMessageId) return `input|${e.inputMessageId}`;
  if (e.kind==='report' && e.reportKey) return 'codex-report|'+e.reportKey;
  if (e.messageId) return `claude|${e.messageId}`;
  if (e.toolId) return `${e.kind}|${e.toolId}`;
  return e.kind === 'ask' && e.askId && e.questionId != null ? `ask|${e.askId}|${e.questionId}` : `${e.ts || 0}|${['note', 'report'].includes(e.kind) ? 'assistant' : e.kind}|${String(e.body || e.text || e.title || '').slice(0, 48)}`;
}

function mergeStoryEvents(older, newer) {
  // A native turn can arrive just before its durable send receipt. Re-key that SAME UUID,
  // not the message text (two deliberate identical sends must remain two separate bubbles).
  const nativeIds = new Set(newer.filter(e => e.kind === 'you' && e.messageId).map(e => e.messageId));
  // Legacy Codex user_message records have no UUID. A later mirror/receipt may re-key only the exact
  // timestamp + complete content/uploads, not an older identical send or a shared text prefix.
  const legacyKey = e => JSON.stringify([e.ts, e.body || e.text || '', e.images || [], e.attachments || []]);
  const legacyIdentities = new Set(newer.filter(e => e.kind === 'you' && (e.messageId || e.inputMessageId)).map(legacyKey));
  const promoted = new Set(newer.filter(e=>e.kind==='report' && (e.turnId||e.reportKey)).map(legacyKey));
  const byKey = new Map(older.filter(e=>!(['note','report'].includes(e.kind) && promoted.has(legacyKey(e)))).filter(e => e.kind !== 'you' ||
    (e.messageId ? !nativeIds.has(e.messageId) : e.inputMessageId || !legacyIdentities.has(legacyKey(e)))).map(e => [evKey(e), e]));
  for (const e of newer) byKey.set(evKey(e), e);
  return [...byKey.values()].sort((a, b) => (a.ts || 0) - (b.ts || 0));
}

// Remember the user's reading intent, not just a pixel offset: following Latest survives new content,
// hidden panels and session navigation; scrolling up opts out until the user returns to the bottom.
let feedTop = 0;        // remembered .story-feed scrollTop for the current session
let followLatest = true;
let feedAnchor = null;  // stable event + visible paragraph, not an offset into a changing transcript
let feedGeometry = null;
let feedPersistT = 0;   // throttle timer for the per-session persist
let feedResizeObserver = null;
const SCROLL_KEY = (id) => `aios_story_scroll_${id}`;
function persistScroll() {
  if (!sid) return;
  try { sessionStorage.setItem(SCROLL_KEY(sid), JSON.stringify({ top: Math.round(feedTop), latest: followLatest, anchor: feedAnchor })); } catch {}
}
function restoreScrollPreference() {
  feedTop = 0; followLatest = true; feedAnchor = null; feedGeometry = null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(SCROLL_KEY(sid)));
    if (saved && typeof saved === 'object') {
      feedTop = Math.max(0, Number(saved.top) || 0); followLatest = saved.latest !== false;
      if (!followLatest && Array.isArray(saved.anchor)) feedAnchor = saved.anchor.slice(0, 2).filter(a =>
        typeof a?.key === 'string' && Number.isFinite(a.offset));
    } else if (typeof saved === 'number') {
      feedTop = Math.max(0, saved); followLatest = false; // legacy reading position
    }
  } catch {}
}
function visibleFeed(feed) { return feed?.isConnected && !panelEl?.hidden && feed.clientHeight > 0; }
const READING_BLOCKS = '.story-body p, .story-body li, .story-body pre, .story-body h1, .story-body h2, .story-body h3, .story-body h4, .story-body tr, .story-body figure, .story-shot-wrap';
const blockText = element => normText(element.textContent).slice(0, 160);
function captureFeedAnchor(feed) {
  const top = feed.getBoundingClientRect().top + feed.clientTop;
  const anchors = [];
  for (const row of feed.children) {
    if (!row.dataset.storyKey) continue;
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= top || !rect.height) continue;
    const blocks = [...row.querySelectorAll(READING_BLOCKS)];
    const index = blocks.findIndex(el => { const r = el.getBoundingClientRect(); return r.height && r.bottom > top; });
    const block = blocks[index];
    anchors.push({ key: row.dataset.storyKey, offset: rect.top - top,
      ...(block ? { block: { index, text: blockText(block), offset: block.getBoundingClientRect().top - top } } : {}) });
    // A second row is a fallback if a transient question/tool row disappears. Never retain DOM nodes.
    if (anchors.length === 2) break;
  }
  return anchors.length ? anchors : null;
}
function anchoredFeedTop(feed) {
  const top = feed.getBoundingClientRect().top + feed.clientTop;
  for (const anchor of feedAnchor || []) {
    const row = [...feed.children].find(el => el.dataset.storyKey === anchor.key);
    if (!row) continue;
    if (anchor.block && Number.isFinite(anchor.block.offset)) {
      const blocks = [...row.querySelectorAll(READING_BLOCKS)];
      let block = blocks[anchor.block.index];
      if (!block || blockText(block) !== anchor.block.text) block = blocks.find(el => blockText(el) === anchor.block.text);
      if (block) return feed.scrollTop + block.getBoundingClientRect().top - top - anchor.block.offset;
    }
    return feed.scrollTop + row.getBoundingClientRect().top - top - anchor.offset;
  }
  return feedTop; // missing cached/source row is not permission to follow a different report
}
function sameFeedGeometry(feed) {
  return feedGeometry?.height === feed.scrollHeight && feedGeometry?.viewport === feed.clientHeight;
}
function rememberFeedScroll(feed) {
  const previous = feedTop;
  feedTop = feed.scrollTop;
  // Only moving DOWN to the bottom opts back in. A small upward gesture or layout clamping must
  // not silently re-enable following and pull the reader into the next background progress message.
  followLatest = feedTop > previous && nearBottom(feed);
  feedAnchor = followLatest ? null : captureFeedAnchor(feed);
  feedGeometry = { height: feed.scrollHeight, viewport: feed.clientHeight };
  clearTimeout(feedPersistT); feedPersistT = setTimeout(persistScroll, 300);
  updateLatestBtn(feed);
  return previous;
}
function restoreFeedScroll() {
  const feed = panelEl?.querySelector('.story-feed');
  // display:none has zero geometry. Never replace a real reading position with that temporary zero.
  if (!visibleFeed(feed)) return;
  // A real scroll may precede its queued event/ResizeObserver callback. Respect it before restoring;
  // changed geometry, in contrast, can clamp scrollTop without any operator gesture.
  if (feed.scrollTop !== feedTop && sameFeedGeometry(feed)) rememberFeedScroll(feed);
  feed.scrollTop = followLatest ? feed.scrollHeight : anchoredFeedTop(feed);
  feedTop = feed.scrollTop;
  feedGeometry = { height: feed.scrollHeight, viewport: feed.clientHeight };
  if (!followLatest && !feedAnchor) feedAnchor = captureFeedAnchor(feed);
  updateLatestBtn(feed);
}
function nearBottom(feed) { return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 8; }
function updateLatestBtn(feed) {
  const btn = panelEl && panelEl.querySelector('[data-story-latest]');
  if (btn && feed) btn.hidden = nearBottom(feed); // show it only when the user is NOT already at the newest
}
function storyToLatest() {
  const feed = panelEl?.querySelector('.story-feed');
  if (visibleFeed(feed)) feedTop = feed.scrollTop; // explicit Latest wins over a queued scroll event
  followLatest = true; feedAnchor = null;
  restoreFeedScroll();
  persistScroll();
}

// Cross-navigation story cache (sessionStorage): a hovered-then-clicked or previously-visited session's
// 1-round story is kept so the NEXT open paints instantly, then refreshes live in the background. Shared
// key with shell.js's hover prefetch. Bounded + default-view only (never the heavy ?full=1 story).
// v2: bumped to flush any story caches polluted by the pre-fix switch race (a session's cache could hold
// another session's atoms; the merge-never-removes design would keep repainting them on reopen).
// v3: rich-report change — old caches hold de-markdowned bodies whose evKeys differ from the new
// markdown-preserving ones; merging both would duplicate every report bubble.
// v4: task-notification turns no longer parse as operator bubbles — cached stories still hold them.
// v5: flush caches that may contain a same-project sibling rollout from the pre-identity picker.
// v6: plan events now carry status-aware list items instead of the old pill-only shape.
// v7: flush missing native assistant messages and commentary falsely promoted to reports.
// v8: native async questions replace the CLI's plain-text question/report mirror.
// v9: Claude native identities/stop reasons, specific tool descriptions and inspectable errors.
// v10: Claude mid-turn human messages and live background shell status.
// v11: exact upload paths retained on native and fallback Story events.
// v12: explicit owner checks; discard pre-isolation caches and raw Claude paste-wrapper bubbles.
// v13: durable accepted-input identities replace page-local queue echoes.
// v14: Codex input identities/floor and native compaction provenance; discard leaked handoffs.
// v15: discard automatic Codex goal instructions cached as operator messages.
export const STORY_CACHE_KEY = (id) => `aios_story15_${id}`;
const STORY_CACHE_MAX = 220_000; // ~200 KB serialized cap per entry
function readStoryCache(id) {
  try { const cached = JSON.parse(sessionStorage.getItem(STORY_CACHE_KEY(id))); return cached?.sessionId === id ? cached : null; }
  catch { return null; }
}
function writeStoryCache(id, payload) { try { const s = JSON.stringify({ ...payload, sessionId: id }); if (s.length <= STORY_CACHE_MAX) sessionStorage.setItem(STORY_CACHE_KEY(id), s); } catch {} }

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STORY_VIDEO_EXT_RX = /\.(?:mp4|m4v|mov|webm|ogv)$/i;

function storyVideoPreviews(paths) {
  return [...paths].map((path) => {
    const src = `api/session/${encodeURIComponent(sid)}/file?path=${encodeURIComponent(path)}&raw=1`;
    const name = path.split('/').filter(Boolean).pop() || path;
    return `
      <figure class="story-video-preview">
        <div class="story-video-frame">
          <video data-story-video="${esc(path)}" controls playsinline preload="metadata" src="${esc(src)}" aria-label="Preview ${esc(name)}">Your browser cannot preview this video.</video>
        </div>
        <figcaption>
          <button type="button" data-story-file="${esc(path)}" title="Open video viewer">${esc(name)}</button>
          <span>Video preview</span>
        </figcaption>
      </figure>`;
  }).join('');
}

function captureStoryVideoState() {
  for (const video of panelEl?.querySelectorAll('[data-story-video]') || []) {
    storyVideoState.set(video.dataset.storyVideo, {
      currentTime: Number(video.currentTime) || 0,
      paused: video.paused,
      muted: video.muted,
      volume: video.volume,
      playbackRate: video.playbackRate,
    });
  }
}

function restoreStoryVideoState() {
  for (const video of panelEl?.querySelectorAll('[data-story-video]') || []) {
    const state = storyVideoState.get(video.dataset.storyVideo);
    if (!state) continue;
    video.muted = state.muted;
    video.volume = state.volume;
    video.playbackRate = state.playbackRate;
    const restore = () => {
      try { if (state.currentTime > 0) video.currentTime = state.currentTime; } catch {}
      if (!state.paused) video.play().catch(() => {});
    };
    if (video.readyState >= 1) restore();
    else video.addEventListener('loadedmetadata', restore, { once: true });
  }
}

function fmtClock(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function resolvesFailure(event) {
  if (event?.kind === 'check') return true;
  if (event?.kind !== 'report') return false;
  return /\b(?:done|fixed|passed|complete(?:d)?|shipped|resolved|successful)\b/i
    .test(String(event.body || event.text || event.title || ''));
}

// Header rollup: active duration · files touched · worst check · unanswered asks (per README).
function rollup(evs) {
  // r4: "active" = sum of ≤10-min gaps between events (wall-clock age is not activity);
  // snags/checks count only since the operator's last message (this round, not all history).
  let active = 0, prev = 0;
  for (const e of evs) {
    if (!e.ts) continue;
    if (prev && e.ts > prev && e.ts - prev <= 600000) active += e.ts - prev;
    prev = e.ts;
  }
  const mins = Math.round(active / 60000);
  const lastYou = evs.map((e) => e.kind).lastIndexOf('you');
  const recent = evs.slice(lastYou + 1);
  const files = new Set();
  for (const e of recent) if (e.kind === 'edit') for (const c of e.chips || []) files.add(String(c).split(' ')[0]);
  const fails = recent.filter((e, i) => e.kind === 'fail'
    && !recent.slice(i + 1).some(resolvesFailure)).length;
  const checks = recent.filter((e) => e.kind === 'check').length;
  const asks = evs.filter((e) => e.kind === 'ask' && !e.answered);
  const parts = [];
  if (mins) parts.push(mins >= 90 ? `${Math.round(mins / 6) / 10} hr active` : `${mins} min active`);
  if (files.size) parts.push(`${files.size} file${files.size > 1 ? 's' : ''} touched this round`);
  if (fails) parts.push(`${fails} snag${fails > 1 ? 's' : ''} this round`);
  else if (checks) parts.push('checks green');
  if (asks.length) parts.push(`${asks.length} question${asks.length > 1 ? 's' : ''} for you`);
  // Fallback for very young sessions: "session starting" only while actually working — a session
  // that already reported and sits Waiting must not claim it's starting (E2E finding #4).
  return parts.join(' · ')
    || (mins ? `${mins} min active · working`
      : working ? 'session starting'
        : evs.some((e) => e.kind === 'report') ? 'report in — waiting for you' : 'waiting for you');
}

function stepsBodyHtml(steps) {
  return `<div class="story-steps" data-story-steps>${steps.map((st) => `
      <div class="story-step">${esc(st.human || '')}</div>
      ${st.cmd ? `<div class="story-cmd">$ ${esc(String(st.cmd).slice(0, 200))}</div>` : ''}
      ${st.output ? `<pre class="story-tool-output">${esc(st.output)}</pre>` : ''}`).join('')}</div>`;
}
function stepsHtml(ev, i) {
  const steps = ev.steps || [];
  if (!steps.length) return '';
  const open = openSteps.has(i);
  return `
    <div class="story-steps-toggle${open ? ' open' : ''}" data-story-steps-toggle data-i="${i}">${open ? '▾' : '▸'} ${ev.kind === 'fail' ? 'show error details' : steps.length > 1 ? steps.length + ' steps' : 'show the command'}</div>
    ${open ? stepsBodyHtml(steps) : ''}`;
}

function planHtml(ev) {
  const items = ev.planItems || [];
  if (!items.length) return '';
  return `<ol class="story-plan-list" aria-label="Plan steps">${items.map((item, i) => {
    const status = item.status === 'completed' ? 'completed' : item.status === 'in_progress' ? 'in-progress' : 'pending';
    const marker = status === 'completed' ? '✓' : status === 'in-progress' ? '●' : String(i + 1);
    const label = status === 'in-progress' ? 'In progress' : '';
    return `<li class="story-plan-item ${status}">
      <span class="story-plan-marker" aria-hidden="true">${marker}</span>
      <span class="story-plan-text">${esc(item.text || item.step || item.title || '')}</span>
      ${label ? `<span class="story-plan-status">${label}</span>` : ''}
    </li>`;
  }).join('')}</ol>`;
}

// S8: the agent-recommended / affirmative option is primary; else the first.
export function primaryIndex(opts) {
  let i = opts.findIndex((o) => /recommend/i.test(`${o.label || ''} ${o.spoken || ''}`));
  if (i < 0) i = opts.findIndex((o) => /^y(es)?$/i.test(String(o.key || '')) || /^yes\b/i.test(String(o.label || '')));
  return i < 0 ? 0 : i;
}

function askHtml(ev) {
  if (ev.historical) return '<div class="story-answered">From saved history · no live reply requested</div>';
  const opts = ev.options || [];
  if (ev.cancelled) return '<div class="story-answered">Question cancelled — no answer submitted</div>';
  const local = answeredAsks.get(askKey(ev));
  if (ev.answered || local != null) {
    const w = ev.answeredWith || local || '';
    return `<div class="story-answered">✓ answered${w ? ` "${esc(w)}"` : ''} — session resumed</div>`;
  }
  if (!opts.length) return `<form class="story-ask-reply" data-story-ask-reply data-askkey="${esc(askKey(ev))}">
    <input type="text" data-story-ask-input autocomplete="off" enterkeyhint="send" aria-label="Reply to this question" placeholder="Type your answer…" />
    <button type="submit">Reply</button>
    <span class="story-ask-error" data-story-ask-error></span>
  </form>`;
  const pi = primaryIndex(opts);
  const ak = esc(askKey(ev));
  if (ev.askMode === 'async') {
    const group = events.filter(e => e.kind === 'ask' && e.askId === ev.askId);
    const selected = asyncChoices.get(ev.askId)?.get(ev.questionIndex) || new Set();
    const complete = group.every(q => asyncChoices.get(ev.askId)?.get(q.questionIndex)?.size);
    const busy = asyncSending.has(ev.askId);
    return `<div class="story-ask-opts">${opts.map((o, j) => `
      <button class="story-ask-opt${selected.has(j) ? ' primary' : ''}" data-story-async-opt data-call="${esc(ev.askId)}" data-question="${ev.questionIndex}" data-option="${j}" aria-pressed="${selected.has(j)}" ${busy ? 'disabled' : ''}>${esc(o.label)}</button>`).join('')}
      ${group.at(-1)?.questionIndex === ev.questionIndex && group.some(q => q.multiSelect) ? `<button data-story-async-send data-call="${esc(ev.askId)}" ${!complete || busy ? 'disabled' : ''}>${busy ? 'Sending…' : 'Send selected options'}</button>` : ''}
      ${asyncErrors.has(ev.askId) ? `<span role="alert">${esc(asyncErrors.get(ev.askId))}</span>` : ''}</div>`;
  }
  return `<div class="story-ask-opts">${opts.map((o, j) => `
    <button class="story-ask-opt${j === pi ? ' primary' : ''}" data-story-ask-opt data-askkey="${ak}" data-label="${esc(o.label || o.spoken || o.key || '')}" data-key="${esc(o.key ?? o.label ?? '')}">${esc(o.key ? o.key + ' — ' : '')}${esc(o.label || o.spoken || '')}</button>`).join('')}</div>`;
}

// One report entry point into the same interactive Voice Assistant used by Needs You and PWA.
function listenRowHtml(ev) {
  if (ev.kind !== 'report' || !String(ev.body || ev.text || '').trim()) return '';
  return `<div class="story-listen-row"><button type="button" class="story-listen" data-story-listen data-evkey="${esc(evKey(ev))}" title="Explain this report and ask follow-up questions">▶ Explain</button></div>`;
}

// A compact outcome entry point, not a second transcript. It appears only on events that can prove,
// contradict, or summarize work; opening it focuses the right-side Evidence drawer on this timestamp.
function evidenceResultHtml(ev) {
  // Reports and shipped results already explain themselves. Adding an inspector button there merely
  // renders the same prose twice; reserve the entry point for an exception or an actual verification.
  if (!['fail', 'check'].includes(ev.kind) || ev.providerIssue) return '';
  const labels = {
    fail: ['Exception', 'Inspect what failed'],
    check: ['Check', 'Inspect verification'],
  };
  const [label, action] = labels[ev.kind];
  const learned = learnedEvidence.has(Number(ev.ts) || 0);
  return `<div class="story-result-card ${ev.kind}${learned ? ' learned' : ''}" tabindex="0"
      data-story-result data-evidence-ts="${Number(ev.ts) || 0}" data-evidence-kind="${esc(ev.kind)}">
    <span class="story-result-label">${learned ? '✓ learned' : label}</span>
    <button type="button" data-story-evidence>${action}</button>
    <span class="story-result-key">E</span>
  </div>`;
}
function stopListen() {
  if (!explainingSession) return;
  explainingSession = null;
  storyVoiceClient?.stopVoiceMode();
}
async function onListenTap(key) {
  const ev = events.find(event => evKey(event) === key);
  if (!ev || !sid) return;
  unlockAudio(); // unlock the shared playback AND microphone-analysis clock inside this tap
  const selectedSession = sid;
  explainingSession = selectedSession;
  const { startVoiceMode, stopVoiceMode } = storyVoiceClient = await import('./voicemode.js');
  if (sid !== selectedSession || explainingSession !== selectedSession) return;
  stopVoiceMode();
  await startVoiceMode({ focusSessionId: selectedSession, source: 'session-explain', reportTs: Number(ev.ts) || null });
}

function eventHtml(ev, i, previewVideo = false) {
  if (Number.isInteger(ev._sourceIndex)) i = ev._sourceIndex;
  if (ev.kind === 'gap') {
    const mins = Math.max(1, Math.round((ev.durationMs || 0) / 60000));
    const fallback = ev.durationMs ? `quiet for ${mins >= 60 ? Math.round(mins / 6) / 10 + ' hr' : mins + ' min'}` : 'quiet stretch';
    return `<div class="story-gap" data-story-ev data-kind="gap"><span>${esc(ev.title || fallback)}</span></div>`;
  }
  const color = COLOR[ev.kind] || '#8a95a5';
  const isAsk = ev.kind === 'ask';
  const untitled = ['you', 'sys', 'note'].includes(ev.kind);
  const metaCls = /recovered/.test(ev.meta || '') ? ' ok' : (isAsk && !ev.answered ? ' warn' : '');
  // ev.text is the fallback-story field (aios event log: "Session launched", "operator message · N chars…")
  // — render it as the body too, else untitled you/sys fallback events showed as bare icon+timestamp rows.
  // report/note bodies are the agent's own writing and render as MARKDOWN (tables/headings/code —
  // renderMarkdown escapes first, so this stays XSS-safe); everything else stays escaped plain text.
  const bodyText = ev.body || ev.text || '';
  const shot = ev.shotRef ? `api/session/${encodeURIComponent(sid)}/story/image?ref=${encodeURIComponent(ev.shotRef)}` : ev.shot;
  const rich = ev.kind === 'report' || ev.kind === 'note';
  // Collect the same resolved destinations as the report anchors. A separate
  // ASCII scan could silently turn a Unicode path into a relative suffix.
  const videoPaths = previewVideo ? new Set() : null;
  // Attachment previews render INSIDE the operator's bubble — one send, one bubble (operator: the
  // image "should be previewed in the story view with the user request"). Basenames come from the
  // parser; the attachment route serves only this session's own upload dir.
  const imgsHtml = (ev.images || []).length
    ? `<div class="story-imgs">${ev.images.map(f => {
      const label = (ev.attachments || []).find(a => a.path.split('/').at(-1) === f)?.name || f.replace(/^\d+-u_[a-f0-9]+-/, '');
      return `<img class="story-shot" data-story-shot loading="lazy" src="api/session/${sid}/attachment/${encodeURIComponent(f)}" alt="${esc(label)}" title="${esc(label)}" />`;
    }).join('')}</div>`
    : '';
  const linkedUploads = new Set();
  const fileHref = path => `api/session/${encodeURIComponent(sid)}/file?path=${encodeURIComponent(path)}&open=1`;
  const linkHref = href => {
    if (!isFileReference(href)) return href;
    const path = localFilePath(href);
    const matches = (ev.attachments || []).filter(a => a.path === path || a.name === path.replace(/^\.\//, ''));
    const upload = matches.length === 1 ? matches[0] : null;
    if (upload) linkedUploads.add(upload.path);
    const destination = upload?.path || path;
    if (videoPaths && videoPaths.size < 3 && STORY_VIDEO_EXT_RX.test(destination)) {
      videoPaths.add(destination);
    }
    return fileHref(destination);
  };
  const linkedBody = rich ? renderMarkdown(bodyText, { linkHref }) : renderLinkedText(bodyText, { linkHref });
  const exportLink = ev.kind === 'report' && ev.ts && bodyText
    ? `<div class="story-export"><a class="btn ghost sm" download href="api/session/${encodeURIComponent(sid)}/report.zip?ts=${encodeURIComponent(ev.ts)}&amp;key=${encodeURIComponent(ev.reportKey || '')}" title="Download the report and linked local files">Download ZIP</a></div>` : '';
  const videosHtml = videoPaths ? storyVideoPreviews(videoPaths) : '';
  // Files not already linked in the operator's text remain accessible, including
  // names with spaces. Images retain their existing inline previews.
  const uploads = (ev.attachments || []).filter(a => !linkedUploads.has(a.path)
    && !(ev.images || []).includes(a.path.split('/').pop()));
  const uploadsHtml = uploads.length ? `<div class="story-chips">${uploads.map(a =>
    `<a href="${esc(fileHref(a.path))}" target="_blank" rel="noopener noreferrer">${esc(a.name)}</a>`).join(' ')}</div>` : '';
  const body = (bodyText || imgsHtml || uploadsHtml)
    ? `<div class="story-body${rich ? ' md' : ''}">${linkedBody}${imgsHtml}${uploadsHtml}${videosHtml}</div>` : '';
  // S3: one baseline row — title · meta · time (time right-aligned); untitled events keep the
  // time in the block's top-right corner instead.
  const head = untitled
    ? `<span class="story-ts corner">${fmtClock(ev.ts)}</span>`
    : `<div class="story-title-row" data-story-title-row>
        <span class="story-title">${esc(ev.title || ev.kind)}</span>
        ${ev.meta ? `<span class="story-meta${metaCls}">${esc(ev.meta)}</span>` : ''}
        <span class="story-ts">${fmtClock(ev.ts)}</span>
      </div>`;
  // Delivery survives refresh and device changes; only a consumed native turn may claim Read.
  const sendState = ev.kind !== 'you' ? null : (ev.delivery || (ev._echo ? (ev._delivery || 'pending') : (readMarks.has(evKey(ev)) ? 'read' : null)));
  const sendLabel = { pending: 'Sending…', checking: 'Checking delivery…', sent: '✓ sent · awaiting agent', queued: '✓ queued · awaiting agent', read: '✓ read' };
  const stateChip = sendState
    ? `<span class="story-sendstate ${sendState}" data-story-sendstate="${sendState}">${sendLabel[sendState]}</span>`
    : '';
  const inner = `
    ${head}
    ${body}
    ${stateChip}
    ${exportLink}
    ${listenRowHtml(ev)}
    ${evidenceResultHtml(ev)}
    ${ev.kind === 'plan' ? planHtml(ev) : ''}
    ${(ev.chips || []).length ? `<div class="story-chips">${ev.chips.map((c) => `<span class="story-chip">${esc(c)}</span>`).join('')}</div>` : ''}
    ${shot ? `<div class="story-shot-wrap"><img class="story-shot" data-story-shot src="${esc(shot)}" alt="screenshot" loading="lazy" decoding="async" /><span class="story-shot-cap">screenshot.png · click to enlarge</span></div>` : ''}
    ${stepsHtml(ev, i)}
    ${isAsk ? askHtml(ev) : ''}`;
  return `
    <div class="story-ev${ev.indent ? ' sub-indent' : ''}" data-story-ev="${ev.kind}" data-kind="${ev.kind}">
      <div class="story-icon" style="color:${color};border-color:${color}44;background:${color}14">${GLYPH[ev.kind] || '·'}</div>
      <div class="story-main">
        ${isAsk ? `<div class="story-card">${inner}</div>` : inner}
      </div>
    </div>`;
}

// The calming foot-of-story working indicator. When the CLI exposes its own live status line (claude
// "Roosting… (1m 57s · ↓ 6.8k tokens)", codex "Working (10s) · 5 background terminals running") show THAT,
// styled to the story: gerund in sans, the elapsed/tokens detail as a mono chip, background count as a chip.
function renderWorking() {
  if (!working) return '';
  const dots = '<span class="story-working-dots"><i></i><i></i><i></i></span>';
  const ls = liveStatus;
  // The global header already says Working. Only add a foot-of-story status when the CLI contributes
  // useful detail (elapsed time, background jobs, or a specific verb).
  if (!ls) return '';
  const detail = ls.detail ? `<span class="story-working-detail">${esc(ls.detail)}</span>` : '';
  const bg = ls.bg ? `<span class="story-working-bg">${esc(ls.bg)}</span>` : '';
  return `<div class="story-working" data-story-working>${dots}<span class="story-working-verb">${esc(ls.verb)}</span>${detail}${bg}</div>`;
}

// The rendered feed = server events + still-pending composer echoes (as 'you' bubbles at their send
// time — echoes are newest, so this rarely reorders anything). Read echoes vanish: the real
// transcript event replaced them and carries the ✓ read chip via readMarks.
function calmEvents(source) {
  const out = [];
  for (let i = 0; i < source.length; i++) {
    const original = source[i];
    // These are parser-created summaries of raw commands, not something the coding agent reported.
    // Keep real commentary/reports, plans, specific tool descriptions and actionable errors.
    if (!showFull && !original.body && !original.text
        && ['work', 'web', 'edit', 'check'].includes(original.kind)
        && ['Worked in the terminal', 'Looked around the project history', 'Read through the code', 'Checked the database', 'Ran the project tooling', 'Looked things up online', 'Made changes to the code', 'Ran the checks'].includes(original.title)) continue;
    if (!showFull && original.kind === 'fail') {
      const beforeNextOperator = source.slice(i + 1).find((later) => later.kind === 'you');
      const end = beforeNextOperator ? source.indexOf(beforeNextOperator, i + 1) : source.length;
      if (source.slice(i + 1, end).some(resolvesFailure)) continue;
    }
    const ev = { ...original };
    if (ev.kind === 'fail') {
      const clean = String(ev.body || ev.text || '')
        .replace(/(?:^|\n)\s*(?:Chunk ID|Process exited with code|Final output|Wall time):[^\n]*/gi, '')
        .replace(/\n{3,}/g, '\n\n').trim();
      if (Object.hasOwn(ev, 'body')) ev.body = clean;
      else ev.text = clean;
    }
    const previous = out[out.length - 1];
    if (!showFull && ev.kind === 'work' && previous?.kind === 'work') {
      previous.steps = [...(previous.steps || []), ...(ev.steps || [])];
      previous.lastTs = ev.lastTs || ev.ts || previous.lastTs;
      previous.title = ev.title || previous.title;
      previous.meta = previous.steps.length > 1 ? `${previous.steps.length} steps` : (ev.meta || previous.meta);
      if (!previous.body && ev.body) previous.body = ev.body;
      continue;
    }
    out.push(ev);
  }
  return out;
}

function feedList() {
  const pending = sendEchoes.filter(e => e.state === 'pending');
  const stored = new Map(pending.filter(e => e.matchedKey).map(e => [e.matchedKey, e]));
  const pend = pending.filter(e => !e.matchedKey).map(e => ({ kind: 'you', ts: e.acceptedAt || e.ts, body: e.text, _echo: true, _delivery: e.delivery }));
  const latest = events.findLast(ev => ev.kind !== 'gap' && ev.kind !== 'sys');
  const base = calmEvents(events.map((ev, index) => ({ ...ev, _sourceIndex: index, _echo: stored.has(evKey(ev)), _delivery: stored.get(evKey(ev))?.delivery })).filter(ev =>
    !(liveProviderIssue && latest && evKey(ev) === evKey(latest) && !ev.indent && ev.providerIssue?.code === liveProviderIssue.code)));
  const liveAsk = pendingQuestion ? [{
    kind: 'ask', title: 'Needs your answer', ts: pendingQuestion.ts,
    body: pendingQuestion.body, options: pendingQuestion.options || [], _livePending: true,
  }] : [];
  return (pend.length || liveAsk.length) ? [...base, ...pend, ...liveAsk].sort((a, b) => (a.ts || 0) - (b.ts || 0)) : base;
}

// Search the loaded, rendered events, without filtering rows out of the scroll anchor, loading
// history, or re-parsing agent Markdown. The same key stays selected across live row replacements.
function installStoryFind(panel, feed) {
  const bar = panel.querySelector('.story-find');
  const toggle = panel.querySelector('.story-find-toggle');
  const input = bar.querySelector('input'), kind = bar.querySelector('select');
  let selectedKey = null;
  const refresh = (step = 0, reveal = false) => {
    if (bar.hidden) return;
    const query = input.value.trim().toLowerCase();
    const matches = [];
    for (const row of feed.querySelectorAll('[data-story-key]')) {
      row.classList.remove('story-match');
      if (!query && !kind.value) continue;
      if (kind.value === 'evidence' ? !['edit', 'check', 'fail', 'ship'].includes(row.dataset.kind)
          : kind.value && row.dataset.kind !== kind.value) continue;
      if (!query || row.textContent.toLowerCase().includes(query)) matches.push(row);
    }
    let index = matches.findIndex(row => row.dataset.storyKey === selectedKey);
    if (index < 0) index = matches.length - 1;
    else if (step) index = (index + step + matches.length) % matches.length;
    const row = matches[index];
    selectedKey = row?.dataset.storyKey ?? null;
    bar.querySelector('[role="status"]').textContent = row ? `${index + 1}/${matches.length}` : query || kind.value ? '0 results' : '';
    for (const button of bar.querySelectorAll('[data-move]')) button.disabled = !row;
    if (!row) return;
    row.classList.add('story-match');
    if (reveal && visibleFeed(feed)) {
      feed.scrollTop += row.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12;
      rememberFeedScroll(feed); // record synchronously: a Find jump must not trigger infinite paging
    }
  };
  function setOpen(open) {
    bar.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    restoreFeedScroll();
    if (open) { input.focus(); input.select(); refresh(0, true); }
    else { feed.querySelector('.story-match')?.classList.remove('story-match'); toggle.focus(); }
  }
  toggle.onclick = () => setOpen(bar.hidden);
  bar.querySelector('[data-close-find]').onclick = () => setOpen(false);
  bar.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); setOpen(false); }
    if (event.key === 'Enter' && event.target === input) { event.preventDefault(); refresh(event.shiftKey ? -1 : 1, true); }
  };
  kind.onchange = input.oninput = () => { selectedKey = null; refresh(0, true); };
  for (const button of bar.querySelectorAll('[data-move]')) button.onclick = () => refresh(Number(button.dataset.move), true);
  return refresh;
}

function render() {
  if (!panelEl) return;
  const currentFeed = panelEl.querySelector('.story-feed');
  // Capture an unprocessed user scroll BEFORE mutating any rows, never after inserting history.
  if (visibleFeed(currentFeed) && currentFeed.scrollTop !== feedTop && sameFeedGeometry(currentFeed)) rememberFeedScroll(currentFeed);
  captureStoryVideoState();
  const feedEvents = feedList();
  const latestReport = feedEvents.findLast((ev) => ev.kind === 'report' && !ev.indent);
  const latestReportKey = latestReport ? evKey(latestReport) : '';
  let feed = panelEl.querySelector('.story-feed');
  if (!feed) {
    panelEl.innerHTML = `
    <div class="story-head">
      <span class="story-rollup" data-story-rollup></span>
      <button class="story-latest-btn" data-story-latest hidden>↓ Latest</button>
      <button class="story-find-toggle" type="button" aria-expanded="false" aria-controls="story-find" title="Find in loaded conversation">
        <svg width="15" height="15" viewBox="0 0 20 20" stroke="currentColor" stroke-width="1.7" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.6"/><path d="m12 12 5.5 5.5"/></svg>Find
      </button>
    </div>
    <div class="story-find" id="story-find" role="search" aria-label="Find in loaded conversation" hidden>
      <select aria-label="Event type"><option value="">All events</option><option value="you">My requests</option><option value="ask">Questions</option><option value="report">Reports</option><option value="evidence">Changes & checks</option><option value="fail">Failures</option></select>
      <input type="search" placeholder="Search loaded events…" aria-label="Search loaded events" autocomplete="off" />
      <span role="status"></span>
      <button type="button" data-move="-1" aria-label="Previous match">↑</button><button type="button" data-move="1" aria-label="Next match">↓</button>
      <button type="button" data-close-find aria-label="Close search">×</button>
    </div>
    <div class="story-feed"><div class="story-loadbar" hidden><button class="story-earlier" data-story-prev>Earlier conversation</button></div></div>
    <div data-story-status-slot></div>`;
    feed = panelEl.querySelector('.story-feed');
    feed.refreshMatches = installStoryFind(panelEl, feed);
    feed.addEventListener('scroll', () => {
      if (!visibleFeed(feed) || feed !== panelEl?.querySelector('.story-feed')) return;
      // Our own restoration generates a scroll event too. It must not change reading intent or page
      // history; in particular, a cached short feed can temporarily clamp a restored older position.
      if (feed.scrollTop === feedTop) return;
      if (!sameFeedGeometry(feed)) { restoreFeedScroll(); return; }
      const previous = rememberFeedScroll(feed);
      // Only an intentional upward scroll fetches history. Initial paint, a short feed or a timer
      // must not recursively pull the entire transcript. One gesture/request loads one exchange.
      if (feedTop < previous && feedTop < 100) void loadEarlierStory();
    }, { passive: true });
  }
  panelEl.querySelector('[data-story-rollup]').textContent = rollup(feedEvents);
  const bar = feed.querySelector('.story-loadbar');
  bar.hidden = !trimmed;
  const historyButton = bar.querySelector('button');
  historyButton.disabled = historyLoading;
  historyButton.textContent = historyLoading ? 'Loading earlier conversation…' : historyError || 'Earlier conversation';
  // Reconcile keyed rows, not the entire feed. Unchanged reports, selections, video playback and
  // accessibility focus survive live refreshes; markdown is rendered only for changed/new rows.
  const old = new Map([...feed.querySelectorAll(':scope > [data-story-key]')].map(row => [row.dataset.storyKey, row]));
  let previous = bar;
  feedEvents.forEach((ev, i) => {
    const key = evKey(ev);
    const sourceIndex = Number.isInteger(ev._sourceIndex) ? ev._sourceIndex : i;
    const signature = JSON.stringify({ ...ev, _sourceIndex: undefined }) + `|${key === latestReportKey}|${openSteps.has(sourceIndex)}|${answeredAsks.get(askKey(ev))}|${readMarks.has(key)}|${learnedEvidence.has(ev.ts)}|${ev._echo ? working : ''}|${JSON.stringify([...(asyncChoices.get(ev.askId)?.get(ev.questionIndex) || [])])}|${asyncSending.has(ev.askId)}|${asyncErrors.get(ev.askId) || ''}`;
    let row = old.get(key);
    old.delete(key);
    if (!row || row._storySignature !== signature) {
      const template = document.createElement('template');
      template.innerHTML = eventHtml(ev, sourceIndex, evKey(ev) === latestReportKey).trim();
      const next = template.content.firstElementChild;
      next.dataset.storyKey = key;
      next._storySignature = signature;
      if (row) row.replaceWith(next);
      row = next;
    }
    const steps = row.querySelector('[data-story-steps-toggle]');
    if (steps) { steps.dataset.i = sourceIndex; steps._storySteps = ev.steps || []; }
    if (previous.nextElementSibling !== row) previous.after(row);
    previous = row;
  });
  for (const row of old.values()) row.remove();
  feed.querySelector('.story-empty')?.remove();
  if (!feedEvents.length) feed.insertAdjacentHTML('beforeend', '<div class="story-empty">Nothing to tell yet — the story appears as the agent works.</div>');
  updateWorkingStatus();
  wire();
  feed.refreshMatches?.();
  restoreStoryVideoState();
  if (feed) {
    // One content anchor covers live merges, gap catch-up, manual prepends and delayed media layout.
    // A whole-feed height delta cannot distinguish changes above the reader from new content below.
    restoreFeedScroll();
    // Media/font loading and viewport changes can move the bottom after render. Track layout, not
    // timers, and never pull someone away from older messages they deliberately scrolled to read.
    feedResizeObserver ||= new ResizeObserver(restoreFeedScroll);
    feedResizeObserver.disconnect();
    feedResizeObserver.observe(feed);
    for (const row of feed.children) feedResizeObserver.observe(row);
  }
}

function updateWorkingStatus() {
  const slot = panelEl?.querySelector('[data-story-status-slot]');
  if (!slot) return;
  const html = renderProviderIssue() || renderWorking();
  if (slot._statusHtml !== html) { slot._statusHtml = html; slot.innerHTML = html; }
}

function providerContinueKey(issue = liveProviderIssue) {
  return issue?.reportId ? `provider-${sid}-${issue.reportId}-${issue.code}` : null;
}

function renderProviderIssue() {
  const info = providerIssueInfo(liveProviderIssue);
  if (!info) return '';
  const key = providerContinueKey();
  const attempt = continueAttempt?.key === key ? continueAttempt : null;
  const retrying = liveProviderIssue.phase === 'retrying';
  const latest = events.findLast(ev => ev.kind !== 'gap' && ev.kind !== 'sys');
  const nativeDetail = latest?.providerIssue?.code === liveProviderIssue.code && !latest.indent
    && liveProviderIssue.code !== 'capacity' ? String(latest.body || '').slice(0, 600) : '';
  return `<section class="story-provider-issue${retrying ? ' retrying' : ''}" data-story-provider-issue data-provider-code="${esc(liveProviderIssue.code)}" aria-label="Model status">
    <div class="story-provider-copy" role="status"><strong>${esc(info.title)}</strong>
      <span>${esc(retrying ? 'The CLI is retrying — no action needed yet.' : info.advice)}</span>
      ${nativeDetail ? `<details class="story-provider-detail"><summary>Error details</summary><pre>${esc(nativeDetail)}</pre></details>` : ''}
      ${attempt?.error ? `<span class="story-provider-error" role="alert">${esc(attempt.error)}</span>` : ''}
      ${attempt?.accepted ? '<span>Continue sent to the session.</span>' : ''}
    </div>
    <div class="story-provider-actions">
      ${info.retryable && key ? `<button type="button" data-story-continue ${attempt?.busy || attempt?.accepted ? 'disabled' : ''} title="Retry the current task with the same model; your draft stays intact">${attempt?.busy ? 'Sending…' : attempt?.accepted ? 'Sent' : 'Continue'}</button>` : ''}
      ${liveProviderIssue.code === 'authentication' ? '<a href="auth">Sign in</a>' : ''}
      ${!info.retryable && !retrying && liveProviderIssue.code !== 'authentication' ? '<button type="button" class="story-provider-terminal" data-story-terminal>Terminal</button>' : ''}
    </div>
  </section>`;
}

async function continueProviderTask() {
  const key = providerContinueKey();
  if (!key || !providerIssueInfo(liveProviderIssue)?.retryable || continueAttempt?.busy || continueAttempt?.accepted && continueAttempt.key === key) return;
  const target = sid, generation = storyGeneration, issue = { ...liveProviderIssue }, lifetime = storyAbort.signal;
  const controller = new AbortController(), signal = controller.signal;
  const cancel = () => controller.abort();
  lifetime.addEventListener('abort', cancel, { once: true });
  const deadline = setTimeout(cancel, 30000); // retain the same receipt identity after a lost/slow response
  const current = () => sid === target && storyGeneration === generation && !!panelEl;
  const attempt = continueAttempt = { key, busy: true, error: '', accepted: false };
  const echo = noteComposerSend(PROVIDER_CONTINUE_TEXT, { sessionId: target, clientMessageId: key });
  updateWorkingStatus();
  try {
    const response = await fetch(`api/session/${encodeURIComponent(target)}/input`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal,
      body: JSON.stringify({ text: PROVIDER_CONTINUE_TEXT, source: 'text', client_message_id: key,
        provider_retry: { code: issue.code, reportId: issue.reportId }, replace_pending: true }),
    });
    const result = await response.json();
    if (!current()) return;
    if (!response.ok || result.ok !== true) throw new Error(result.error || 'Continue was not acknowledged. Please try again.');
    attempt.accepted = true;
  } catch (error) {
    if (!current()) return;
    cancelComposerSend(echo);
    attempt.error = signal.aborted || error instanceof TypeError || error instanceof SyntaxError
      ? 'Delivery could not be confirmed. Retry checks the same request without sending it twice.' : error.message;
  } finally {
    clearTimeout(deadline); lifetime.removeEventListener('abort', cancel);
    attempt.busy = false;
    if (current()) { updateWorkingStatus(); if (!panelEl.hidden) void refreshStory({ followUp: true }); }
  }
}

export async function loadEarlierStory() {
  if (!trimmed || !historyCursor || historyLoading || !panelEl) return;
  const mySid = sid, cursor = historyCursor, identity = storyIdentity;
  const generation = storyGeneration, signal = storyAbort.signal;
  historyLoading = true; historyError = '';
  render();
  try {
    const r = await requestStory(`api/session/${mySid}/story?cursor=${encodeURIComponent(cursor)}`, { signal, sessionId: mySid });
    if (sid !== mySid || generation !== storyGeneration || signal.aborted || identity !== storyIdentity) return;
    const responseIdentity = responseStoryIdentity(r.meta);
    if (responseIdentity !== identity) return; // a resumed CLI's old page must not enter its new story
    events = mergeStoryEvents(r.events || [], events); // newest/live versions win over historical copies
    historyCursor = r.meta?.cursor || null;
    trimmed = !!historyCursor;
    rounds++;
    reconcileEchoes();
  } catch (error) {
    if (sid === mySid && generation === storyGeneration && !signal.aborted) historyError = 'Retry earlier conversation';
  } finally {
    if (sid === mySid && generation === storyGeneration && !signal.aborted) { historyLoading = false; render(); }
  }
}

function wire() {
  const owner = { sid, generation: storyGeneration, panel: panelEl };
  const current = () => sid === owner.sid && storyGeneration === owner.generation && panelEl === owner.panel;
  for (const button of panelEl.querySelectorAll('[data-story-async-opt]')) {
    button.onclick = () => {
      if (!current()) return;
      const call = button.dataset.call;
      if (asyncSending.has(call)) return;
      const group = events.filter(e => e.kind === 'ask' && e.askId === call);
      const index = Number(button.dataset.question), option = Number(button.dataset.option);
      const question = group.find(q => q.questionIndex === index);
      let choices = asyncChoices.get(call);
      if (!choices) asyncChoices.set(call, choices = new Map());
      let selected = choices.get(index) || new Set();
      if (question.multiSelect) selected.has(option) ? selected.delete(option) : selected.add(option);
      else selected = new Set([option]);
      choices.set(index, selected);
      asyncErrors.delete(call);
      render();
      if (!group.some(q => q.multiSelect) && group.every(q => choices.get(q.questionIndex)?.size)) void sendAsyncChoices(call);
    };
  }
  for (const button of panelEl.querySelectorAll('[data-story-async-send]')) button.onclick = () => { if (current()) void sendAsyncChoices(button.dataset.call); };
  const latest = panelEl.querySelector('[data-story-latest]');
  if (latest) latest.onclick = storyToLatest; // the only path that scrolls to the newest message
  // Manual history uses the same visible-content anchor as live/gap updates.
  const prev = panelEl.querySelector('[data-story-prev]');
  if (prev) prev.onclick = loadEarlierStory;
  for (const t of panelEl.querySelectorAll('[data-story-steps-toggle]')) {
    t.onclick = () => {
      // toggle IN PLACE — a full re-render would detach the element mid-interaction (verifier
      // holds the handle across open/close, and a user double-click would misfire too)
      // per-block, independent (spec): toggle ONLY this cluster, in place
      const i = Number(t.dataset.i);
      const open = openSteps.has(i);
      if (open) {
        openSteps.delete(i);
        if (t.nextElementSibling?.matches('[data-story-steps]')) t.nextElementSibling.remove();
        t.classList.remove('open');
        t.textContent = `▸ ${t.textContent.replace(/^[▸▾]\s*/, '')}`;
      } else {
        openSteps.add(i);
        t.insertAdjacentHTML('afterend', stepsBodyHtml(t._storySteps || events[i]?.steps || []));
        t.classList.add('open');
        t.textContent = `▾ ${t.textContent.replace(/^[▸▾]\s*/, '')}`;
      }
    };
  }
  for (const b of panelEl.querySelectorAll('[data-story-ask-opt]')) {
    b.onclick = async () => {
      if (!current() || b.disabled) return;
      b.disabled = true;
      const key = b.dataset.key || b.textContent.trim();
      const label = b.dataset.label || key;
      try {
        await api(`api/session/${owner.sid}/input`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: key, source: 'text' }) });
        if (!current()) return;
        if (b.dataset.askkey) answeredAsks.set(b.dataset.askkey, label); // sticky: survives the next SSE re-render
        if (pendingQuestion && b.dataset.askkey === askKey({ ts: pendingQuestion.ts, body: pendingQuestion.body })) pendingQuestion = null;
        b.closest('.story-ask-opts')?.replaceWith(Object.assign(document.createElement('div'), { className: 'story-answered', textContent: `✓ answered "${label}" — session resumed` }));
      } catch (e) { if (current()) { b.disabled = false; b.textContent = '⚠ ' + (e.message || e); } }
    };
  }
  for (const form of panelEl.querySelectorAll('[data-story-ask-reply]')) {
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (!current()) return;
      const input = form.querySelector('[data-story-ask-input]');
      const answer = input?.value.trim() || '';
      if (!answer) return input?.focus();
      const button = form.querySelector('button');
      const error = form.querySelector('[data-story-ask-error]');
      if (button) { button.disabled = true; button.textContent = 'Sending…'; }
      try {
        await api(`api/session/${owner.sid}/input`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: answer, source: 'text' }) });
        if (!current()) return;
        if (form.dataset.askkey) answeredAsks.set(form.dataset.askkey, answer);
        if (pendingQuestion && form.dataset.askkey === askKey({ ts: pendingQuestion.ts, body: pendingQuestion.body })) pendingQuestion = null;
        form.replaceWith(Object.assign(document.createElement('div'), { className: 'story-answered', textContent: `✓ answered "${answer}" — session resumed` }));
      } catch (e) {
        if (!current()) return;
        if (button) { button.disabled = false; button.textContent = 'Reply'; }
        if (error) error.textContent = e.message || e;
      }
    };
  }
  for (const img of panelEl.querySelectorAll('[data-story-shot]')) {
    img.onclick = () => {
      const lb = document.createElement('div');
      lb.className = 'story-lightbox';
      lb.innerHTML = `<img src="${img.src}" alt="screenshot" />`;
      lb.onclick = () => lb.remove();
      const esc2 = (e) => { if (e.key === 'Escape') { lb.remove(); document.removeEventListener('keydown', esc2); } };
      document.addEventListener('keydown', esc2);
      document.body.appendChild(lb);
    };
  }
  const openEvidence = (card) => {
    window.dispatchEvent(new CustomEvent('aios:inspect-evidence', {
      detail: {
        sessionId: sid,
        ts: Number(card.dataset.evidenceTs) || 0,
        kind: card.dataset.evidenceKind || '',
      },
    }));
  };
  for (const card of panelEl.querySelectorAll('[data-story-result]')) {
    const evidence = card.querySelector('[data-story-evidence]');
    if (evidence) evidence.onclick = () => openEvidence(card);
    card.onkeydown = (event) => {
      if (event.key.toLowerCase() === 'e' || event.key === 'Enter') {
        event.preventDefault();
        openEvidence(card);
      }
    };
  }
}

async function sendAsyncChoices(call) {
  if (asyncSending.has(call)) return;
  const group = events.filter(e => e.kind === 'ask' && e.askId === call && !e.answered);
  const choices = asyncChoices.get(call);
  if (!group.length || !group.every(q => choices?.get(q.questionIndex)?.size)) return;
  const mySid = sid, generation = storyGeneration;
  const current = () => sid === mySid && storyGeneration === generation;
  asyncSending.add(call); render();
  const answers = group.map(q => ({ ask_id: call, question_id: q.questionId, question: q.body,
    values: [...choices.get(q.questionIndex)].map(index => ({ key: q.options[index].key || '', label: q.options[index].label })) }));
  try {
    await api(`api/session/${mySid}/answers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ answers }) });
    if (!current()) return;
    for (const [index, q] of group.entries()) answeredAsks.set(askKey(q), answers[index].values.map(v => v.label).join(', '));
  } catch (e) {
    if (current()) asyncErrors.set(call, e.message || String(e));
  } finally { if (current()) { asyncSending.delete(call); render(); } }
}

export async function refreshStory({ quiet = true, followUp = false, priority = false } = {}) {
  if (!sid || !panelEl) return;
  if (priority) pauseStoryRequests();
  if (refreshFlight?.sid === sid && refreshFlight.generation === storyGeneration) {
    if (followUp) refreshFlight.again = true; // invalidations arriving during a slow mobile fetch are not lost
    return refreshFlight.promise;
  }
  const flight = { sid, generation: storyGeneration, signal: storyAbort.signal, again: false };
  refreshFlight = flight;
  flight.promise = (async () => {
    let result;
    do {
      flight.again = false;
      result = await refreshStoryNow({ quiet, flight });
      quiet = true;
    } while (result === true && flight.again && currentFlight(flight)); // failures return to the live controller's bounded backoff
    return result;
  })().finally(() => { if (refreshFlight === flight) refreshFlight = null; });
  return flight.promise;
}

const currentFlight = flight => flight.sid === sid && flight.generation === storyGeneration && !flight.signal.aborted;
async function catchUpStory(flight) {
  // Reconnects may span several completed exchanges. The ordinary recent window alone would skip
  // their reports. Walk bounded older pages only until the last displayed event, never the full log.
  for (let pages = 0; pages < 3 && catchup && currentFlight(flight); pages++) {
    const gap = catchup;
    const r = await requestStory(`api/session/${flight.sid}/story?cursor=${encodeURIComponent(gap.cursor)}`, { signal: flight.signal, sessionId: flight.sid });
    if (!currentFlight(flight) || catchup !== gap) return;
    if (responseStoryIdentity(r.meta) !== storyIdentity) { catchup = null; return; }
    const older = r.events || [];
    events = mergeStoryEvents(older, events);
    reconcileEchoes();
    const next = r.meta?.cursor;
    const reached = older.some(e => (e.ts || 0) <= gap.until) || !next || next === gap.cursor;
    if (rounds === 1) { historyCursor = next || null; trimmed = !!historyCursor; }
    catchup = reached ? null : { ...gap, cursor: next };
    render();
  }
}

function startStoryCatchup(flight) {
  if (!catchup || catchupFlight || !currentFlight(flight)) return;
  // History fills a gap on a separate, bounded lane. A slow old page must never hold the
  // latest-report single flight (and all subsequent SSE invalidations) hostage for minutes.
  const task = catchUpStory(flight).catch(error => {
    if (currentFlight(flight) && error.code === 'STORY_CURSOR_INVALID') catchup = null;
  }).finally(() => { if (catchupFlight === task) catchupFlight = null; });
  catchupFlight = task;
}

async function refreshStoryNow({ quiet, flight }) {
  const mySid = flight.sid; // capture: session/panel lifetime is fenced even across A → B → A
  try {
    // Live refresh always fetches ONLY the recent window, even after the operator loaded old pages.
    const r = await requestStory(`api/session/${mySid}/story`, { signal: flight.signal, sessionId: mySid });
    // A fast session switch (switchSession) re-points `sid` + resets `events` while this fetch was in
    // flight. Applying this now-stale response would leak session A's atoms into session B's feed AND
    // write them to B's cache (operator report: a share/bb2 story rendered under the aios session's
    // header, 2026-07-13). Discard it — B's own refreshStory already ran with the correct id.
    if (!currentFlight(flight)) return;
    const incoming = r.events || [];
    // Source switch (fallback spine → the CLI transcript, once it becomes locatable): the same
    // conversation re-arrives with different timestamps/keys — merging would duplicate every card
    // (E2E finding #3: the launch task showed twice). Replace wholesale instead.
    const src = r.meta?.source || 'transcript';
    const identity = responseStoryIdentity(r.meta);
    const lastSeen = events.reduce((max, e) => Math.max(max, Number(e.ts) || 0), 0);
    const firstIncoming = incoming.filter(e => e.kind !== 'sys' && e.kind !== 'gap').find(e => e.ts);
    if (!catchup && lastSeen && firstIncoming?.ts > lastSeen && storyIdentity === identity && r.meta?.cursor) {
      catchup = { cursor: r.meta.cursor, until: lastSeen };
    }
    if (storyIdentity && identity !== storyIdentity) { events = []; catchup = null; lastSig = ''; rounds = 1; historyCursor = null; feedAnchor = null; }
    storySource = src;
    storyIdentity = identity;
    if (!events.length) {
      events = incoming; // first open of this session: adopt the windowed story loaded from source
    } else if (incoming.length) {
      // MERGE, don't replace: keep every already-loaded atom, let incoming overwrite matching keys (so
      // answered/meta updates land) and append genuinely new ones. A new send appends — the server's
      // 1-round window no longer clears the history the user already had loaded.
      events = mergeStoryEvents(events, incoming);
    }
    if (rounds === 1) { historyCursor = r.meta?.cursor || null; trimmed = !!r.meta?.trimmed; }
    if (r.meta?.readInputIds?.length) {
      const read = new Set(r.meta.readInputIds);
      events = events.map(event => read.has(event.inputMessageId) ? { ...event, delivery: 'read' } : event);
    }
    working = r.status === 'working';
    liveStatus = r.liveStatus || null;
    pendingQuestion = r.pendingQuestion || null;
    liveProviderIssue = ['working', 'waiting'].includes(r.status) && providerIssue(r.providerIssue)
      ? { ...providerIssue(r.providerIssue), reportId: r.providerIssue.reportId || null } : null;
    reconcileEchoes(); // pending sends whose transcript event just arrived flip to ✓ read
    // re-render when anything user-visible changes: count, answers landing, a cluster/fail meta update
    // on the last events (count alone left stale ✓/recovered states), the live status line changing,
    // or a composer echo's unread→read state moving.
    const sig = JSON.stringify(events) + ':' + working
      + ':' + JSON.stringify(liveProviderIssue)
      + ':' + sendEchoes.map(e => `${e.state}:${e.delivery || ''}:${e.matchedKey || ''}`).join('|') + readMarks.size
      + ':' + (pendingQuestion ? `${pendingQuestion.ts}|${pendingQuestion.body}|${(pendingQuestion.options || []).map((o) => o.label).join('|')}` : '');
    if (sig !== lastSig || !panelEl.querySelector('.story-feed')) { lastSig = sig; render(); }
    else updateWorkingStatus(); // elapsed timers must not repaint even a single history row
    // Cache only the recent response, never all of the history the user chose to load.
    if (!showFull) writeStoryCache(mySid, { events: incoming, trimmed: !!r.meta?.trimmed, cursor: r.meta?.cursor || null, working, liveStatus, storySource, storyIdentity });
    startStoryCatchup(flight);
    return true;
  } catch (e) {
    if (currentFlight(flight) && e.code === 'STORY_CURSOR_INVALID') catchup = null;
    if (currentFlight(flight) && panelEl && !events.length && !sendEchoes.length) {
      if (interruptedStoryRequest(e)) panelEl.innerHTML = '<div class="story-empty" role="status">Story connection interrupted. Reconnecting…</div>';
      else if (!quiet) panelEl.innerHTML = `<div class="story-empty" role="status">Story could not load: ${esc(e.message || e)}</div>`;
    }
    if (currentFlight(flight)) return false; // live controller retries without discarding existing reports
  }
}

function pauseStoryRequests() {
  storyAbort.abort(); storyAbort = new AbortController(); refreshFlight = null; catchupFlight = null; historyLoading = false;
}
export function setStoryActive(active) {
  if (active) restoreFeedScroll();
  else { clearTimeout(feedPersistT); persistScroll(); }
  liveUpdates?.setActive(active);
}
export function destroyStoryView(sessionId) {
  if (sessionId && sessionId !== sid) return;
  persistScroll(); feedResizeObserver?.disconnect(); feedResizeObserver = null;
  liveUpdates?.close(); liveUpdates = null; pauseStoryRequests();
  storyGeneration++; panelEl = null; sid = null; catchup = null;
  mountSignal = null;
  liveProviderIssue = null; continueAttempt = null;
  clearTimeout(feedPersistT);
}

export function initStoryView({ sessionId, panel, live = false, signal }) {
  // A delayed dynamic import from an abandoned view must never claim the active singleton.
  if (signal?.aborted || !sessionId || !panel?.isConnected) return Promise.resolve(false);
  const switching = sid !== sessionId;
  const remounting = switching || panel !== panelEl || signal !== mountSignal;
  if (remounting) {
    persistScroll(); clearTimeout(feedPersistT);
    feedResizeObserver?.disconnect(); feedResizeObserver = null;
    liveUpdates?.close(); liveUpdates = null; pauseStoryRequests(); storyGeneration++;
  }
  if (switching) { asyncChoices.clear(); asyncSending.clear(); asyncErrors.clear(); }
  sid = sessionId;
  panelEl = panel;
  mountSignal = signal;
  if (remounting && signal) {
    const generation = storyGeneration;
    signal.addEventListener('abort', () => {
      if (generation === storyGeneration && sid === sessionId) destroyStoryView(sessionId);
    }, { once: true });
  }
  // Listen controls use ONE delegated handler on the persistent panel (attached once per panel
  // element): in-place row repaints and wholesale re-renders never need onclick rebinding, and
  // unlockAudio still runs synchronously inside the tap gesture via onListenTap.
  if (panel && !panel._listenWired) {
    panel._listenWired = true;
    panel.addEventListener('click', (e) => {
      if (panel !== panelEl) return;
      const b = e.target.closest('[data-story-listen]');
      if (b) onListenTap(b.dataset.evkey);
      if (e.target.closest('[data-story-continue]')) void continueProviderTask();
      if (e.target.closest('[data-story-terminal]')) window.dispatchEvent(new CustomEvent('aios:story-terminal', { detail: { sessionId: sid } }));
    });
  }
  if (!learnedListenerWired) {
    learnedListenerWired = true;
    window.addEventListener('aios:evidence-learned', (event) => {
      if (event.detail?.sessionId !== sid) return;
      const ts = Number(event.detail?.eventTs) || 0;
      if (ts) learnedEvidence.add(ts);
      render();
    });
  }
  // A new session is a fresh story — reset accumulated state so session A's atoms never bleed into B.
  // Switching also STOPS any playing voice report (session A's audio must not narrate session B).
  if (switching) { stopListen(); storyVideoState.clear(); sendEchoes = []; readMarks.clear(); events = []; working = false; liveStatus = null; trimmed = false; pendingQuestion = null; liveProviderIssue = null; continueAttempt = null; answeredAsks.clear(); openSteps.clear(); learnedEvidence.clear(); showFull = false; rounds = 1; storySource = null; storyIdentity = null; lastSig = ''; historyCursor = null; historyLoading = false; historyError = ''; catchup = null; panelEl.innerHTML = ''; }
  if (remounting) restoreScrollPreference();
  // Instant first paint from the cross-nav cache (hover-prefetched or last-visited), then refresh live.
  if (remounting && !showFull) {
    const cached = readStoryCache(sid);
    if (cached && Array.isArray(cached.events) && cached.events.length) {
      events = cached.events; trimmed = !!cached.trimmed; working = !!cached.working; liveStatus = cached.liveStatus || null;
      historyCursor = cached.cursor || null;
      storySource = cached.storySource || null; storyIdentity = cached.storyIdentity || null;
      lastSig = ''; render();
    }
  }
  if (!events.length && !panelEl.children.length) panelEl.innerHTML = '<div class="story-empty" role="status">Loading recent conversation…</div>';
  const initial = refreshStory({ quiet: false });
  if (live) {
    const generation = storyGeneration;
    void import('./story-live.js').then(({ createStoryLive }) => {
      if (generation !== storyGeneration || signal?.aborted || !panelEl) return;
      liveUpdates = createStoryLive({ sessionId, refresh: refreshStory, pause: pauseStoryRequests, signal });
      liveUpdates.setActive(!panelEl.hidden);
    }).catch(() => {});
  }
  return initial;
}
