// Story view (design handoff phase 1) — plain-language rendering of the session log, toggled
// against the raw terminal. DOM contract + exact tokens from the handoff's spec.tokens.json;
// verify_story_view.mjs asserts them. Events come from GET api/session/:id/story (src/story.js).
import { api, createPreview, mediaPager, randomClientId, renderMarkdown, renderLinkedText } from './common.js';
import { markdownChartValues, markdownCodeHtml } from './markdown-inline.js';
import { localFilePath, isFileReference, sessionFileLink, sessionFileHref } from './file-reference.js';
import { unlockAudio, textForTts, newPlayback } from './tts-player.js';
import { requestStory, interruptedStoryRequest } from './story-request.js';
import { providerIssue, providerIssueInfo, PROVIDER_CONTINUE_TEXT } from './provider-issue.js';

const GLYPH = { you: '❯', sys: '○', work: '⌕', plan: '☑', note: '·', sub: '⑂', edit: '✎', fail: '✗', check: '✓', ship: '⬆', web: '⌾', report: '≡', ask: '?', stop: '⏹' };
const COLOR = { you: '#58a6ff', sys: '#3a4453', work: '#8a95a5', plan: '#79b8ff', note: '#5c6675', sub: '#9aa7b8', edit: '#d9924e', fail: '#f2554d', check: '#4ecb6c', ship: '#2fd6be', report: '#b9c4d4', ask: '#e2b23e', stop: '#e2b23e' };

let sid = null;
let panelEl = null;
// Workspaces with their own durable turns supply events instead of a CLI transcript.
let feedSource = null;
let events = [];
let lastSig = '';
let showFull = false; // instant load shows recent rounds; user can expand to the full story
let rounds = 1; // how many operator rounds are loaded (‹ previous round increments; full ignores it)
let storySource = null; // 'fallback' | 'transcript' — a switch REPLACES the feed (merging both duplicated the task card)
let storyIdentity = null; // source + transcript file — a different same-source rollout also REPLACES
const responseStoryIdentity = meta => `${meta?.source || 'transcript'}|${meta?.file || meta?.binding || ''}`
  + (meta?.agentSince ? '|' + meta.agentSince : '');
let trimmed = false;
let historyCursor = null;
let historyLoading = false;
let refreshFlight = null;
let storyGeneration = 0;
let storyAbort = new AbortController();
let mountSignal = null;
let actionListeners = null;
let sessionState = null;
let liveUpdates = null;
let catchup = null;
let catchupFlight = null;
let historyError = '';
let working = false; // live session status — drives the calming "working" animation at the foot
let liveStatus = null; // the CLI's OWN status line while working: {verb, detail, bg} (e.g. Roosting… · 1m 57s · ↓ 6.8k tokens)
let pendingQuestion = null; // terminal-only prompt projected by the API (not part of transcript/cache)
let liveQuestions = null; // only the current live window can offer replies, never cache or earlier pages
let locateOnOpen = false;
let liveProviderIssue = null; // fresh live projection, never cached or merged into historical events
let continueAttempt = null;
const openSteps = new Set(); // Event identities survive prepending earlier history.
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
function openQuestion(ev) {
  return ev.kind === 'ask' && !ev.indent && !ev.answered && !ev.closed && !ev.cancelled && !ev.historical;
}
function needsReply(ev) {
  return openQuestion(ev) && (ev._livePending || liveQuestions?.has(askKey(ev))) && !answeredAsks.has(askKey(ev));
}

// Follow-up leaves inline narration and opens the interactive Voice Assistant.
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
export function noteComposerSend(text, { sessionId = sid, clientMessageId = null, attachments = [], previews, replyAnswers, replyToAskId } = {}) {
  if (!sid || sessionId !== sid || !panelEl?.isConnected || (!normText(text) && !attachments.length)) return null;
  const prior = clientMessageId && sendEchoes.find(e => e.clientMessageId === clientMessageId);
  if (prior) { prior.delivery = null; render(); storyToLatest(); return prior; }
  // Match the attachment-only lead and preview limit in the CLI manifest parser.
  const images = attachments.map(a => a.path.split('/').at(-1))
    .filter(name => /\.(?:png|jpe?g|gif|webp|svg|avif|bmp|heic|heif|tiff?|ico)$/i.test(name)).slice(0, 8);
  const echo = { ts: Date.now(), text: text || 'Please review the attached files/images.', state: 'pending', sessionId, generation: storyGeneration,
    images, attachments: attachments.map(({ name, path }) => ({ name, path })),
    clientMessageId, replyAnswers, replyToAskId, priorKeys: new Set(events.filter(ev => ev.kind === 'you').map(evKey)) };
  sendEchoes.push(echo);
  if (sendEchoes.length > 20) sendEchoes = sendEchoes.slice(-20);
  render(previews);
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
  if (!sid || feedSource?.private) return;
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
const READING_BLOCKS = '.story-body p, .story-body li, .story-body pre, .story-body h1, .story-body h2, .story-body h3, .story-body h4, .story-body tr, .story-body .story-chart-line, .story-body figure, .story-shot-wrap';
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
  locateOnOpen = false;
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
  if (locateOnOpen && liveQuestions) {
    locateOnOpen = false;
    locateQuestion(feed, true);
  }
  updateLatestBtn(feed);
}
function nearBottom(feed) { return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 8; }
function updateLatestBtn(feed) {
  feed?.timeline?.position();
  const btn = panelEl && panelEl.querySelector('[data-story-latest]');
  if (btn && feed) btn.hidden = nearBottom(feed); // show it only when the user is NOT already at the newest
  updateQuestionJump(feed);
}
function storyToLatest() {
  locateOnOpen = false;
  const feed = panelEl?.querySelector('.story-feed');
  if (visibleFeed(feed)) feedTop = feed.scrollTop; // explicit Latest wins over a queued scroll event
  followLatest = true; feedAnchor = null;
  restoreFeedScroll();
  persistScroll();
}

// A selection is a draft until the group is sent. Use the first empty field
// in Story order, then the submission row when all fields are ready.
function questionTarget(feed) {
  const rows = feed?.questionRows?.filter(row => needsReply(row._storyEvent)) || [];
  if (!rows.length) return null;
  const missing = rows.filter(row => row._storyEvent.askMode !== 'async' || !hasAnswer(row._storyEvent));
  const row = missing[0] || rows.find(el => el.querySelector('[data-story-async-send]'));
  if (!row) return null;
  const main = row.querySelector('.story-main');
  const target = missing.length ? main : main.querySelector('.story-answer-submit');
  return { row, main, target, count: missing.length, total: rows.length };
}

function updateQuestionJump(feed) {
  const button = panelEl?.querySelector('[data-story-questions]');
  if (!button) return;
  const item = questionTarget(feed);
  if (!item || !visibleFeed(feed)) { button.hidden = true; return; }
  const view = feed.getBoundingClientRect(), rect = item.target.getBoundingClientRect();
  // Hide the shortcut while its destination is readable, including tall choice lists.
  const above = rect.top < view.top - 2;
  button.hidden = !above && rect.top + Math.min(96, rect.height, view.height / 2) <= view.bottom;
  if (button.hidden) return;
  const label = item.count ? item.count + (item.count === 1 ? ' question' : ' questions')
    : item.total === 1 ? 'Review reply' : 'Review answers';
  const hint = (item.count ? 'Go to unanswered question' : 'Review unsent answers') + (above ? ' above' : ' below');
  const text = button.querySelector('span');
  if (text.textContent !== label) text.textContent = label;
  button.dataset.direction = above ? 'up' : 'down';
  button.title = hint + '\n' + normText(item.row._storyEvent.body).slice(0, 180);
  button.setAttribute('aria-label', label + '. ' + hint);
}

function locateQuestion(feed, automatic = false) {
  const item = questionTarget(feed);
  if (!item || !visibleFeed(feed)) return;
  const view = feed.getBoundingClientRect();
  const main = item.main.getBoundingClientRect();
  const rect = !item.count && main.height > view.height - 72 ? item.target.getBoundingClientRect() : main;
  const inset = Math.max(16, Math.min(68, (view.height - rect.height - 48) / 3));
  if (!automatic || rect.top < view.top || rect.bottom > view.bottom)
    feed.scrollTop += rect.top - view.top - inset;
  rememberFeedScroll(feed);
  // Pin this row even when it is currently at the end of a short Story.
  // Subsequent output, loaded media and reconnects should leave it in place.
  followLatest = false;
  const key = item.row.dataset.storyKey;
  const fallback = feedAnchor?.find(anchor => anchor.key !== key);
  feedAnchor = [{ key, offset: item.row.getBoundingClientRect().top - view.top }];
  if (fallback) feedAnchor.push(fallback);
  persistScroll();
  if (!automatic) item.row.focus({ preventScroll: true });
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
// v17: failed Claude calls carry their outcome in the original activity group.
export const STORY_CACHE_KEY = (id) => `aios_story17_${id}`;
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
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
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
  const asks = evs.filter(needsReply);
  const parts = [];
  if (mins) parts.push(mins >= 90 ? `${Math.round(mins / 6) / 10} hr active` : `${mins} min active`);
  if (files.size) parts.push(`${files.size} file${files.size > 1 ? 's' : ''} touched this round`);
  if (fails) parts.push(`${fails} snag${fails > 1 ? 's' : ''} this round`);
  else if (checks) parts.push(`${checks} check${checks > 1 ? 's' : ''} this round`);
  if (asks.length) parts.push(`${asks.length} question${asks.length > 1 ? 's' : ''} for you`);
  return parts.join(' · ');
}

function stepsBodyHtml(steps) {
  return `<div class="story-steps" data-story-steps>${steps.map((st) => `
      <div class="story-step">${st.failed ? '<span class="story-step-failed">Failed</span> ' : ''}${esc(st.human || '')}</div>
      ${st.cmd ? `<div class="story-cmd">$ ${esc(String(st.cmd))}</div>` : ''}
      ${st.output ? `<pre class="story-tool-output">${esc(st.output)}</pre>` : ''}`).join('')}</div>`;
}
function stepsHtml(ev) {
  const steps = ev.steps || [];
  if (!steps.length) return '';
  const open = openSteps.has(evKey(ev));
  return `
    <div class="story-steps-toggle${open ? ' open' : ''}" data-story-steps-toggle>${open ? '▾' : '▸'} ${steps.length > 1 ? steps.length + ' steps' : 'show the command'}</div>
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

const draftKey = (session, call) => `supercalm.questions.${session}.${call}`;
function questionGroup(call) {
  return events.filter(e => e.kind === 'ask' && e.askMode === 'async' && e.askId === call)
    .sort((a, b) => a.questionIndex - b.questionIndex);
}
function answerDraft(q) {
  let draft = asyncChoices.get(q.askId);
  if (!draft) {
    draft = new Map();
    try { draft = new Map(JSON.parse(sessionStorage.getItem(draftKey(sid, q.askId)) || '[]')); } catch {}
    asyncChoices.set(q.askId, draft);
  }
  if (!draft.has(q.questionId)) draft.set(q.questionId, { selected: [], text: '' });
  return draft.get(q.questionId);
}
function hasAnswer(q) {
  const answer = answerDraft(q);
  return answer.selected.length || answer.text.trim();
}
function paintAnswers(call) {
  const group = questionGroup(call);
  const count = group.filter(hasAnswer).length;
  const busy = asyncSending.has(call);
  const rows = [...panelEl.querySelectorAll('[data-question-call]')].filter(row => row.dataset.questionCall === call);
  for (const row of rows) {
    const q = group.find(q => q.questionIndex === Number(row.dataset.index));
    if (!q) continue;
    const { selected, text } = answerDraft(q);
    for (const button of row.querySelectorAll('[data-story-async-opt]')) {
      button.setAttribute('aria-pressed', selected.includes(Number(button.dataset.option)));
    }
    const field = row.querySelector('textarea');
    if (field && field.value !== text) field.value = text;
    const submit = row.querySelector('[data-story-async-send]');
    if (submit) submit.disabled = busy || count !== group.length;
    const progress = row.querySelector('[data-answer-count]');
    if (progress) progress.textContent = `${count} of ${group.length} ready`;
    row.querySelector('[role=alert]')?.remove();
  }
  asyncErrors.delete(call);
  try { sessionStorage.setItem(draftKey(sid, call), JSON.stringify([...asyncChoices.get(call)])); } catch {}
  updateQuestionJump(panelEl.querySelector('.story-feed'));
}
function asyncFields(ev) {
  const group = questionGroup(ev.askId);
  const last = group.at(-1)?.questionId === ev.questionId;
  const busy = asyncSending.has(ev.askId);
  const { selected, text } = answerDraft(ev);
  const count = group.filter(hasAnswer).length;
  const attrs = `data-call="${esc(ev.askId)}" data-question="${ev.questionIndex}" ${busy ? 'disabled' : ''}`;
  const label = group.length === 1 ? 'Send reply' : 'Send answers';
  const opts = ev.options || [];
  return `<div class="story-fields" data-question-call="${esc(ev.askId)}" data-index="${ev.questionIndex}">
    ${ev.multiSelect ? '<small>Choose any that apply</small>' : ''}
    ${opts.length ? `<div class="story-ask-opts">${opts.map((o, i) => `<button type="button" class="story-ask-opt" data-story-async-opt ${attrs} data-option="${i}" aria-pressed="${selected.includes(i)}">
      <span class="story-choice-mark${ev.multiSelect ? ' multiple' : ''}" aria-hidden="true"></span><span>${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ''}</span></button>`).join('')}</div>` : ''}
    <textarea data-story-async-text ${attrs} rows="${opts.length ? 1 : 2}" maxlength="4000" aria-label="Answer question ${ev.questionIndex + 1}" placeholder="${opts.length ? 'Or write your own answer…' : 'Write your answer…'}">${esc(text)}</textarea>
    ${last ? `<div class="story-answer-submit">
      ${group.length > 1 ? `<span data-answer-count aria-live="polite">${count} of ${group.length} ready</span>` : ''}
      <button type="button" data-story-async-send data-call="${esc(ev.askId)}" ${busy || count !== group.length ? 'disabled' : ''}>${busy ? 'Sending…' : label}</button>
    </div>${asyncErrors.has(ev.askId) ? `<div role="alert">${esc(asyncErrors.get(ev.askId))}</div>` : ''}` : ''}
  </div>`;
}

function askHtml(ev) {
  if (ev.askMode === 'async') {
    if (!needsReply(ev)) return '';
    return asyncFields(ev);
  }
  if (ev.historical) return '<div class="story-answered">From saved history · no live reply requested</div>';
  const opts = ev.options || [];
  if (ev.cancelled) return '<div class="story-answered">Question cancelled — no answer submitted</div>';
  const local = answeredAsks.get(askKey(ev));
  if (ev.answered || local != null) {
    // A blocking tool result may be the only record of the reply. Normal
    // chat replies already have their own bubble and never need a second copy.
    const w = ev.answeredWith;
    if (!w || events.some(e => e.kind === 'you' && e.ts >= ev.ts &&
      (normText(e.body) === normText(w) || normText(e.body).includes(normText(ev.body) + ': ' + normText(w))))) return '';
    return `<div class="story-answered">answered "${esc(w)}"</div>`;
  }
  if (!needsReply(ev)) return '';
  if (!opts.length) return `<form class="story-ask-reply" data-story-ask-reply data-askkey="${esc(askKey(ev))}">
    <input type="text" data-story-ask-input autocomplete="off" enterkeyhint="send" aria-label="Reply to this question" placeholder="Type your answer…" />
    <button type="submit">Reply</button>
    <span class="story-ask-error" data-story-ask-error></span>
  </form>`;
  const pi = primaryIndex(opts);
  const ak = esc(askKey(ev));
  return `<div class="story-ask-opts">${opts.map((o, j) => `
    <button class="story-ask-opt${j === pi ? ' primary' : ''}" data-story-ask-opt data-askkey="${ak}" data-label="${esc(o.label || o.spoken || o.key || '')}" data-key="${esc(o.key ?? o.label ?? '')}">${esc(o.key ? o.key + ' — ' : '')}${esc(o.label || o.spoken || '')}</button>`).join('')}</div>`;
}

// One report entry point into the same interactive Voice Assistant used by Needs You and PWA.
function listenRowHtml(ev) {
  if (feedSource?.private || ev.kind !== 'report' || !String(ev.body || ev.text || '').trim()) return '';
  return `<button type="button" class="story-listen" data-story-listen data-evkey="${esc(evKey(ev))}" title="Explain this report and ask follow-up questions">${storyIcon('listen')}Listen</button>`;
}

// A compact outcome entry point, not a second transcript. It appears only on events that can prove,
// contradict, or summarize work; opening it focuses the right-side Evidence drawer on this timestamp.
function evidenceResultHtml(ev) {
  if (ev.kind !== 'check' || ev.providerIssue) return '';
  const learned = learnedEvidence.has(Number(ev.ts) || 0);
  return `<div class="story-result-card ${ev.kind}${learned ? ' learned' : ''}" tabindex="0"
      data-story-result data-evidence-ts="${Number(ev.ts) || 0}" data-evidence-kind="${esc(ev.kind)}">
    <span class="story-result-label">${learned ? '✓ learned' : 'Check'}</span>
    <button type="button" data-story-evidence>Inspect verification</button>
    <span class="story-result-key">E</span>
  </div>`;
}

// A command failure belongs to the activity timeline. Session termination
// and provider interruptions have their own authoritative status controls.
function stepFailureHtml(ev) {
  const open = openSteps.has(evKey(ev));
  const learned = learnedEvidence.has(Number(ev.ts) || 0);
  const reason = ev.body || ev.text || ev.title || 'No diagnostic returned';
  const title = String(ev.title || '').replace(/^Failed:\s*/i, '');
  const inspect = 'Open evidence (E)';
  return `<div class="story-ev story-failure${ev.indent ? ' sub-indent' : ''}" data-kind="fail" data-story-ev="fail">
    <div class="story-main" data-story-result data-evidence-ts="${Number(ev.ts) || 0}" data-evidence-kind="fail">
      <div class="story-failure-line">
        <button type="button" class="story-failure-toggle" data-story-steps-toggle aria-expanded="${open}" title="${esc(title)}">
          <span class="story-step-failed">${storyIcon('warning', 15)}Step failed</span>
          <span class="story-body">${esc(reason)}</span>${storyIcon('next', 14)}
        </button>
        <button type="button" data-story-evidence aria-label="${inspect}" title="${inspect}">${learned ? 'Learned' : ''}${storyIcon('arrow', 15)}</button>
      </div>
      ${open ? failureDetails(ev) : ''}
    </div>
  </div>`;
}

function failureDetails(ev) {
  const title = String(ev.title || '').replace(/^Failed:\s*/i, '');
  const steps = ev.steps || [];
  const showTitle = title && title !== 'Hit a snag' && title !== steps[0]?.human && title !== (ev.body || ev.text);
  const exitInOutput = steps.some(st => /^Exit code \d+\b/.test(st.output || ''));
  return `<div class="story-failure-details">
    ${showTitle ? `<div class="story-step">${esc(title)}</div>` : ''}
    ${ev.exitCode != null && !exitInOutput ? `<span class="story-exit">Exit code ${esc(ev.exitCode)}</span>` : ''}
    ${steps.length ? stepsBodyHtml(steps) : ''}
    ${messageTools(ev)}
  </div>`;
}
let narration;
function closeNarration() {
  if (!narration) return;
  const { controller, audio, area, button, playback } = narration;
  narration = null;
  controller.abort();
  if (!playback.stopped) playback.stop();
  audio.pause();
  if (audio.src.startsWith('blob:')) URL.revokeObjectURL(audio.src);
  audio.removeAttribute('src');
  area.remove();
  button.setAttribute('aria-expanded','false');
}

// Use the same report boundary and TTS service as the assistant. Never infer a duration
// from character counts or seek to guessed word timings. Each clip has its own caption.
async function listenInline(button) {
  const same = narration?.button === button;
  closeNarration();
  if (same) return;
  const index = events.findIndex(ev => evKey(ev) === button.dataset.evkey);
  const report = events[index];
  if (!report || !sid) return;
  unlockAudio();
  const playback = newPlayback();
  const controller = new AbortController();
  const area = document.createElement('section');
  area.className = 'story-narration';
  area.innerHTML = `<div class="voice-row"><audio controls preload="metadata" hidden></audio>
    <select aria-label="Playback speed"><option value="0.75">0.75×</option><option value="1" selected>1×</option>
    <option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="2">2×</option></select></div>
    <div class="voice-stream" hidden><button type="button">Pause</button>
      <input type="range" aria-label="Seek in received audio" min="0" step="0.01" value="0">
      <span></span></div>
    <small role="status">Preparing explanation…</small><p></p>
    <button type="button" data-retry hidden>Retry</button><button type="button" data-follow>Ask a follow-up</button>`;
  const audio = area.querySelector('audio'), speed = area.querySelector('select');
  const status = area.querySelector('small'), retry = area.querySelector('[data-retry]');
  narration = {controller, audio, area, button, playback};
  playback.onStop(() => { if (narration?.playback === playback) closeNarration(); });
  button.setAttribute('aria-expanded','true');
  button.closest('.story-report-actions').after(area);
  const active = () => !controller.signal.aborted && area.isConnected;
  const fail = () => {
    if (!active()) return;
    status.textContent = 'Explanation unavailable. Try again or ask a follow-up.';
    retry.hidden = false;
  };
  speed.onchange = () => { audio.playbackRate = Number(speed.value); };
  audio.onerror = fail;
  retry.onclick = () => { closeNarration(); void listenInline(button); };
  area.querySelector('[data-follow]').onclick = () => { closeNarration(); void onListenTap(button.dataset.evkey); };
  const post = async (url, data) => {
    const response = await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),
      signal: AbortSignal.any([controller.signal,AbortSignal.timeout(60000)])});
    if (!response.ok) throw Error('Speech unavailable');
    return response;
  };
  const url = 'api/session/' + encodeURIComponent(sid) + '/voice-report';
  const request = { ts: report.ts, text: report.body || report.text, level:'brief',
    focusAfterTs: events.slice(0,index).findLast(ev => ev.kind === 'report')?.ts || 0 };
  try {
    let result;
    for (let attempt = 0; attempt < 12 && active(); attempt++) {
      result = await (await post(url,request)).json();
      if (result.status !== 'preparing') break;
      await new Promise(resolve => setTimeout(resolve, Math.min(2500,Number(result.retryAfterMs) || 750)));
    }
    if (!active()) return;
    const parts = result?.parts?.length ? result.parts : [result?.script];
    if (!parts.every(part => typeof part === 'string' && part.trim())) throw Error('No script');
    async function play(index) {
      if (!active()) return;
      area.querySelector('p').textContent = parts[index];
      status.textContent = 'Starting audio…';
      const spoken = result.language === 'zh'
        ? parts[index].replace(/(\d)\.(?=\d)/g, '$1点') : parts[index];
      const label = parts.length > 1 ? 'Part ' + (index+1) + ' of ' + parts.length : '';
      const advance = () => {
        if (!active() || index+1 >= parts.length) return false;
        play(index+1).catch(fail);
        return true;
      };
      if (globalThis.AudioContext || globalThis.webkitAudioContext) {
        const { streamReportPart } = await import('./report-player.js');
        const streamed = await streamReportPart(spoken, result.tts, area.querySelector('.voice-stream'), {
          signal: controller.signal, onStarted: () => { status.textContent = label; },
          onEnded: advance, onError: fail,
        });
        if (streamed !== false || !active()) return;
      }
      // Configured file-only providers and browsers without Web Audio.
      const response = await post('api/tts',{...result.tts,text:textForTts(spoken), response_format:'mp3'});
      const blob = await response.blob();
      if (!active()) return;
      if (audio.src.startsWith('blob:')) URL.revokeObjectURL(audio.src);
      audio.src = URL.createObjectURL(blob);
      audio.hidden = false;
      const natural = response.headers.get('x-tts-engine') === 'ming';
      speed.hidden = natural;
      audio.playbackRate = natural ? 1 : Number(speed.value);
      audio.onratechange = () => { if (natural && audio.playbackRate !== 1) audio.playbackRate = 1; };
      status.textContent = label;
      audio.onended = advance;
      try { await audio.play(); }
      catch (error) {
        if (error.name !== 'NotAllowedError') throw error;
        status.textContent = 'Press play to listen.';
      }
    }
    await play(0);
  } catch { fail(); }
}

function stopListen() {
  closeNarration();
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

// Story message tools are delegated once per mount. A selected excerpt belongs to
// a single rendered row. Never send it to another session after navigation.
const storyIcons = {
  copy: 'M9 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2ZM16 4V3a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h1',
  markdown: 'M3 5h18q1 0 1 1v12q0 1-1 1H3q-1 0-1-1V6q0-1 1-1ZM5.5 15V9l3 4 3-4v6M17 9v6l-2-2m2 2 2-2',
  quote: 'M4 5h6v7l-4 6H4l2-6H4zM14 5h6v7l-4 6h-2l2-6h-2z',
  fork: 'M6 3v12m0 0a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm2 1c0-6 10-1 10-7m0 0a3 3 0 1 1 0-6 3 3 0 0 1 0 6Z',
  resend: 'M3 10a9 9 0 1 1 1 7M3 4v6h6',
  read: 'm1.7 12.5 5 5L18 6.3m-8.4 8.3 3 2.9L23 7',
  pending: 'M4 12h.1M12 12h.1M20 12h.1',
  checking: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 8v5m0 3v.1',
  sent: 'm4 12 5 5L20 6',
  queued: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 7v5l3 2',
  checks: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM7.5 12l3 3L17 8',
  warning: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 7v6m0 4h.01',
  steps: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  terminal: 'M3 5h18v14H3zM7 9l3 3-3 3m6 0h4',
  sketch: 'M4 15 16 3l5 5L9 20l-6 1zM13 6l5 5',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  listen: 'M3 14v-2a9 9 0 0 1 18 0v2M3 13h4v7H5a2 2 0 0 1-2-2zM21 13h-4v7h2a2 2 0 0 0 2-2z',
  archive: 'M4 4h16v4H4zM5 8v12h14V8M10 12h4',
  download: 'M12 3v12m-5-5 5 5 5-5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4',
  chart: 'M4 3v17h17M8 6h6M8 11h12M8 16h9',
  table: 'M3 4h18v16H3zM3 9h18M3 14h18M10 9v11',
  expand: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  document: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6M9 16h4',
  arrow: 'M6 18 18 6M6 6h12v12',
  next: 'm9 6 6 6-6 6',
  question: 'M20.5 12a8.5 8.5 0 0 1-12 7.7L3 21l1.4-5.1A8.5 8.5 0 1 1 20.5 12ZM9.6 9.5a2.4 2.4 0 1 1 3.5 2.2Q12 12.3 12 13.6M12 16h.01',
  up: 'M12 20V4m-7 7 7-7 7 7',
};
function storyIcon(name, size = 16) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${storyIcons[name]}"/></svg>`;
}

function messageButton(action, label) {
  return `<button type="button" data-story-action="${action}" aria-label="${label}" title="${label}">${storyIcon(action)}</button>`;
}

function messageTools(ev, state) {
  const text = ev.body || ev.text;
  // Fallback rows may be shortened display previews, not the original prompt.
  const canResend = ev.kind === 'you' && !ev.replyAnswers?.length && !ev.indent && !ev._echo && (feedSource ? ev.resend === true : storySource === 'transcript')
    && (!state || state === 'read') && !ev.chips?.includes('attachments')
    && (text || ev.attachments?.length)
    && (!ev.images?.length || ev.images.every(name => ev.attachments?.some(file => file.path.split('/').at(-1) === name)));
  return `<div class="story-tools" role="group" aria-label="Message actions">
    ${text ? messageButton('copy', 'Copy plain text') + messageButton('markdown', 'Copy Markdown')
      + messageButton('quote', 'Quote in reply') + messageButton('fork', 'New session with context') : ''}
    ${canResend ? messageButton('resend', 'Send this message again') : ''}
    ${!canResend && state && state !== 'read' ? '<span class="story-resend-space" aria-hidden="true"></span>' : ''}
    <time class="story-ts">${fmtClock(ev.ts)}</time>
  </div>`;
}

function plainMessage(body) {
  const copy = body.cloneNode(true);
  copy.querySelectorAll('.story-answer-edit').forEach(el => el.remove());
  for (const line of copy.querySelectorAll('.story-reply-line')) line.after('\n');
  for (const prompt of copy.querySelectorAll('.story-reply-question')) prompt.after('\n');
  for (const index of copy.querySelectorAll('.story-question-number')) index.after('. ');
  copy.querySelectorAll('.story-code-head,.story-chart,.story-table-head,.story-video-preview,.story-imgs,.story-chips,.story-sendstate').forEach(el => el.remove());
  for (const input of copy.querySelectorAll('input[type="checkbox"]')) input.replaceWith(input.checked ? '[x]' : '[ ]');
  for (const cell of copy.querySelectorAll('tr > :not(:last-child)')) cell.after('\t');
  for (const li of copy.querySelectorAll('li')) li.prepend(li.parentElement.tagName === 'OL' ? `${Array.prototype.indexOf.call(li.parentElement.children, li) + 1}. ` : '• ');
  for (const el of copy.querySelectorAll('li,tr,blockquote,p,h1,h2,h3,h4,h5,h6,pre,br')) el.after('\n');
  return copy.textContent.replace(/\n{3,}/g, '\n\n').trim();
}

async function copyStoryText(button, text) {
  const dialog = button.closest('.story-reader');
  const notice = dialog?.querySelector('[role=status]') || button.closest('.story-panel')?.querySelector('[data-story-notice]');
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    } else {
      const field = document.createElement('textarea');
      field.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
      field.value = text;
      (dialog || document.body).append(field);
      try { field.select(); copied = document.execCommand('copy'); }
      finally { field.remove(); button.focus({ preventScroll: true }); }
    }
  } catch { /* A denied clipboard must never claim success. */ }
  if (!notice?.isConnected) return;
  notice.textContent = copied ? 'Copied' : 'Could not copy. Select the text and copy it manually.';
  clearTimeout(notice.timer);
  notice.timer = setTimeout(() => { notice.textContent = ''; }, 2200);
}

function bindStoryActions(panel, sessionId, signal) {
  const selectionTools = () => panel.querySelector('.story-selection');
  const options = { signal };
  // Removing an attachment can clamp scrollTop. If another is attached before
  // the next frame, ResizeObserver sees the original size and the queued
  // scroll looks like an upward gesture. Reconcile each visibility change
  // before the next input task, using the reader's existing anchor or tail.
  const composer = panel.closest('#session-shell')?.querySelector('#message-box');
  if (composer) {
    const visibility = new MutationObserver(changes => {
      if (panel !== panelEl || !changes.some(c => (c.oldValue !== null) !== c.target.hidden)) return;
      restoreFeedScroll();
    });
    for (const row of composer.querySelectorAll('#attachments, #composer-quote, #composer-notice')) {
      visibility.observe(row, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });
    }
    signal.addEventListener('abort', () => visibility.disconnect(), { once: true });
  }
  let selection = null;
  function closeSelection() {
    selection = null;
    const bar = selectionTools();
    if (bar) bar.hidden = true;
  }
  function revealSelection() {
    const selected = window.getSelection();
    const bar = selectionTools();
    if (!bar || !selected?.rangeCount || selected.isCollapsed || panel.hidden) return closeSelection();
    const range = selected.getRangeAt(0);
    const node = range.startContainer;
    const body = (node.nodeType === 1 ? node : node.parentElement)?.closest('.story-body');
    if (!body || !panel.contains(body) || !body.contains(range.endContainer)) return closeSelection();
    const text = selected.toString();
    if (!text.trim()) return closeSelection();
    const row = body.closest('[data-story-key]');
    if (!row) return closeSelection();
    let markdown = text;
    const raw = row._storyEvent?.body || row._storyEvent?.text || '';
    const offset = raw.indexOf(text);
    if (offset >= 0 && offset === raw.lastIndexOf(text)) {
      const before = raw.slice(0,offset), after = raw.slice(offset + text.length);
      const mark = ['**', '`', '~~','*'].find(m => before.endsWith(m) && after.startsWith(m));
      if (mark) markdown = mark + text + mark;
      if (before.endsWith('[') && after.startsWith('](') && after.includes(')')) markdown = '[' + text + after.slice(0,after.indexOf(')')+1);
    }
    selection = { row, text, markdown };
    const rect = range.getBoundingClientRect(), container = panel.getBoundingClientRect();
    bar.hidden = false;
    const x = (rect.left + rect.right - bar.offsetWidth) / 2 - container.left;
    const y = rect.top - container.top - bar.offsetHeight - 6;
    bar.style.left = `${Math.max(4, Math.min(x, container.width - bar.offsetWidth - 4))}px`;
    bar.style.top = `${Math.max(4, Math.min(y > 0 ? y : rect.bottom - container.top + 6, container.height - bar.offsetHeight - 4))}px`;
  }
  document.addEventListener('selectionchange', revealSelection, options);
  panel.addEventListener('scroll', closeSelection, { capture: true, signal });
  window.addEventListener('resize', closeSelection, options);
  window.addEventListener('aios:story-find', e => {
    if (e.detail?.sessionId === sessionId) panel.querySelector('.story-feed')?.toggleFind();
  }, options);
  panel.addEventListener('pointerdown', e => {
    if (e.target.closest('.story-selection button')) e.preventDefault();
  }, options);
  panel.addEventListener('keydown', e => {
    if (e.key === 'Escape' && selection) closeSelection();
  }, options);
  panel.addEventListener('click', e => {
    const target = e.target;
    const row = target.closest('[data-story-key]');
    if (target.closest('[data-copy-code]')) {
      const block = target.closest('.story-code');
      void copyStoryText(target, block.querySelector('code').textContent);
      return;
    }
    const expand = target.closest('[data-expand-chart]');
    if (expand) {
      const dialog = storyDialog(panel,'Chart');
      const copy = expand.closest('.story-table').cloneNode(true);
      copy.querySelector('[data-expand-chart]').remove();
      dialog.content.append(copy);
      return;
    }
    const documentButton = target.closest('[data-report-document]');
    if (documentButton) { openReport(panel,row); return; }
    const tableView = target.closest('[data-table-view]');
    if (tableView) {
      const wrapper = tableView.closest('.story-table');
      wrapper.querySelector('.story-table-scroll').hidden = tableView.dataset.tableView !== 'table';
      wrapper.querySelector('.story-chart').hidden = tableView.dataset.tableView !== 'chart';
      for (const button of wrapper.querySelectorAll('[data-table-view]')) button.setAttribute('aria-pressed', String(button === tableView));
      return;
    }
    const detail = target.closest('[data-report-action]');
    if (detail) { toggleReportDetail(row, detail); return; }
    const change = target.closest('[data-change-answer]');
    if (change) { editAnswer(row, change); return; }
    const button = target.closest('[data-story-action]');
    if (!button) {
      if (row && !selection && !target.closest('button,a,summary,input,video,select,textarea,[tabindex]:not([data-story-key])')) row.focus({ preventScroll: true });
      return;
    }
    const selected = selection && (button.closest('.story-selection') || selection.row === row) ? selection : null;
    const source = selected?.row || row;
    if (!source || !panel.contains(source) || !source._storyEvent) return;
    const ev = source._storyEvent;
    const text = selected?.text || ev.body || ev.text || '';
    const action = button.dataset.storyAction;
    if (action === 'copy' || action === 'markdown') {
      const plain = !selected && action === 'copy' && (ev.replyAnswers?.length || ['report', 'note'].includes(ev.kind) || source.querySelector('.story-quoted'));
      void copyStoryText(button, plain ? plainMessage(source.querySelector('.story-body')) : selected && action === 'markdown' ? selected.markdown : text);
    } else {
      const detail = { sessionId, action, text, author: ev.kind === 'you' && !ev.indent ? 'You' : (ev.author || ev._author || panel.dataset.agent || 'Agent'),
        question: source._storyQuestion || '', ts: ev.ts, attachments: action === 'resend' ? ev.attachments || [] : [] };
      window.dispatchEvent(new CustomEvent('aios:story-action', { detail }));
    }
    closeSelection();
  }, options);
}

function decorateMarkdown(row, text) {
  const body = row.querySelector('.story-body.md');
  if (!body) return;
  // Use the already parsed Markdown DOM. This preserves file destinations and
  // lets selections, search, and the source copy all operate on the same row.
  const blocks = body.querySelectorAll('pre > code');
  const languages = [];
  let inFence = false;
  if (blocks.length) for (const match of text.matchAll(/^(?:[ \t]*> ?)*```([^\s`]*)/gm)) {
    if (!inFence) languages.push(match[1].slice(0, 30));
    inFence = !inFence;
  }
  blocks.forEach((code, i) => {
    const pre = code.parentElement;
    const language = languages[i] || '';
    const wrapper = document.createElement('section');
    wrapper.className = 'story-code';
    wrapper.innerHTML = `<div class="story-code-head"><span>${esc(language || 'Code')}</span>
      <button type="button" data-copy-code title="Copy code">${storyIcon('copy', 14)}Copy</button></div>`;
    pre.replaceWith(wrapper);
    wrapper.append(pre);
    code.innerHTML = markdownCodeHtml(code.textContent, language);
  });
  for (const table of body.querySelectorAll('table')) {
    const wrapper = document.createElement('div');
    wrapper.className = 'story-table';
    const scroll = document.createElement('div');
    scroll.className = 'story-table-scroll';
    table.replaceWith(wrapper);
    wrapper.append(scroll);
    scroll.append(table);
    if (table.rows[0]?.cells.length !== 2 || table.rows.length > 21 || table.querySelector('a,code')) continue;
    const rows = Array.from(table.rows).slice(1);
    if (rows.some(row => row.cells.length !== 2)) continue;
    const values = markdownChartValues(rows.map(r => r.cells[1].textContent));
    if (!values) continue;
    const suffix = rows[0].cells[1].textContent.trim().match(/[%a-z]+$/i)?.[0] || '';
    const unit = ({s:'Seconds',ms:'Milliseconds',min:'Minutes',h:'Hours','%':'Percent'})[suffix] || suffix;
    const peak = Math.max(suffix === '%' ? 100 : 0, ...values);
    const base = 10 ** Math.floor(Math.log10(peak / 5));
    const tick = [1,2,2.5,5,10].map(v => v * base).find(v => v*5 >= peak) || peak/5;
    const title = esc(table.rows[0].cells[1].textContent.trim() || table.rows[0].cells[0].textContent);
    const chart = rows.map((r, i) => `<div class="story-chart-line"><span>${esc(r.cells[0].textContent)}</span>
      <span class="story-chart-track"><i style="width:${20 * values[i] / tick}%"></i></span>
      <b>${esc(r.cells[1].textContent)}</b></div>`).join('');
    const ticks = Array.from({length:6},(_,i) => '<span>'+Number((tick*i).toPrecision(6))+'</span>').join('');
    wrapper.insertAdjacentHTML('afterbegin', `<div class="story-table-head"><strong>${title}</strong><small>${esc(unit)}</small>
      <button type="button" aria-label="Show bar chart" data-table-view="chart" aria-pressed="true">${storyIcon('chart',15)}</button>
      <button type="button" aria-label="Show table" data-table-view="table" aria-pressed="false">${storyIcon('table',15)}</button>
      <button type="button" aria-label="Expand chart" data-expand-chart>${storyIcon('expand',15)}</button></div>
      <div class="story-chart" role="group" aria-label="${title}">${chart}<div class="story-ticks">${ticks}</div></div>`);
    scroll.hidden = true;
  }
  if ([...blocks].some(code => code.textContent.trim())) {
    row.querySelector('.story-report-actions [data-story-listen]')?.insertAdjacentHTML('beforebegin', reportAction('code', 'Key code'));
  }
}

function storyDialog(panel,title) {
  return createPreview(title, { parent: panel, className: 'story-reader', signal: actionListeners?.signal });
}

function openReport(panel,row) {
  const { content, actions } = storyDialog(panel,'Report');
  const text = row._storyEvent.body || row._storyEvent.text;
  actions.innerHTML = '<button type="button" aria-pressed="false" data-source>Source</button><button type="button" data-copy-report>Copy Markdown</button>';
  const nav = document.createElement('nav');
  const doc = row.querySelector('.story-body').cloneNode(true);
  const source = document.createElement('pre');
  source.textContent = text;
  source.hidden = true;
  for (const heading of doc.querySelectorAll('h1,h2,h3')) {
    const link = document.createElement('button');
    link.textContent = heading.textContent;
    link.onclick = () => heading.scrollIntoView({block:'start'});
    nav.append(link);
  }
  doc.querySelectorAll('[data-expand-chart],video').forEach(el => el.remove());
  content.append(nav,doc,source);
  actions.querySelector('[data-source]').onclick = e => {
    doc.hidden = nav.hidden = !doc.hidden;
    source.hidden = !doc.hidden;
    e.target.textContent = doc.hidden ? 'Rendered' : 'Source';
    e.target.setAttribute('aria-pressed', String(doc.hidden));
    content.scrollTop = 0;
  };
  actions.querySelector('[data-copy-report]').onclick = e => copyStoryText(e.target,text);
  const zip = row.querySelector('.story-export');
  if (zip) content.append(zip.cloneNode(true));
}

function reportAction(key, label) {
  return `<button type="button" data-report-action="${key}" aria-expanded="false">${storyIcon(key)}${label}${storyIcon('next', 13)}</button>`;
}

function toggleReportDetail(row, button) {
  const details = row.querySelector('.story-report-details');
  const show = button.getAttribute('aria-expanded') !== 'true';
  for (const btn of row.querySelectorAll('[data-report-action]')) btn.setAttribute('aria-expanded', String(show && btn === button));
  details.replaceChildren();
  if (!show) return;
  if (button.dataset.reportAction === 'code') {
    // Copy on demand, never on each streaming tick.
    for (const code of row.querySelectorAll('.story-body .story-code')) details.append(code.cloneNode(true));
    return;
  }
  details.innerHTML = row._storyEvent._checks.map(check => `<section><strong>${esc(check.title || 'Code check')}</strong>
    ${check.body ? `<p>${esc(check.body)}</p>` : ''}
    ${stepsBodyHtml(check.steps || [])}</section>`).join('');
}

// Use the original transcript, including checks hidden from the calm feed.
// Command invocation alone cannot prove that a test passed.
function withReportChecks(source) {
  let checks = [];
  return source.map(event => {
    const ev = { ...event };
    if (event.indent) return ev;
    if (event.kind === 'you') checks = [];
    if (event.kind === 'check' || event.kind === 'fail') checks.push(event);
    if (event.kind === 'report') {
      if (checks.length) ev._checks = checks;
      checks = [];
    }
    return ev;
  });
}

function operatorText(text, linkHref) {
  const quoted = text.match(/^> \*\*([\p{L}\p{N} ._-]{1,60})\*\*\n((?:>[^\n]*\n)+)\n([\s\S]*)$/u);
  if (!quoted) return renderLinkedText(text, { linkHref });
  const excerpt = quoted[2].slice(0, -1).replace(/^> ?/gm, '');
  return `<blockquote class="story-quoted">${storyIcon('quote')}<span><strong>${esc(quoted[1])}</strong> ${esc(excerpt)}</span></blockquote>${renderLinkedText(quoted[3], { linkHref })}`;
}

function answerNumber(answers, index) {
  return Number(answers[index].number) || (answers.length > 1 ? index + 1 : 0);
}

function answerHtml(ev, linkHref) {
  return ev.replyAnswers.map(({ question, answer, updated }, index) => {
    const n = answerNumber(ev.replyAnswers, index);
    const label = n ? `Change answer ${n}` : 'Change answer';
    const edit = question && !ev.indent && !feedSource
      ? `<button type="button" data-change-answer="${index}" aria-label="${label}" title="${label}">${storyIcon('sketch', 15)}</button>` : '';
    return `<div class="story-reply-line">${n ? `<span class="story-question-number">${n}</span>` : ''}` +
      (question ? `<span class="story-reply-question">${updated ? '<strong>Updated</strong> ' : ''}${esc(question)}</span>` : '') +
      `${edit}<span class="story-reply-answer">${operatorText(answer, linkHref)}</span></div>`;
  }).join('');
}

// Edit one answer in place. The original /answers receipt is immutable, and
// neither the session composer's draft nor its attachments belong to this send.
function editAnswer(row, button) {
  const ev = row?._storyEvent, index = Number(button.dataset.changeAnswer);
  const pair = ev?.replyAnswers?.[index];
  if (!pair?.question || button.hidden) return;
  const number = answerNumber(ev.replyAnswers, index);
  const line = button.closest('.story-reply-line');
  const original = line.querySelector('.story-reply-answer');
  const form = document.createElement('form');
  form.className = 'story-fields story-answer-edit';
  form.innerHTML = `<textarea rows="2" maxlength="4000" aria-label="Revised answer"></textarea>
    <div class="story-answer-submit"><button type="button">Cancel</button><button type="submit" disabled>Send update</button></div>
    <div role="alert" hidden></div>`;
  const field = form.querySelector('textarea'), error = form.querySelector('[role=alert]');
  const [cancel, send] = form.querySelectorAll('button');
  const sessionId = sid, generation = storyGeneration;
  const current = () => sid === sessionId && storyGeneration === generation;
  let attempt;
  field.value = pair.answer;
  field.oninput = () => {
    send.disabled = !field.value.trim() || field.value.trim() === pair.answer;
    error.hidden = true;
  };
  const close = () => {
    form.remove();
    original.hidden = button.hidden = false;
    button.focus({ preventScroll: true });
  };
  cancel.onclick = close;
  form.onkeydown = e => {
    if (e.key === 'Escape' && !e.isComposing && !cancel.disabled) { e.preventDefault(); close(); }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (!current() || send.disabled) return;
    const answer = field.value.trim();
    const text = `> **Question${number ? ' ' + number : ''}**\n> ${pair.question.replace(/\r?\n/g, '\n> ')}\n\nUpdated answer: ${answer}`;
    if (attempt?.text !== text) attempt = { text, clientMessageId: 'question-update-' + randomClientId(),
      prior: new Set(events.filter(e => e.kind === 'you').map(evKey)) };
    const { clientMessageId } = attempt;
    send.disabled = cancel.disabled = field.readOnly = true;
    send.textContent = 'Sending…';
    error.hidden = true;
    try {
      const receipt = await api(`api/session/${encodeURIComponent(sessionId)}/input`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(65000),
        body: JSON.stringify({ text, source: 'text', client_message_id: clientMessageId }),
      });
      if (!current()) return;
      if (!receipt.ok) throw new Error('Delivery was not confirmed. Try again.');
      close();
      showAnswerReceipt({ ...receipt, clientMessageId, text, replyAnswers: [
        { question: pair.question, answer, updated: true, ...(number ? { number } : {}) },
      ] }, e => !attempt.prior.has(evKey(e)));
    } catch (err) {
      if (!current()) return;
      error.textContent = err.message || 'Could not send the update. Try again.';
      error.hidden = false;
      send.textContent = 'Send update';
      send.disabled = cancel.disabled = field.readOnly = false;
    }
  };
  original.hidden = button.hidden = true;
  line.append(form);
  field.focus({ preventScroll: true });
  field.select();
  form.scrollIntoView({ block: 'nearest' });
}

const codexMark = '<svg aria-hidden="true" class="codexIcon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m10 2.5-6.5 4Q2 7.5 2 9v6q0 1.5 1.5 2.5l6.5 4q2 1 4 0l6.5-4Q22 16.5 22 15V9q0-1.5-1.5-2.5l-6.5-4q-2-1-4 0Z"/><path d="m7.2 9 3.2 3-3.2 3M13 15h4"/></svg>';

// Six open strokes meet the next arc and form the inner hexagon. Keep a
// little extra space between strands so the weave stays legible at 20px.
export const chatgptMark = `<svg aria-hidden="true" class="chatgpt-mark" width="20" height="20" viewBox="0 0 24 24"
  fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  ${[0,60,120,180,240,300].map(angle => `<path transform="rotate(${angle} 12 12)" d="M12 15.2 6.46 12V7.2a5.6 5.6 0 0 1 10.26-3.12"/>`).join('')}
</svg>`;

// Ordinary files and versioned workspace artifacts share the same affordances.
// Only a local adapter may handle an artifact ID. Never accept markup or URLs from it.
function storyFileCards(files, fileHref, artifact) {
  const cards = [...files].map(path => {
    const name = path.split('/').at(-1);
    const ext = name.split('.').at(-1).toUpperCase();
    const type = /^(MD|MARKDOWN)$/.test(ext) ? 'Markdown' : ext;
    const icon = ext === 'ZIP' ? 'archive' : /^(JSON|HTML?|XML|CSS|JS)$/.test(ext) ? 'code' : 'document';
    return {name, type, icon, path};
  });
  if (feedSource?.open && artifact) cards.push(artifact);
  return cards.length ? `<div class="story-files">${cards.map(({name, type, icon, path, id, current}) => {
    const tag = path ? 'a' : 'button';
    const view = path ? `href="${esc(fileHref(path))}" target="_blank" rel="noopener noreferrer"`
      : `type="button" data-open-artifact="${esc(id)}" aria-current="${!!current}"`;
    const save = path ? `href="${esc(fileHref(path, true))}" download` : `type="button" data-save-artifact="${esc(id)}"`;
    return `<div class="story-file">
      <${tag} class="story-file-view" ${view} title="${esc(path || name)}" aria-label="Preview ${esc(name)}">
        ${storyIcon(icon, 20)}<span><strong>${esc(name)}</strong><small>${esc(type)}</small></span></${tag}>
      <${tag} class="story-file-save" ${save} title="Download ${esc(name)}" aria-label="Download ${esc(name)}">${storyIcon('download', 18)}</${tag}>
    </div>`;
  }).join('')}</div>` : '';
}

function eventHtml(ev, previewVideo = false) {
  if (ev.kind === 'fail' && !ev.providerIssue) return stepFailureHtml(ev);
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
      return `<img class="story-shot" data-story-shot width="132" height="82" loading="${ev._echo ? 'eager' : 'lazy'}" src="api/session/${sid}/attachment/${encodeURIComponent(f)}" alt="${esc(label)}" title="${esc(label)}" />`;
    }).join('')}</div>`
    : '';
  const linkedUploads = new Set();
  const files = new Set();
  const fileHref = (path, download) => sessionFileHref(sid, path, download);
  const linkHref = (href, { explicit, label, sandbox }) => {
    const file = sessionFileLink(href, sid);
    if (!file && !isFileReference(href)) return href;
    if (feedSource) return null;
    const path = file?.path ?? localFilePath(href);
    const matches = (ev.attachments || []).filter(a => a.path === path || !file && a.name === path.replace(/^\.\//, ''));
    const upload = matches.length === 1 ? matches[0] : null;
    if (upload) linkedUploads.add(upload.path);
    const destination = upload?.path || path;
    if (videoPaths && videoPaths.size < 3 && STORY_VIDEO_EXT_RX.test(destination)) {
      videoPaths.add(destination);
    }
    // Avoid turning incidental mentions of source files in prose into cards.
    const linkedOutput = (explicit || sandbox || /\/(?:session-artifacts|artifacts)\//.test(destination))
      && /\.[a-z0-9]{1,10}$/i.test(destination);
    if (rich && (file ? !destination.endsWith('/') : linkedOutput)) {
      files.add(destination);
      if (explicit && /^(?:<strong>)?\s*(?:下载|下載|download\b)/i.test(label)) return { download: fileHref(destination, true) };
    }
    if (file?.download) return { download: fileHref(destination, true) };
    return fileHref(destination);
  };
  const linkedBody = feedSource?.renderBody?.(ev) ?? (ev.kind === 'you' && ev.replyAnswers?.length
    ? answerHtml(ev, linkHref)
    : rich ? renderMarkdown(bodyText, { linkHref })
    : ev.kind === 'you' ? operatorText(bodyText, linkHref) : renderLinkedText(bodyText, { linkHref }));
  const exportLink = !feedSource?.private && ev.kind === 'report' && ev.ts && bodyText
    ? `<div class="story-export"><a download href="api/session/${encodeURIComponent(sid)}/report.zip?ts=${encodeURIComponent(ev.ts)}&amp;key=${encodeURIComponent(ev.reportKey || '')}" aria-label="Download ZIP" title="Download the report and linked local files">${storyIcon('download')}Download ZIP</a></div>` : '';
  const videosHtml = videoPaths ? storyVideoPreviews(videoPaths) : '';
  // Files not already linked in the operator's text remain accessible, including
  // names with spaces. Images retain their existing inline previews.
  const uploads = (ev.attachments || []).filter(a => !linkedUploads.has(a.path)
    && !(ev.images || []).includes(a.path.split('/').pop()));
  const uploadsHtml = uploads.length ? `<div class="story-chips">${uploads.map(a =>
    `<a href="${esc(fileHref(a.path))}" target="_blank" rel="noopener noreferrer">${esc(a.name)}</a>`).join(' ')}</div>` : '';
  const body = (bodyText || imgsHtml || uploadsHtml)
    ? `<div class="story-body${rich ? ' md' : ''}">${linkedBody}${imgsHtml}${uploadsHtml}${videosHtml}</div>` : '';
  const authorMark = feedSource?.icon === 'chatgpt'
    ? chatgptMark
    : /^codex\b/i.test(ev._author) ? codexMark : storyIcon(feedSource?.icon || 'code', 18);
  const heading = ev._author ? `<div class="story-author">${authorMark}${esc(ev._author)}</div>` : '';
  const asyncAsk = isAsk && ev.askMode === 'async';
  const groupSize = asyncAsk ? questionGroup(ev.askId).length : 0;
  const live = needsReply(ev);
  const head = asyncAsk ? `${!ev.questionIndex && live ? `<div class="story-question-label">${groupSize > 1 ? groupSize + ' questions' : 'Question'}</div>` : ''}
    ${ev.title?.includes(' — ') ? `<div class="story-question-topic">${esc(ev.title.split(' — ').slice(1).join(' — '))}</div>` : ''}`
    : untitled || (ev.kind === 'report' && !ev.title)
    ? heading
    : `<div class="story-title-row" data-story-title-row>
        <span class="story-title">${esc(ev.title || ev.kind)}</span>
        ${ev.meta ? `<span class="story-meta${metaCls}">${esc(ev.meta)}</span>` : ''}
      </div>`;
  // Delivery survives refresh and device changes; only a consumed native turn may claim Read.
  const sendState = ev.kind !== 'you' ? null : (ev.delivery || (ev._echo ? (ev._delivery || 'pending') : (readMarks.has(evKey(ev)) ? 'read' : null)));
  const sendLabel = { pending: 'Sending…', checking: 'Checking delivery…', sent: 'Sent · awaiting agent', queued: 'Queued · awaiting agent', read: 'Read by the system' };
  const stateChip = Object.hasOwn(sendLabel, sendState)
    ? `<span class="story-sendstate ${sendState}" data-story-sendstate="${sendState}" role="img" aria-label="${sendLabel[sendState]}" title="${sendLabel[sendState]}">${storyIcon(sendState, 18)}</span>` : '';
  // A command is evidence of work, never proof of passing. Count only explicit result summaries.
  const results = (ev._checks || []).flatMap(check => [check.body, ...(check.steps || []).map(st => st.output)])
    .filter(Boolean).join('\n');
  const summaries = [...results.matchAll(/^(?:Tests:\s*)?(\d+) (?:tests? |checks? )?passed(?: in [\d.]+s)?[.!]?$/gim)];
  const hasFailure = ev._checks?.some(check => check.kind === 'fail' || check.error || check.failed ||
    check.steps?.some(step => step.failed || step.error || Number(step.exitCode) > 0));
  const passed = !hasFailure && summaries.length === 1 && !/\b[1-9]\d* (?:failed|errors?)|^FAIL\b/im.test(results) ? Number(summaries[0][1]) : 0;
  const proof = passed ? passed + (passed === 1 ? ' check passed' : ' checks passed') : 'Checks';
  const report = ev.kind === 'report' && bodyText ? `<div class="story-report-actions">
    ${ev._checks?.length ? reportAction('checks', proof) : ''}
    ${listenRowHtml(ev)}
    <button type="button" data-report-document aria-label="Open report reader" title="Open report reader">${storyIcon('document')}<span>Reader</span></button>
    ${exportLink}
  </div><div class="story-report-details"></div>` : '';
  const inner = `
    ${asyncAsk && live ? '' : messageTools(ev, sendState)}
    ${head}
    ${groupSize > 1 ? `<div class="story-question-line"><span class="story-question-number">${ev.questionIndex + 1}</span>${body}</div>` : body}
    ${storyFileCards(files, fileHref, ev.artifact)}
    ${stateChip}
    ${report}
    ${evidenceResultHtml(ev)}
    ${ev.kind === 'plan' ? planHtml(ev) : ''}
    ${(ev.chips || []).length ? `<div class="story-chips">${ev.chips.map((c) => `<span class="story-chip">${esc(c)}</span>`).join('')}</div>` : ''}
    ${shot ? `<div class="story-shot-wrap"><img class="story-shot" data-story-shot src="${esc(shot)}" alt="screenshot" loading="lazy" decoding="async" /><span class="story-shot-cap">screenshot.png · click to enlarge</span></div>` : ''}
    ${stepsHtml(ev)}
    ${isAsk ? askHtml(ev) : ''}`;
  return `
    <div class="story-ev${asyncAsk && live && ev.questionIndex < groupSize - 1 ? ' story-question-continues' : ''}${ev.indent ? ' sub-indent' : ''}" tabindex="0" data-story-ev="${esc(ev.kind)}" data-kind="${esc(ev.kind)}">
      <div class="story-icon" style="color:${color};border-color:${color}44;background:${color}14">${GLYPH[ev.kind] || '·'}</div>
      <div class="story-main">
        ${inner}
      </div>
    </div>`;
}

// The calming foot-of-story working indicator. When the CLI exposes its own live status line (claude
// "Roosting… (1m 57s · ↓ 6.8k tokens)", codex "Working (10s) · 5 background terminals running") show THAT,
// styled to the story: gerund in sans, the elapsed/tokens detail as a mono chip, background count as a chip.
function renderWorking() {
  if (sessionState === 'error') return `<div class="story-session-error" role="alert">The session stopped with an error. <button type="button" data-story-terminal>Open terminal</button></div>`;
  if (sessionState === 'exited') return '<div class="story-session-ended">Session stopped</div>';
  if (!working && sessionState !== 'starting') return '';
  const dots = '<span aria-hidden="true" class="story-working-dots"><i></i><i></i><i></i></span>';
  const ls = liveStatus || {};
  const detail = ls.detail ? `<span class="story-working-detail" aria-live="off">${esc(ls.detail)}</span>` : '';
  const bg = ls.bg ? `<span class="story-working-bg">${esc(ls.bg)}</span>` : '';
  if (feedSource) return `<div class="story-working" data-story-working>${dots}<span class="story-working-verb">${esc(ls.verb || 'Working…')}</span>${detail}${feedSource.cancel ? '<button type="button" data-cancel>Cancel</button>' : ''}</div>`;
  const indicator = ls.backgroundOnly ? storyIcon('terminal', 15) : dots;
  const interrupt = working && !ls.backgroundOnly && /^(Codex|Claude)/i.test(panelEl?.dataset.agent || '') ?
    '<button type="button" data-interrupt aria-label="Interrupt current reply" title="Interrupt current reply">□</button>' : '';
  return `<div class="story-working" data-story-working><button type="button" data-story-terminal title="Open background terminal">${indicator}<span class="story-working-verb">${esc(ls.verb || (working ? 'Working…' : 'Starting…'))}</span>${detail}${bg}${storyIcon('next',13)}</button>${interrupt}</div>`;
}

// Blocking Codex and Claude menus can return structured results without a
// native user turn. Prefer the matching input receipt, otherwise display the
// tool's answers together. Never promote inferred, partial-text or cancelled results.
function withToolReplies(source) {
  const groups = new Map();
  for (const e of source) {
    if (e.kind !== 'ask' || !e.askId || e.indent || e.askMode === 'async') continue;
    if (!groups.has(e.askId)) groups.set(e.askId, []);
    groups.get(e.askId).push(e);
  }
  if (!groups.size) return source;
  const replace = new Map();
  for (const group of groups.values()) {
    const answered = group.filter(q => q.answeredAt != null && q.answeredWith && q.body && !q.cancelled);
    if (!answered.length) continue;
    const replyAnswers = answered.map(q => ({ id: q.questionId, question: q.body, answer: q.answeredWith,
      ...(group.length > 1 ? { number: q.questionIndex + 1 } : {}) }));
    const body = replyAnswers.map(a => `${a.question}: ${a.answer}`).join('\n');
    const ts = Math.max(...answered.map(q => q.answeredAt));
    const matches = source.filter(e => e.kind === 'you' && !e.indent && !e.replyAnswers && !replace.has(e)
      && e.ts >= group[0].ts && e.ts <= ts + 5000 && !e.attachments?.length && !e.images?.length &&
      (normText(e.body) === normText(body) || (e.inputMessageId && answered.length === 1 && normText(e.body) === normText(answered[0].answeredWith))));
    const receipt = matches.length === 1 ? matches[0] : null;
    for (const q of answered) replace.set(q, null);
    replace.set(receipt || answered[0], { ...(receipt || { kind: 'you', ts }), body, replyAnswers, replyToAskId: group[0].askId });
  }
  return source.map(e => replace.has(e) ? replace.get(e) : e).filter(Boolean);
}

function calmEvents(source) {
  source = withToolReplies(source);
  const out = [];
  // Hide the standalone ask only while its complete paired reply is visible.
  // The matching call can be on a different history page.
  const paired = new Set(source.filter(e => e.kind === 'you' && !e.indent && e.replyToAskId &&
    e.replyAnswers?.length && e.replyAnswers.every(a => a.question)).map(e => e.replyToAskId));
  for (let i = 0; i < source.length; i++) {
    const original = source[i];
    if (original.kind === 'ask' && original.askMode === 'async' && !original.indent && paired.has(original.askId)) continue;
    if (!showFull && original.kind === 'work' && !original.shot && !original.shotRef && !original.body && !original.text &&
        ['Worked in the terminal','Looked around the project history','Read through the code','Checked the database','Ran the project tooling'].includes(original.title)) {
      // The parser's filler isn't a message. Keep its actual commands in the activity disclosure.
      if (original.steps?.length || original.chips?.length) out.push({ ...original, kind: 'activity', title: original.steps?.[0]?.human || 'Terminal commands' });
      continue;
    }
    // An unrelated check or a report mentioning "passed" cannot settle a failure.
    // Keep the original evidence and its inspector reachable in the transcript.
    const ev = { ...original };
    if (ev.kind === 'fail') {
      const clean = String(ev.body || ev.text || '')
        .replace(/(?:^|\n)\s*(?:Chunk ID|Process exited with code|Final output|Wall time):[^\n]*/gi, '')
        .replace(/\n{3,}/g, '\n\n').trim();
      if (Object.hasOwn(ev, 'body')) ev.body = clean;
      else ev.text = clean;
    }
    out.push(ev);
  }
  return out;
}

// Keep the actual keyed rows for Find, copy, evidence and incremental updates.
// Never fold a question, a failure or a pending approval into a work summary.
function groupActivity(feed) {
  let group = [];
  const flush = () => {
    if (!group.length) return;
    const first = group[0];
    let toggle = first.querySelector(':scope > .story-activity');
    if (!toggle) {
      toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'story-activity';
      toggle.setAttribute('aria-expanded','false');
      first.prepend(toggle);
    }
    const count = group.reduce((n,row) => n + (row._storyEvent.steps?.length || 1),0);
    const last = group.at(-1);
    const pending = working && !last.nextElementSibling?._storyEvent;
    const failed = group.some(row => row._storyEvent.steps?.some(st => st.failed));
    const complete = !pending && !failed;
    const label = count + (count === 1 ? ' step' : ' steps') + (complete ? ' completed' : '');
    if (toggle.textContent !== label) toggle.innerHTML = storyIcon(complete ? 'checks' : 'steps',14) + label + storyIcon('next',13);
    const members = group;
    function expand(open) {
      toggle.setAttribute('aria-expanded',String(open));
      for (const row of members) {
        row._activityToggle = toggle;
        row.hidden = !open && row !== first;
        row.classList.toggle('folded-activity',!open && row === first);
      }
    }
    toggle.onclick = () => expand(toggle.getAttribute('aria-expanded') !== 'true');
    expand(toggle.getAttribute('aria-expanded') === 'true');
    group = [];
  };
  for (const row of feed.children) {
    const ev = row._storyEvent;
    if (ev?.kind === 'note' && !ev.indent) continue;
    if (!ev || ev.indent || ev.pending || ev.error || ev.failed || ev.approval || ev.providerIssue ||
        ev.shot || ev.shotRef || ev.images?.length || ev.attachments?.length ||
        !['work','web','check','edit','activity'].includes(ev.kind)) { flush(); continue; }
    if (group.length) row.querySelector(':scope > .story-activity')?.remove();
    group.push(row);
  }
  flush();
}

function feedList() {
  const pending = sendEchoes.filter(e => e.state === 'pending');
  const stored = new Map(pending.filter(e => e.matchedKey).map(e => [e.matchedKey, e]));
  const pend = pending.filter(e => !e.matchedKey).map(e => ({ kind: 'you', ts: e.acceptedAt || e.ts, body: e.text,
    clientMessageId: e.clientMessageId, replyAnswers: e.replyAnswers, replyToAskId: e.replyToAskId,
    images: e.images, attachments: e.attachments, _echo: true, _delivery: e.delivery }));
  const latest = events.findLast(ev => ev.kind !== 'gap' && ev.kind !== 'sys');
  const base = withReportChecks(events).map(ev => {
    const echo = stored.get(evKey(ev));
    if (!echo) return ev;
    // A fallback can contain a clipped text preview while the full input is in flight.
    return { ...ev, body: echo.text, clientMessageId: echo.clientMessageId || ev.clientMessageId,
      replyAnswers: ev.replyAnswers || echo.replyAnswers, replyToAskId: ev.replyToAskId || echo.replyToAskId,
      images: echo.images.length ? echo.images : ev.images,
      attachments: echo.attachments.length ? echo.attachments : ev.attachments,
      _echo: true, _delivery: echo.delivery };
  }).filter(ev =>
    !(liveProviderIssue && latest && evKey(ev) === evKey(latest) && !ev.indent && ev.providerIssue?.code === liveProviderIssue.code));
  const liveAsk = pendingQuestion ? [{
    kind: 'ask', title: 'Needs your answer', ts: pendingQuestion.ts,
    body: pendingQuestion.body, options: pendingQuestion.options || [], _livePending: true,
  }] : [];
  return calmEvents((pend.length || liveAsk.length) ? [...base, ...pend, ...liveAsk].sort((a, b) => (a.ts || 0) - (b.ts || 0)) : base);
}

// Search the loaded, rendered events, without filtering rows out of the scroll anchor, loading
// history, or re-parsing agent Markdown. The same key stays selected across live row replacements.
function installStoryFind(panel, feed) {
  const bar = panel.querySelector('.story-find');
  const toggle = document.getElementById('story-find');
  toggle?.setAttribute('aria-expanded', 'false');
  toggle?.setAttribute('aria-controls', bar.id);
  const input = bar.querySelector('input'), kind = bar.querySelector('select');
  let selectedKey = null;
  const refresh = (step = 0, reveal = false) => {
    if (bar.hidden) return;
    const query = input.value.trim().toLowerCase();
    const matches = [];
    for (const row of feed.querySelectorAll('[data-story-key]')) {
      row.classList.remove('story-match');
      if (!query && !kind.value) continue;
      if (kind.value === 'artifact' ? !row._storyEvent?.artifact
          : kind.value === 'evidence' ? !['edit', 'check', 'fail', 'ship'].includes(row.dataset.kind)
          : kind.value && row.dataset.kind !== kind.value) continue;
      if (!query || row.textContent.toLowerCase().includes(query) ||
          (row.dataset.kind === 'fail' && row._storyEvent?.title?.toLowerCase().includes(query))) matches.push(row);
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
      if (row._activityToggle?.getAttribute('aria-expanded') === 'false') row._activityToggle.click();
      if (query && !row.textContent.toLowerCase().includes(query)) row.querySelector('.story-failure-toggle[aria-expanded="false"]')?.click();
      feed.scrollTop += row.getBoundingClientRect().top - feed.getBoundingClientRect().top - 12;
      rememberFeedScroll(feed); // record synchronously: a Find jump must not trigger infinite paging
    }
  };
  let opener = null;
  function setOpen(open) {
    if (open) opener = document.activeElement;
    bar.hidden = !open;
    toggle?.setAttribute('aria-expanded', String(open));
    restoreFeedScroll();
    if (open) { input.focus(); input.select(); refresh(0, true); }
    else { feed.querySelector('.story-match')?.classList.remove('story-match'); (opener?.isConnected ? opener : toggle)?.focus(); }
  }
  feed.toggleFind = () => setOpen(bar.hidden);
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

// The composer revokes its blob URLs on acknowledgement. Keep just a thumbnail
// in the DOM until the durable image loads, without persisting local bytes in Story.
function showLocalThumbnail(img, preview) {
  if (!preview?.naturalWidth) return;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 264;
    canvas.height = 164;
    const scale = Math.max(canvas.width / preview.naturalWidth, canvas.height / preview.naturalHeight);
    const w = preview.naturalWidth * scale, h = preview.naturalHeight * scale;
    canvas.getContext('2d').drawImage(preview, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    img.style.backgroundImage = 'url(' + canvas.toDataURL() + ')';
    img.onload = () => { img.style.backgroundImage = ''; };
  } catch { /* An undecodable or restricted preview still has the server image. */ }
}

// Leave the message, selection and decoded images mounted while receipts change.
function sameUserContent(a, b) {
  const content = ev => [ev.body || ev.text, ev.images || [], ev.attachments?.map(f => [f.path, f.name]) || [],
    ev.chips, ev.shot, ev.shotRef, ev.steps, ev.replyAnswers, !!ev.indent];
  return a?.kind === 'you' && b.kind === 'you' && JSON.stringify(content(a)) === JSON.stringify(content(b));
}

function updateReceipt(row, next) {
  const prior = row.querySelector('.story-sendstate');
  const state = next.querySelector('.story-sendstate');
  if (!state) prior?.remove();
  else if (prior) prior.replaceWith(state);
  else row.querySelector('.story-main').append(state);
  const tools = row.querySelector('.story-tools');
  const fresh = next.querySelector('.story-tools');
  tools.querySelector('time').textContent = fresh.querySelector('time').textContent;
  const slot = '[data-story-action="resend"],.story-resend-space';
  const oldButton = tools.querySelector(slot), newButton = fresh.querySelector(slot);
  if (!newButton) oldButton?.remove();
  else if (!oldButton) tools.querySelector('time').before(newButton);
  else if (oldButton.tagName !== newButton.tagName) oldButton.replaceWith(newButton);
  row.dataset.storyKey = next.dataset.storyKey;
}

function render(previews) {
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
      <button type="button" class="story-question-jump" data-story-questions hidden>${storyIcon('question', 17)}<span></span>${storyIcon('up', 14)}</button>
    </div>
    <div class="story-find" id="story-search-bar" role="search" aria-label="Find in loaded conversation" hidden>
      <select aria-label="Event type"><option value="">All events</option><option value="you">My requests</option><option value="ask">Questions</option><option value="report">Reports</option><option value="evidence">Changes & checks</option><option value="fail">Failures</option></select>
      <input type="search" placeholder="Search loaded events…" aria-label="Search loaded events" autocomplete="off" />
      <span role="status"></span>
      <button type="button" data-move="-1" aria-label="Previous match">↑</button><button type="button" data-move="1" aria-label="Next match">↓</button>
      <button type="button" data-close-find aria-label="Close search">×</button>
    </div>
    <div class="story-feed"><div class="story-loadbar" hidden><button class="story-earlier" data-story-prev>Earlier conversation</button></div><div data-story-status-slot></div></div>
    <div class="story-selection" role="group" aria-label="Selected text actions" hidden>
      ${messageButton('copy', 'Copy selection')}${messageButton('markdown', 'Copy selection as Markdown')}${messageButton('quote', 'Quote selection')}${messageButton('fork', 'New session with selection')}
    </div>
    <div class="story-notice" role="status" data-story-notice></div>`;
    feed = panelEl.querySelector('.story-feed');
    if (feedSource?.filters) {
      const select = panelEl.querySelector('.story-find select');
      select.options.length = 2; // All events and My requests are shared.
      if(feedSource.allLabel)select.options[0].textContent=feedSource.allLabel;
      for (const [value, label] of feedSource.filters) select.add(new Option(label, value));
    }
    feed.refreshMatches = installStoryFind(panelEl, feed);
    if (panelEl.classList.contains('story-panel')) attachTimeline(panelEl, feed);
    // At the top (including a short first page) the browser emits no scroll
    // event. Handle explicit intent there, never layout/observer notifications.
    let pullStart, lastPull = -Infinity;
    const pull = () => {
      if (!visibleFeed(feed) || feed !== panelEl?.querySelector('.story-feed') || feed.scrollTop > 2) return;
      const now = performance.now();
      if (now - lastPull >= 280 && !historyLoading && feedSource?.canLoadEarlier?.() !== false) {
        lastPull = now;
        void loadEarlierStory();
      }
    };
    feed.addEventListener('wheel', e => {
      if (trimmed && feed.scrollTop <= 2 && e.deltaY < 0 && !e.ctrlKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        // A short page can become scrollable before the wheel's default action.
        // Do not apply that same delta to the newly prepended content.
        if (e.cancelable) e.preventDefault();
        pull();
      }
    }, { passive: false });
    feed.addEventListener('touchstart', e => {
      pullStart = e.touches.length === 1 ? e.touches[0].clientY : null;
    }, { passive: true });
    feed.addEventListener('touchmove', e => {
      if (e.touches.length === 1 && pullStart != null && e.touches[0].clientY - pullStart > 24) {
        pullStart = null;
        pull();
      }
    }, { passive: true });
    feed.addEventListener('scroll', () => {
      if (!visibleFeed(feed) || feed !== panelEl?.querySelector('.story-feed')) return;
      // Our own restoration generates a scroll event too. It must not change reading intent or page
      // history; in particular, a cached short feed can temporarily clamp a restored older position.
      if (feed.scrollTop === feedTop) return;
      if (!sameFeedGeometry(feed)) { restoreFeedScroll(); return; }
      const previous = rememberFeedScroll(feed);
      // Only an intentional upward scroll fetches history. Initial paint, a short feed or a timer
      // must not recursively pull the entire transcript. One gesture/request loads one exchange.
      if (feedTop < previous && feedTop < 100 && !historyLoading) { lastPull = performance.now(); void loadEarlierStory(); }
    }, { passive: true });
  }
  const totals = panelEl.querySelector('[data-story-rollup]');
  const text = rollup(feedEvents);
  if (totals.textContent !== text) {
    totals.textContent = text;
    window.dispatchEvent(new CustomEvent('aios:story-rollup', { detail: { sessionId: sid, text } }));
  }
  const bar = feed.querySelector('.story-loadbar');
  bar.hidden = !trimmed;
  const historyButton = bar.querySelector('button');
  historyButton.disabled = historyLoading || feedSource?.canLoadEarlier?.() === false;
  historyButton.textContent = historyLoading ? 'Loading earlier conversation…' : historyError || 'Earlier conversation';
  // Reconcile keyed rows, not the entire feed. Unchanged reports, selections, video playback and
  // accessibility focus survive live refreshes; markdown is rendered only for changed/new rows.
  const old = new Map([...feed.children].filter(row => row.dataset.storyKey).map(row => [row.dataset.storyKey, row]));
  const byClientId = new Map([...old.values()].filter(row => row._storyEvent?.clientMessageId)
    .map(row => [row._storyEvent.clientMessageId, row]));
  let previous = bar, question = '', showAuthor = true;
  feed.questionRows = [];
  feedEvents.forEach(ev => {
    if (!ev.indent && ev.kind === 'you') {
      question = ev.body || ev.text || '';
      showAuthor = true;
    } else if (!ev.indent && showAuthor && ['note', 'report'].includes(ev.kind)) {
      ev._author = ev.author || panelEl.dataset.agent || 'Agent';
      showAuthor = false;
    }
    const key = evKey(ev);
    const signature = JSON.stringify(ev) + `|${key === latestReportKey}|${answeredAsks.get(askKey(ev))}|${readMarks.has(key)}|${learnedEvidence.has(ev.ts)}|${ev._echo ? working : ''}|${asyncSending.has(ev.askId)}|${asyncErrors.get(ev.askId) || ''}|${!!needsReply(ev)}`;
    let row = old.get(key) || byClientId.get(ev.clientMessageId);
    if (row) {
      old.delete(row.dataset.storyKey);
      byClientId.delete(row._storyEvent?.clientMessageId);
    }
    if (!row || row._storySignature !== signature) {
      const template = document.createElement('template');
      template.innerHTML = eventHtml(ev, key === latestReportKey).trim();
      const next = template.content.firstElementChild;
      next.dataset.storyKey = key;
      if (sameUserContent(row?._storyEvent, ev)) {
        updateReceipt(row, next);
      } else {
        if (ev._echo && previews) next.querySelectorAll('.story-imgs img').forEach((img, index) =>
          showLocalThumbnail(img, previews.get(ev.images[index])));
        if (['report', 'note'].includes(ev.kind)) decorateMarkdown(next, ev.body || ev.text || '');
        feedSource?.decorate?.(next.querySelector('.story-main'), ev);
        if (row) row.replaceWith(next);
        row = next;
      }
      row._storySignature = signature;
    }
    row._storyEvent = ev;
    if (needsReply(ev)) feed.questionRows.push(row);
    row._storyQuestion = question;
    if (previous.nextElementSibling !== row) previous.after(row);
    previous = row;
  });
  for (const row of old.values()) row.remove();
  groupActivity(feed);
  feed.timeline?.refresh();
  if (narration && !narration.area.isConnected) closeNarration();
  feed.querySelector('.story-empty')?.remove();
  if (!feedEvents.length && !working && !liveProviderIssue && !['starting', 'exited', 'error'].includes(sessionState)) bar.insertAdjacentHTML('afterend', '<div class="story-empty">Nothing to tell yet — the story appears as the agent works.</div>');
  const empty = feed.querySelector('.story-empty');
  if (empty) feedSource?.empty?.(empty);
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
    for (const row of feed.children) feedResizeObserver.observe(row, { box: 'border-box' });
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

function attachTimeline(panel, feed) {
  const signal = actionListeners.signal, sessionId = sid;
  import('./story-timeline.js').then(({ installTimeline }) => {
    if (signal.aborted || !panel.contains(feed)) return;
    feed.timeline = installTimeline({
      panel, feed, sessionId, signal, key:evKey,
      state: () => ({ cursor:historyCursor, identity:storyIdentity, loading:historyLoading, error:historyError }),
      async outline(cursor) {
        const abort = storyAbort.signal;
        const page = await requestStory(`api/session/${sessionId}/story?cursor=${encodeURIComponent(cursor)}&rounds=20&outline=1`,
          { signal:abort, sessionId });
        if (!abort.aborted && responseStoryIdentity(page.meta) === storyIdentity) return page;
      },
      older: () => loadEarlierStory(20),
      jump(row) {
        if (!visibleFeed(feed) || !feed.contains(row)) return;
        feed.scrollTop += row.getBoundingClientRect().top - feed.getBoundingClientRect().top - 20;
        rememberFeedScroll(feed);
        persistScroll();
      },
    });
    feed.timeline.refresh();
  }).catch(error => console.warn('Story timeline unavailable', error));
}

export async function loadEarlierStory(count = 1) {
  if (!trimmed || historyLoading || !panelEl) return;
  if (feedSource ? !feedSource.loadEarlier || !feedSource.canLoadEarlier() : !historyCursor) return;
  const mySid = sid, cursor = historyCursor, identity = storyIdentity;
  const generation = storyGeneration, signal = storyAbort.signal;
  const feed = panelEl.querySelector('.story-feed');
  if (visibleFeed(feed) && feed.scrollTop <= 2) rememberFeedScroll(feed);
  historyLoading = true; historyError = '';
  render();
  try {
    if (feedSource) {
      if (await feedSource.loadEarlier() === false) throw Error('Unable to load earlier messages');
      return;
    }
    const batch = count === 20 ? '&rounds=20' : '';
    const r = await requestStory(`api/session/${mySid}/story?cursor=${encodeURIComponent(cursor)}${batch}`, { signal, sessionId: mySid });
    if (sid !== mySid || generation !== storyGeneration || signal.aborted || identity !== storyIdentity) return;
    const responseIdentity = responseStoryIdentity(r.meta);
    if (responseIdentity !== identity) return; // a resumed CLI's old page must not enter its new story
    events = mergeStoryEvents(r.events || [], events); // newest/live versions win over historical copies
    if (r.meta?.cursor === cursor) throw Error('History cursor did not advance');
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
      const { call, question, option } = button.dataset;
      if (!current() || asyncSending.has(call)) return;
      const q = questionGroup(call).find(item => item.questionIndex === Number(question));
      if (!q) return;
      const draft = answerDraft(q);
      const value = Number(option);
      draft.text = '';
      draft.selected = draft.selected.includes(value) ? draft.selected.filter(i => i !== value)
        : q.multiSelect ? [...draft.selected, value] : [value];
      paintAnswers(call);
    };
  }
  for (const field of panelEl.querySelectorAll('[data-story-async-text]')) {
    const { call, question } = field.dataset;
    field.oninput = () => {
      if (!current() || asyncSending.has(call)) return;
      const q = questionGroup(call).find(item => item.questionIndex === Number(question));
      if (!q) return;
      const draft = answerDraft(q);
      draft.text = field.value;
      if (draft.text.trim()) draft.selected = [];
      paintAnswers(call);
    };
    field.onkeydown = e => {
      if (current() && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault(); void sendAsyncChoices(call);
      }
    };
  }
  for (const button of panelEl.querySelectorAll('[data-story-async-send]')) button.onclick = () => { if (current()) void sendAsyncChoices(button.dataset.call); };
  const latest = panelEl.querySelector('[data-story-latest]');
  if (latest) latest.onclick = () => {
    storyToLatest();
    feedSource?.jumpToLatest?.();
  };
  panelEl.querySelector('[data-story-questions]').onclick = () => {
    if (current()) locateQuestion(panelEl.querySelector('.story-feed'));
  };
  // Manual history uses the same visible-content anchor as live/gap updates.
  const prev = panelEl.querySelector('[data-story-prev]');
  if (prev) prev.onclick = () => loadEarlierStory();
  for (const t of panelEl.querySelectorAll('[data-story-steps-toggle]')) {
    t.onclick = () => {
      // toggle IN PLACE — a full re-render would detach the element mid-interaction (verifier
      // holds the handle across open/close, and a user double-click would misfire too)
      // per-block, independent (spec): toggle ONLY this cluster, in place
      const row = t.closest('[data-story-key]');
      const key = row.dataset.storyKey;
      const open = openSteps.has(key);
      if (open) openSteps.delete(key);
      else openSteps.add(key);
      if (t.classList.contains('story-failure-toggle')) {
        t.setAttribute('aria-expanded', String(!open));
        if (open) row.querySelector('.story-failure-details')?.remove();
        else t.parentElement.insertAdjacentHTML('afterend', failureDetails(row._storyEvent));
        return;
      }
      if (open) {
        if (t.nextElementSibling?.matches('[data-story-steps]')) t.nextElementSibling.remove();
        t.classList.remove('open');
        t.textContent = `▸ ${t.textContent.replace(/^[▸▾]\s*/, '')}`;
      } else {
        t.insertAdjacentHTML('afterend', stepsBodyHtml(row._storyEvent.steps || []));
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
        b.closest('.story-ask-opts')?.replaceWith(Object.assign(document.createElement('div'), { className: 'story-answered', textContent: 'Reply sent' }));
        updateQuestionJump(panelEl.querySelector('.story-feed'));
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
        form.replaceWith(Object.assign(document.createElement('div'), { className: 'story-answered', textContent: 'Reply sent' }));
        updateQuestionJump(panelEl.querySelector('.story-feed'));
      } catch (e) {
        if (!current()) return;
        if (button) { button.disabled = false; button.textContent = 'Reply'; }
        if (error) error.textContent = e.message || e;
      }
    };
  }
  for (const img of panelEl.querySelectorAll('[data-story-shot]')) {
    img.onclick = () => {
      const { content, actions, surface, label } = createPreview(img.alt || 'Screenshot', { signal: actionListeners?.signal });
      const image = new Image();
      image.src = img.src;
      image.alt = img.alt;
      image.className = 'asset-detail-image';
      content.append(image);
      const save = document.createElement('a');
      save.href = img.src;
      save.download = '';
      save.textContent = 'Download';
      actions.append(save);
      const shots = [...img.closest('.story-ev').querySelectorAll('[data-story-shot]')];
      mediaPager(surface, shots.length, shots.indexOf(img), index => {
        const shot = shots[index];
        image.src = save.href = shot.src;
        label.textContent = label.title = image.alt = shot.alt;
      });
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
      if (event.key.toLowerCase() === 'e' || (event.key === 'Enter' && event.target === card)) {
        event.preventDefault();
        openEvidence(card);
      }
    };
  }
}

function showAnswerReceipt(receipt, canMatch, replyToAskId) {
  const { text, clientMessageId, replyAnswers } = receipt;
  if (!text) return;
  if (events.some(e => e.kind === 'you' && !e.indent && (e.clientMessageId === clientMessageId ||
      (!e.clientMessageId && canMatch(e) && normText(e.body) === normText(text))))) {
    storyToLatest();
    return;
  }
  const echo = noteComposerSend(text, { clientMessageId, replyAnswers, replyToAskId });
  confirmComposerSend(echo, receipt);
}

async function sendAsyncChoices(call) {
  if (asyncSending.has(call)) return;
  const group = questionGroup(call);
  if (!group.length || group.some(q => !needsReply(q) || !hasAnswer(q))) return;
  const mySid = sid, generation = storyGeneration;
  const current = () => sid === mySid && storyGeneration === generation;
  const answers = group.map(q => {
    const { text, selected } = answerDraft(q);
    return { ask_id: call, question_id: q.questionId, question: q.body, ...(text.trim() ? { text: text.trim() }
      : { values: selected.map(i => ({ key: q.options[i].key || '', label: q.options[i].label })) }) };
  });
  asyncSending.add(call); render();
  try {
    const receipt = await api(`api/session/${mySid}/answers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ answers }) });
    try { sessionStorage.removeItem(draftKey(mySid, call)); } catch {}
    if (!current()) return;
    asyncChoices.delete(call);
    for (const q of group) answeredAsks.set(askKey(q), true);
    showAnswerReceipt(receipt, e => e.ts >= group[0].ts, call);
  } catch (e) {
    if (current()) asyncErrors.set(call, e.message || String(e));
  } finally { if (current()) { asyncSending.delete(call); render(); } }
}

export async function refreshStory({ quiet = true, followUp = false, priority = false } = {}) {
  if (!sid || !panelEl || feedSource) return;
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
    if (rounds === 1 && !historyLoading) { historyCursor = next || null; trimmed = !!historyCursor; }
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
    if (rounds === 1 && !historyLoading) { historyCursor = r.meta?.cursor || null; trimmed = !!historyCursor; }
    if (r.meta?.readInputIds?.length) {
      const read = new Set(r.meta.readInputIds);
      events = events.map(event => read.has(event.inputMessageId) ? { ...event, delivery: 'read' } : event);
    }
    sessionState = r.status;
    working = r.status === 'working';
    liveStatus = r.liveStatus || null;
    const accepting = !['exited', 'error'].includes(sessionState);
    liveQuestions = new Set(accepting ? incoming.filter(openQuestion).map(askKey) : []);
    pendingQuestion = accepting ? r.pendingQuestion || null : null;
    const issue = ['working', 'waiting'].includes(r.status) ? providerIssue(r.providerIssue) : null;
    liveProviderIssue = issue ? { ...issue, reportId: r.providerIssue.reportId || null } : null;
    // Only a fresh response for the mounted session can inform the sidebar.
    // Cached reports and historical failure events have no live authority.
    if (Number.isSafeInteger(r.sessionRevision) && Object.hasOwn(r, 'providerIssue')) {
      panelEl.dispatchEvent(new CustomEvent('aios:story-provider', { bubbles: true, detail: {
        id: mySid, revision: r.sessionRevision, status: r.status, provider_issue: issue,
      } }));
    }
    reconcileEchoes(); // pending sends whose transcript event just arrived flip to ✓ read
    // re-render when anything user-visible changes: count, answers landing, a cluster/fail meta update
    // on the last events (count alone left stale ✓/recovered states), the live status line changing,
    // or a composer echo's unread→read state moving.
    const sig = JSON.stringify(events) + ':' + sessionState + ':' + panelEl.dataset.agent + ':' + JSON.stringify([...liveQuestions])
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
  storyAbort.abort(); storyAbort = new AbortController(); refreshFlight = null; catchupFlight = null;
  if (historyLoading) { historyLoading = false; lastSig = ''; }
}
export function setStoryActive(active) {
  if (active) {
    panelEl?.querySelector('.story-feed')?.timeline?.refresh();
    restoreFeedScroll();
  }
  else { clearTimeout(feedPersistT); persistScroll(); }
  liveUpdates?.setActive(active);
}
export function destroyStoryView(sessionId) {
  if (sessionId && sessionId !== sid) return;
  persistScroll(); feedResizeObserver?.disconnect(); feedResizeObserver = null;
  liveUpdates?.close(); liveUpdates = null; pauseStoryRequests();
  stopListen();
  storyGeneration++; panelEl = null; sid = null; catchup = null;
  mountSignal = null;
  if (feedSource?.private) {events=[];feedAnchor=null;lastSig='';}
  feedSource = null;
  actionListeners?.abort(); actionListeners = null;
  liveProviderIssue = null; continueAttempt = null;
  clearTimeout(feedPersistT);
}

export function initStoryView({ sessionId, panel, live = false, signal, source = null }) {
  // A delayed dynamic import from an abandoned view must never claim the active singleton.
  if (signal?.aborted || !sessionId || !panel?.isConnected) return Promise.resolve(false);
  const switching = sid !== sessionId;
  const remounting = switching || panel !== panelEl || signal !== mountSignal;
  if (remounting) {
    persistScroll(); clearTimeout(feedPersistT);
    feedResizeObserver?.disconnect(); feedResizeObserver = null;
    liveUpdates?.close(); liveUpdates = null; pauseStoryRequests(); storyGeneration++;
  }
  if (remounting) { asyncChoices.clear(); asyncSending.clear(); asyncErrors.clear(); }
  sid = sessionId;
  panelEl = panel;
  mountSignal = signal;
  feedSource = source;
  if (remounting) {
    actionListeners?.abort();
    actionListeners = new AbortController();
    liveQuestions = null;
    locateOnOpen = !source;
    // Slow live refresh after a cache paint must not override an intervening gesture or draft.
    const cancelLocate = () => { locateOnOpen = false; };
    for (const type of ['pointerdown', 'wheel', 'keydown']) {
      panel.addEventListener(type, cancelLocate, { once: true, passive: true, signal: actionListeners.signal });
    }
    panel.closest('#session-shell')?.querySelector('#reply')?.addEventListener('input', cancelLocate,
      { once: true, signal: actionListeners.signal });
    bindStoryActions(panel, sessionId, actionListeners.signal);
  }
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
      if (b) void listenInline(b);
      if (e.target.closest('[data-story-continue]')) void continueProviderTask();
      const interrupt = e.target.closest('[data-interrupt]');
      if (interrupt && working && !interrupt.disabled) {
        interrupt.disabled = true;
        api('api/session/' + encodeURIComponent(sid) + '/key', { method:'POST', headers:{'content-type':'application/json'},
          body: JSON.stringify({key:'esc'}), signal: mountSignal }).catch(() => {
          if (panel === panelEl) panel.querySelector('[data-story-notice]').textContent = 'Could not interrupt. Open the terminal to check.';
        }).finally(() => setTimeout(() => { interrupt.disabled = false; }, 1000));
      }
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
  if (switching) { stopListen(); storyVideoState.clear(); sendEchoes = []; readMarks.clear(); events = []; working = false; sessionState = null; liveStatus = null; trimmed = false; pendingQuestion = null; liveProviderIssue = null; continueAttempt = null; answeredAsks.clear(); openSteps.clear(); learnedEvidence.clear(); showFull = false; rounds = 1; storySource = null; storyIdentity = null; lastSig = ''; historyCursor = null; historyLoading = false; historyError = ''; catchup = null; panelEl.innerHTML = ''; }
  if (remounting) restoreScrollPreference();
  if (source) {
    const generation = storyGeneration;
    panel.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button || panel !== panelEl || source !== feedSource) return;
      if (button.dataset.openArtifact) source.open(button.dataset.openArtifact);
      if (button.dataset.saveArtifact) source.save(button.dataset.saveArtifact);
      if (button.hasAttribute('data-cancel')) source.cancel?.();
    }, {signal: actionListeners.signal});
    return (turns, status = null, latest = false, hasEarlier = false) => {
      if (signal?.aborted || generation !== storyGeneration || source !== feedSource) return;
      events = turns;
      trimmed = hasEarlier;
      if (!trimmed) historyError = '';
      liveStatus = status;
      working = !!status;
      render();
      if (latest) storyToLatest();
    };
  }
  // Instant first paint from the cross-nav cache (hover-prefetched or last-visited), then refresh live.
  if (remounting && !showFull) {
    const cached = readStoryCache(sid);
    if (cached && Array.isArray(cached.events) && cached.events.length) {
      events = cached.events; trimmed = !!cached.trimmed; working = false; liveStatus = null; // History is cached. Live status must come from a fresh response.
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
