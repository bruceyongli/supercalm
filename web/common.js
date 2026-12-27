import { renderInline, markdownTableCells, markdownDestination } from './markdown-inline.js';
import { sessionIndicator } from './session-indicator.js';
export { renderLinkedText, renderInline } from './markdown-inline.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export function randomClientId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export async function api(path, opts) {
  const r = await fetch(path, opts);
  const ct = r.headers.get('content-type') || '';
  const body = ct.includes('json') ? await r.json().catch(() => ({})) : await r.text();
  if (!r.ok) throw Object.assign(new Error((body && body.error) || r.status), { status: r.status, code: body?.code });
  return body;
}

// Coalesce a hot event stream into at most one call per `ms` (leading edge fires
// immediately, trailing edge catches the last burst). The 'changed' SSE fires on every
// poll tick of every working agent — refetching state per event floods slow/relayed links.
export function coalesce(fn, ms = 2500) {
  let timer = null, queued = false, running = false, lastStart = 0;
  const schedule = () => {
    if (timer || running || !queued) return;
    const wait = Math.max(0, ms - (Date.now() - lastStart));
    timer = setTimeout(() => { timer = null; run(); }, wait);
  };
  const run = async () => {
    if (running) { queued = true; return; }
    running = true;
    queued = false;
    lastStart = Date.now();
    try { await fn(); } catch (e) { console.error('[aios] coalesced refresh failed:', e); }
    finally { running = false; schedule(); }
  };
  return () => {
    queued = true;
    if (running || timer) return;
    // Preserve the leading edge, but also enforce the interval after a fast completed call. The old
    // wrapper started every post-completion event immediately, so a fast endpoint was effectively never
    // throttled even though slow calls were single-flight.
    if (!lastStart || Date.now() - lastStart >= ms) run();
    else schedule();
  };
}

// The recurring "it resets itself" bug: components re-render via innerHTML on the SSE-'changed' timer
// (~every 3s), which destroys any DOM-only state. This returns true when the user is actively
// interacting with `el` — a focused input/textarea/select, an OPEN <details>, or a live text selection
// inside it — so a refresh handler can SKIP re-rendering that subtree until the user is done with it.
// Use at every timer-driven re-render entry point; the tabs/dots/etc. outside `el` still update.
export function isInteracting(el) {
  if (!el || !el.contains) return false;
  const a = document.activeElement;
  if (a && a !== document.body && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName || '') && el.contains(a)) return true;
  if (a && a.isContentEditable && el.contains(a)) return true;
  if (el.querySelector('details[open]')) return true;
  const sel = typeof getSelection === 'function' ? getSelection() : null;
  if (sel && !sel.isCollapsed && sel.anchorNode && el.contains(sel.anchorNode)) return true;
  return false;
}

export function fmtAgo(ts) {
  if (!ts) return '';
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  return Math.floor(s / 86400) + 'd';
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// Setup readiness — the SAME definition the onboarding wizard gates on (its steps 1–2), shared so
// the dashboard hero can be honest instead of claiming "setup complete" on an unconfigured install
// (first-time-user report, 2026-07-16). Pure: callers fetch tools/versions + auth/status + providers.
export function setupVerdict({ tools = [], auth = {}, providers = [] } = {}) {
  const agents = (tools || []).some((t) => t.installed || t.current); // tolerate both response shapes
  const credentialed = (auth.providers || []).some((p) => p.loggedIn) || auth.mode === 'proxy' || (providers || []).length > 0;
  return { ok: agents && credentialed, missing: !agents ? 'agents' : !credentialed ? 'signin' : null };
}

const STATUS_META = {
  waiting: { color: '#d29922', glyph: '!', prefix: '! ', label: 'waiting' },
  working: { color: '#3fb950', glyph: '', prefix: '> ', label: 'working' },
  starting: { color: '#58a6ff', glyph: '', prefix: '> ', label: 'starting' },
  exited: { color: '#8b949e', glyph: 'x', prefix: 'x ', label: 'exited' },
  error: { color: '#f85149', glyph: '!', prefix: '! ', label: 'error' },
  retrying: { color: '#d29922', glyph: '', prefix: '> ', label: 'retrying' },
  ready: { color: '#58a6ff', glyph: '', prefix: '', label: 'ready' },
};

function compactTabText(s, max = 64) {
  const text = String(s || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, Math.max(0, max - 3)).trimEnd() + '...' : text;
}

function safeHexColor(value, fallback = '#58a6ff') {
  const s = String(value || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s : fallback;
}

function faviconLink() {
  let link = document.querySelector('link[rel~="icon"][data-aios-dynamic]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    link.setAttribute('data-aios-dynamic', '1');
    document.head.appendChild(link);
  }
  return link;
}

export function setAiosFavicon({ label = 'A', status = 'ready', accent = '#58a6ff' } = {}) {
  const meta = STATUS_META[status] || STATUS_META.ready;
  const letters = String(label || 'A').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || 'A';
  const accentColor = safeHexColor(accent);
  const fontSize = letters.length > 1 ? 24 : 34;
  const badgeText = meta.glyph
    ? `<text x="49" y="21" font-family="ui-monospace,Menlo,monospace" font-size="14" font-weight="800" text-anchor="middle" fill="#0d1117">${meta.glyph}</text>`
    : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <rect width="64" height="64" rx="14" fill="#0d1117"/>
    <rect x="3.5" y="3.5" width="57" height="57" rx="11" fill="none" stroke="${meta.color}" stroke-width="3"/>
    <text x="32" y="43" font-family="ui-monospace,Menlo,monospace" font-size="${fontSize}" font-weight="800" text-anchor="middle" fill="${accentColor}">${letters}</text>
    <circle cx="49" cy="16" r="9" fill="${meta.color}"/>${badgeText}
  </svg>`;
  faviconLink().href = 'data:image/svg+xml,' + encodeURIComponent(svg);
  const theme = document.querySelector('meta[name="theme-color"]');
  if (theme) theme.content = '#0d1117';
}

export function setSessionBrowserIdentity(session) {
  const s = session || {};
  const indicator = sessionIndicator(s);
  const meta = STATUS_META[indicator.state] || STATUS_META.ready;
  const title = compactTabText(s.title || 'Session', 58);
  const project = compactTabText(s.project?.name || s.toolLabel || s.tool || 'Supercalm', 24);
  document.title = `${meta.prefix}${title} · ${project} · ${s.provider_issue ? indicator.label.toLowerCase() : meta.label}`;
  const tool = String(s.tool || s.toolLabel || '');
  const letter = tool === 'codex' ? 'X' : tool === 'claude' ? 'C' : tool === 'agy' ? 'A' : (s.project?.name || 'A').slice(0, 1);
  setAiosFavicon({ label: letter, status: indicator.state, accent: s.toolColor || '#58a6ff' });
}

export function setDashboardBrowserIdentity(state = {}) {
  const c = state.counts || {};
  const waiting = Number(c.waiting || 0);
  const working = Number(c.working || 0);
  const live = Number(c.live || 0);
  const blocked = Number(c.blocked || 0);
  const status = blocked ? 'error' : waiting ? 'waiting' : working ? 'working' : live ? 'ready' : 'exited';
  document.title = blocked ? `! ${blocked} blocked · ${waiting} waiting · Supercalm` : waiting ? `! ${waiting} waiting · Supercalm` : live ? `${working} working · ${live} live · Supercalm` : 'Supercalm · idle';
  setAiosFavicon({ label: 'A', status });
}

// Flat (currentColor) SVG icons for the mic button.
export const ICON = {
  mic: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 17v4"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="15" height="15"><rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor"/></svg>',
  spin: '<svg class="spin" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 3a9 9 0 1 0 9 9" stroke-linecap="round"/></svg>',
};

const STT_LAST_LANG_KEY = 'aios_stt_last_lang';

export function normalizeSpeechLanguage(lang) {
  const value = String(lang || '').trim().replace('_', '-');
  if (!value) return '';
  const lower = value.toLowerCase();
  if (lower === 'auto') return '';
  if (lower.startsWith('zh') || lower.includes('chinese') || lower === 'cmn' || lower === 'yue') return lower.includes('tw') || lower.includes('hk') || lower === 'yue' ? 'zh-TW' : 'zh-CN';
  if (lower.startsWith('en')) return 'en-US';
  if (lower.startsWith('ja')) return 'ja-JP';
  if (lower.startsWith('ko')) return 'ko-KR';
  if (lower.startsWith('fr')) return 'fr-FR';
  if (lower.startsWith('de')) return 'de-DE';
  if (lower.startsWith('es')) return 'es-ES';
  if (lower.startsWith('it')) return 'it-IT';
  if (lower.startsWith('pt')) return 'pt-BR';
  if (lower.startsWith('ru')) return 'ru-RU';
  return value;
}

export function rememberSpeechLanguage(lang, text = '') {
  let normalized = normalizeSpeechLanguage(lang);
  // Spark's Whisper adapter can return "auto" rather than its detected language. Recognized Han
  // text still tells the single-language browser recognizer to listen in Chinese on the next turn.
  // Infer Latin-only English only in a bilingual en/zh configuration; Latin script alone cannot
  // distinguish French, Spanish, etc. in a broader language configuration.
  if (!normalized) {
    if (/\p{Script=Han}/u.test(text) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) normalized = 'zh-CN';
    else if (/[a-z]/i.test(text) && preferredSttLangs().split(',').every(value => /^(?:en|zh)(?:[-_]|$)/i.test(value))) normalized = 'en-US';
  }
  if (!normalized) return;
  try { localStorage.setItem(STT_LAST_LANG_KEY, normalized); } catch {}
}

function preferredSpeechRecognitionLanguage() {
  try {
    const last = normalizeSpeechLanguage(localStorage.getItem(STT_LAST_LANG_KEY));
    if (last) return last;
  } catch {}
  return normalizeSpeechLanguage(navigator.languages?.[0] || navigator.language) || 'en-US';
}

function microphoneConstraints() {
  const supported = navigator.mediaDevices?.getSupportedConstraints?.() || {};
  const audio = {};
  if (supported.echoCancellation) audio.echoCancellation = true;
  if (supported.noiseSuppression) audio.noiseSuppression = true;
  if (supported.autoGainControl) audio.autoGainControl = true;
  if (supported.channelCount) audio.channelCount = { ideal: 1 };
  return Object.keys(audio).length ? { audio } : { audio: true };
}

function recorderOptions() {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return {};
  for (const mimeType of ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/webm', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported(mimeType)) return { mimeType };
  }
  return {};
}

// Languages dictation may legitimately be in: an explicit localStorage override (`aios_stt_langs`,
// CSV like "en,zh") else English + Chinese plus the browser's configured languages. UI/browser locale
// is not a declaration of the languages an operator can speak. The server rejects transcripts whose
// script NONE of these can produce — Whisper's language=auto loved to hallucinate stock Russian
// ("Продолжение следует…") into English sessions and that text became tasks/titles (2026-08-12).
export function preferredSttLangs() {
  try {
    const saved = String(localStorage.getItem('aios_stt_langs') || '').trim();
    if (saved) return saved;
  } catch {}
  let last = '';
  try { last = localStorage.getItem(STT_LAST_LANG_KEY) || ''; } catch {}
  const browser = navigator.languages?.length ? navigator.languages : [navigator.language || 'en'];
  const bases = ['en', 'zh', last, ...browser].map(l => normalizeSpeechLanguage(l).split('-')[0].toLowerCase())
    .filter(l => /^[a-z]{2,3}$/.test(l));
  return [...new Set(bases)].slice(0, 6).join(',');
}

// agentHint (codex|claude) lets the server MATCH THE SESSION'S AGENT — dictation in a codex session
// routes to Codex STT, a claude session to Claude, else the default. Unknown/absent → server default.
// extraQuery carries context ids (&session=/&project=) so the server grounds Whisper in the real task.
async function requestTranscription(blob, agentHint, extraQuery = '') {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 45000);
  try {
    const q = (agentHint ? `&agent=${encodeURIComponent(agentHint)}` : '') + `&langs=${encodeURIComponent(preferredSttLangs())}` + (extraQuery || '');
    const r = await fetch('api/transcribe?language=auto&polish=false' + q, { method: 'POST', headers: { 'content-type': blob.type || 'audio/webm' }, body: blob, signal: ctrl.signal });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.status);
    // A rejected take must not poison the on-device recognizer's language preference either.
    if (!j.rejected) rememberSpeechLanguage(j.language, j.text);
    return { text: (j.text || '').trim(), rejected: j.rejected || '' };
  } finally {
    clearTimeout(timeout);
  }
}

export function createLiveSpeechRecognizer({ onUpdate, onStatus } = {}) {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) return { supported: false, start() {}, stop() {}, abort() {}, getText: () => '' };
  let rec = null,
    text = '',
    active = false;
  const emit = (next) => {
    text = String(next || '').replace(/\s+/g, ' ').trim();
    onUpdate?.(text);
  };
  return {
    supported: true,
    start() {
      try {
        rec = new SpeechRecognition();
        rec.continuous = true;
        rec.interimResults = true;
        rec.maxAlternatives = 1;
        rec.lang = preferredSpeechRecognitionLanguage();
        rec.onstart = () => {
          active = true;
          onStatus?.('live');
        };
        rec.onresult = (event) => {
          let finalText = '';
          let interimText = '';
          for (let i = 0; i < event.results.length; i += 1) {
            const piece = event.results[i][0]?.transcript || '';
            if (event.results[i].isFinal) finalText += ' ' + piece;
            else interimText += ' ' + piece;
          }
          emit(`${finalText} ${interimText}`);
        };
        rec.onerror = () => onStatus?.('offline');
        rec.onend = () => {
          active = false;
          onStatus?.('stopped');
        };
        rec.start();
      } catch {
        active = false;
        onStatus?.('offline');
      }
    },
    stop() {
      try {
        if (active && rec) rec.stop();
      } catch {}
      active = false;
    },
    abort() {
      try {
        if (rec) rec.abort();
      } catch {}
      active = false;
    },
    getText() {
      return text;
    },
  };
}

// Insert dictated text at the ANCHOR (the caret/selection captured when recording started), keeping the
// surrounding content VERBATIM — including newlines. The old code trimmed the whole field and space-joined,
// which deleted the user's newlines and always appended at the end, ignoring the cursor. A single space is
// added only to avoid gluing words together; punctuation/whitespace edges are respected. Caret ends after
// the inserted text so the user can keep typing.
function insertAtAnchor(target, anchor, dictated) {
  const ins = String(dictated || '');
  const before = anchor.before || '';
  const after = anchor.after || '';
  const glueBefore = before && !/\s$/.test(before) && ins && !/^[\s.,!?;:)]/.test(ins) ? ' ' : '';
  const glueAfter = after && !/^\s/.test(after) && ins && !/\s$/.test(ins) ? ' ' : '';
  const head = before + glueBefore + ins;
  target.value = head + glueAfter + after;
  try { target.selectionStart = target.selectionEnd = head.length; } catch {}
  target.dispatchEvent(new Event('input', { bubbles: true }));
}

// Tap-to-toggle dictation via Spark: tap to record, tap to stop -> transcribe.
// One unified `click` handler avoids the mouse/touch double-firing that produced
// empty clips. `statusEl` (optional) shows recording / transcribing stages.
export function wireMic(btn, target, statusEl, { hold = false, hint = null, stt = null } = {}) {
  // hold-to-talk (spec) applies on TOUCH only — press-hold-record, release-to-transcribe; desktop keeps
  // tap-to-toggle. Default (no opt) is tap-to-toggle everywhere, so existing callers are unchanged.
  // hint = the agent to match (string or () => string, resolved at transcribe time so it tracks a
  // changing tool selector); passed to the STT route as ?agent=.
  // stt = () => extra transcribe query ("&session=…" / "&project=…") so the server grounds Whisper
  // in this surface's real context.
  const holdMode = hold && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const agentHint = () => { try { const h = typeof hint === 'function' ? hint() : hint; return h ? String(h) : ''; } catch { return ''; } };
  const sttQuery = () => { try { return typeof stt === 'function' ? String(stt() || '') : ''; } catch { return ''; } };
  let rec = null,
    chunks = [],
    stream = null,
    startedAt = 0,
    live = null,
    anchor = { before: '', after: '' }, // caret split captured at record start; dictation inserts here
    original = { value: '', start: 0, end: 0 };
  const restoreOriginal = () => {
    target.value = original.value;
    try { target.selectionStart = original.start; target.selectionEnd = original.end; } catch {}
    target.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const setState = (s) => {
    btn.classList.toggle('rec', s === 'recording');
    btn.disabled = s === 'busy';
    btn.innerHTML = s === 'recording' ? ICON.stop : s === 'busy' ? ICON.spin : ICON.mic;
    btn.title = s === 'recording' ? 'Stop & transcribe' : 'Dictate (Spark)';
    if (statusEl) statusEl.textContent = s === 'recording' ? '● listening…' : s === 'busy' ? 'finalizing…' : '';
  };
  setState('idle');
  async function start() {
    try {
      stream = await navigator.mediaDevices.getUserMedia(microphoneConstraints());
    } catch (e) {
      alert('Microphone permission is needed to dictate.\n' + e.message);
      return;
    }
    chunks = [];
    // Capture the caret split NOW (textareas keep their selection across the button tap's blur). Dictation
    // inserts between `before` and `after`, so newlines and text on both sides of the cursor survive.
    const len = target.value.length;
    const selStart = Number.isInteger(target.selectionStart) ? target.selectionStart : len;
    const selEnd = Number.isInteger(target.selectionEnd) ? target.selectionEnd : len;
    original = { value: target.value, start: selStart, end: selEnd };
    anchor = { before: target.value.slice(0, selStart), after: target.value.slice(selEnd) };
    live = createLiveSpeechRecognizer({
      onUpdate: (text) => insertAtAnchor(target, anchor, text),
      onStatus: (status) => {
        if (!statusEl || rec?.state === 'inactive') return;
        if (status === 'live') statusEl.textContent = '● live preview…';
        if (status === 'offline') statusEl.textContent = '● listening…';
      },
    });
    const opts = recorderOptions();
    rec = new MediaRecorder(stream, opts);
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      live?.stop();
      stream.getTracks().forEach((t) => t.stop());
      const elapsed = Date.now() - startedAt;
      const blob = new Blob(chunks, { type: rec.mimeType || opts.mimeType || chunks[0]?.type || 'audio/webm' });
      if (blob.size < 1200 || elapsed < 400) {
        restoreOriginal();
        setState('idle');
        if (!holdMode) alert('No audio captured — tap the mic, speak, then tap stop.'); // a too-short hold cancels silently
        return;
      }
      setState('busy');
      try {
        const liveText = live?.getText() || '';
        let text = liveText;
        let rejected = '';
        try {
          const out = await requestTranscription(blob, agentHint(), sttQuery());
          // Server rejection (stock hallucination / wrong-language) → fall back to the on-device live
          // recognizer's take, which is pinned to the user's language and doesn't stock-hallucinate.
          text = out.text || liveText;
          rejected = out.rejected;
        } catch (e) {
          if (!liveText) throw e;
        }
        if (!text) {
          restoreOriginal();
          alert(rejected ? 'Didn’t catch that — the audio transcribed as noise, so nothing was inserted. Try again closer to the mic.' : 'No speech detected — try again.');
          return;
        }
        insertAtAnchor(target, anchor, text); // insert at the caret, preserving newlines + text around it
        target.focus();
      } catch (e) {
        restoreOriginal();
        alert('Transcription failed: ' + e.message);
      } finally {
        live?.abort();
        live = null;
        setState('idle');
      }
    };
    rec.start(250);
    startedAt = Date.now();
    setState('recording');
    live.start();
  }
  function stop() {
    live?.stop();
    if (rec && rec.state !== 'inactive') rec.stop();
  }
  if (holdMode) {
    // Press-and-hold to record; release (or slide off / cancel) to transcribe. Pointer capture keeps the
    // release even if the finger drifts off the 40px target mid-utterance.
    btn.addEventListener('pointerdown', (e) => { e.preventDefault(); if (rec && rec.state === 'recording') return; try { btn.setPointerCapture(e.pointerId); } catch {} start(); });
    const end = () => { if (rec && rec.state === 'recording') stop(); };
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', end);
  } else {
    btn.addEventListener('click', (e) => { e.preventDefault(); rec && rec.state === 'recording' ? stop() : start(); });
  }
  // Handle for hosts that can disappear mid-recording (e.g. the launch modal): abort() discards the
  // take without transcribing and releases the mic, so closing the host never leaves the mic live.
  return {
    stop,
    abort() {
      try { if (rec) { rec.ondataavailable = null; rec.onstop = null; if (rec.state !== 'inactive') rec.stop(); } } catch {}
      try { stream?.getTracks().forEach((t) => t.stop()); } catch {}
      live?.abort();
      live = null;
      setState('idle');
    },
  };
}

// ---- push notifications (PWA) ----------------------------------------------
export async function registerSW() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('sw.js');
  } catch {
    return null;
  }
}

function urlB64ToUint8(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

function pushSubscriptionBody(sub, { onTheGo = false, voiceStyle = 'call' } = {}) {
  const body = typeof sub?.toJSON === 'function' ? sub.toJSON() : {
    endpoint: sub?.endpoint,
    expirationTime: sub?.expirationTime,
    keys: sub?.keys,
  };
  return {
    ...body,
    aios: {
      onTheGo: !!onTheGo,
      voiceStyle: voiceStyle === 'walkie' ? 'walkie' : 'call',
    },
  };
}

export async function enablePush({ onTheGo = false, voiceStyle = 'call' } = {}) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    alert('Push not supported here. On iPhone/iPad, add Supercalm to your Home Screen first.');
    return false;
  }
  // Start the permission request before awaiting service-worker readiness. WebKit requires this call
  // to happen directly inside the On-the-go/Notifications button's user activation; awaiting first can
  // consume that activation and make an installed iPhone/iPad PWA silently fail to prompt.
  const permission = Notification.permission === 'granted'
    ? Promise.resolve('granted')
    : Notification.requestPermission();
  const registration = (async () => {
    const existing = await navigator.serviceWorker.getRegistration();
    if (!existing) await registerSW();
    return navigator.serviceWorker.ready;
  })();
  const [reg, perm] = await Promise.all([registration, permission]);
  if (perm !== 'granted') {
    alert('Notifications were not granted.');
    return false;
  }
  const { key } = await api('api/vapidPublicKey');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(key) });
  await api('api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(pushSubscriptionBody(sub, { onTheGo, voiceStyle })),
  });
  return true;
}

export async function setPushPreferences({ onTheGo = false, voiceStyle = 'call' } = {}) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && await reg.pushManager.getSubscription();
  if (!sub) return onTheGo ? enablePush({ onTheGo, voiceStyle }) : false;
  await api('api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(pushSubscriptionBody(sub, { onTheGo, voiceStyle })),
  });
  return true;
}

export async function pushStatus() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg && (await reg.pushManager.getSubscription());
  return sub ? 'on' : 'off';
}

// --- minimal, XSS-safe markdown renderer (shared: file viewer, docs) ------------------------------
// Untrusted input: every text span is escaped FIRST; only renderer-generated tags exist in the output.
// Supports: h1–h6, fenced code, GFM tables, ul/ol (+ checkboxes), blockquote, hr, bold/italic/inline
// code, markdown links + bare http(s) URLs (javascript: etc. render as plain text). Images render as
// links on purpose: an <img> to an attacker URL would leak the viewer's address.
const MD_ESC = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function renderMarkdown(md, options = {}) {
  const lines = String(md || '').replace(/\r/g, '').split('\n');
  const references = new Map(options.references || []);
  let inFence = false;
  for (let n = 0; n < lines.length; n++) {
    if (/^```/.test(lines[n])) inFence = !inFence;
    const ref = !inFence && lines[n].match(/^ {0,3}\[([^\]]+)\]:\s*(.+)$/);
    if (ref) { references.set(ref[1].trim().replace(/\s+/g, ' ').toLowerCase(), markdownDestination(ref[2])); lines[n] = ''; }
  }
  const mdInline = text => renderInline(text, { ...options, references });
  const out = [];
  let i = 0;
  let list = null; // {tag, items} open list tag
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  while (i < lines.length) {
    const line = lines[i];
    // fenced code
    const fence = line.match(/^```(\w*)/);
    if (fence) {
      closeList();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++; // closing fence
      out.push(`<pre><code>${MD_ESC(buf.join('\n'))}</code></pre>`);
      continue;
    }
    // GFM table: header row + separator row
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[|\s:-]*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      closeList();
      const rowCells = markdownTableCells;
      const head = rowCells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(rowCells(lines[i++]));
      out.push('<table><thead><tr>' + head.map((c) => `<th>${mdInline(c)}</th>`).join('') + '</tr></thead><tbody>'
        + rows.map((r) => '<tr>' + head.map((_, k) => `<td>${mdInline(r[k] ?? '')}</td>`).join('') + '</tr>').join('')
        + '</tbody></table>');
      continue;
    }
    const t = line.trim();
    if (!t) { closeList(); i++; continue; }
    if (/^(---|\*\*\*|___)\s*$/.test(t)) { closeList(); out.push('<hr>'); i++; continue; }
    const h = t.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (h) { closeList(); const n = h[1].length; out.push(`<h${n}>${mdInline(h[2])}</h${n}>`); i++; continue; }
    const q = line.match(/^\s*>\s?(.*)$/);
    if (q) {
      closeList();
      const buf = [q[1]];
      i++;
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${renderMarkdown(buf.join('\n'), { ...options, references })}</blockquote>`);
      continue;
    }
    const ol = line.match(/^\s*\d+[.)]\s+(.+)$/);
    const ul = line.match(/^\s*[-*+]\s+(.+)$/);
    if (ol || ul) {
      const tag = ol ? 'ol' : 'ul';
      if (list !== tag) { closeList(); out.push(`<${tag}>`); list = tag; }
      let item = (ol || ul)[1];
      const box = item.match(/^\[([ xX])\]\s+(.*)$/);
      if (box) item = `<input type="checkbox" disabled${box[1] !== ' ' ? ' checked' : ''}> ${mdInline(box[2])}`;
      else item = mdInline(item);
      out.push(`<li>${item}</li>`);
      i++;
      continue;
    }
    // paragraph: gather consecutive plain lines
    closeList();
    const buf = [t];
    i++;
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\s*[-*+]\s|\s*\d+[.)]\s|\s*>|\s*\|)/.test(lines[i]) && !/^(---|\*\*\*)\s*$/.test(lines[i].trim())) buf.push(lines[i++].trim());
    out.push(`<p>${mdInline(buf.join(' '))}</p>`);
  }
  closeList();
  return out.join('\n');
}

// A single preview surface for modal readers and the inline Files workspace.
// Keep controls outside the scroller. Never reparent a live iframe or video on resize.
export function createPreview(title, { parent = document.body, inline = false, className = '', signal } = {}) {
  const dialog = inline ? null : document.createElement('dialog');
  const surface = document.createElement('div');
  surface.className = 'preview-surface' + (inline ? ' preview-inline' : '');
  surface.innerHTML = `
    <div class="preview-bar" role="group" aria-label="Preview controls">
      <span class="preview-label"><strong></strong><span class="asset-detail-sub"></span></span>
      <div class="preview-actions"></div>
      <button type="button" data-file-full aria-label="Fullscreen" title="Fullscreen" aria-pressed="false">
        <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 8V3h5m4 0h5v5m0 4v5h-5m-4 0H3v-5"/>
          <path d="M8 3v5H3m14 0h-5V3m0 14v-5h5M3 12h5v5"/>
        </svg>
      </button>
      ${inline ? '' : '<button class="asset-detail-close" type="button" aria-label="Close" title="Close (Esc)">×</button>'}
    </div>
    <button type="button" class="preview-reveal" aria-label="Preview controls">•••</button>
    <small role="status"></small>
    <div class="preview-content" tabindex="-1" autofocus></div>`;
  const bar = $('.preview-bar', surface), actions = $('.preview-actions', surface);
  const full = $('[data-file-full]', bar), content = $('.preview-content', surface);
  const label = $('strong', bar), detail = $('.asset-detail-sub', bar);
  label.textContent = String(title).split('/').filter(Boolean).pop() || title;
  label.title = title;

  // Pointer events inside a sandboxed document don't bubble. The top edge
  // remains reachable even after inactivity, and touch has an explicit trigger.
  let timeout;
  function hide() {
    clearTimeout(timeout);
    surface.classList.remove('show-tools');
  }
  function reveal() {
    clearTimeout(timeout);
    surface.classList.add('show-tools');
    timeout = setTimeout(hide, 1900);
  }
  surface.onpointerenter = surface.onpointermove = event => {
    if (event.pointerType !== 'touch') reveal();
  };
  surface.onpointerleave = event => {
    if (event.pointerType === 'touch') return;
    if (surface.querySelector(':scope > .media-pager')) return;
    // Allow crossing the narrow gap to the floating controls.
    clearTimeout(timeout);
    timeout = setTimeout(hide, 300);
  };
  const trigger = $('.preview-reveal', surface);
  trigger.onclick = () => {
    reveal();
    if (trigger.matches(':focus-visible')) $('button,a', bar).focus();
  };
  const setFull = active => {
    surface.classList.toggle('full', active);
    full.title = active ? 'Exit fullscreen' : 'Fullscreen';
    full.setAttribute('aria-label', full.title);
    full.setAttribute('aria-pressed', String(active));
  };
  surface.onfullscreenchange = () => setFull(document.fullscreenElement === surface);
  full.onclick = async () => {
    if (document.fullscreenElement === surface) return document.exitFullscreen();
    if (surface.classList.contains('full')) return setFull(false);
    try { await surface.requestFullscreen(); }
    catch { if (surface.isConnected) setFull(true); } // e.g. iPhone or restricted embedding
  };
  surface.onkeydown = event => {
    if (['ArrowLeft','ArrowRight'].includes(event.key) && surface.querySelector(':scope > .media-pager')) reveal();
    if (event.key !== 'Escape' || !surface.classList.contains('full')) return;
    event.preventDefault();
    if (document.fullscreenElement === surface) void document.exitFullscreen();
    else setFull(false);
  };

  const lifetime = new AbortController();
  function close() {
    if (lifetime.signal.aborted) return;
    hide();
    lifetime.abort();
    signal?.removeEventListener('abort', close);
    surface.querySelectorAll('video,audio').forEach(media => media.pause());
    dialog?.close();
    (dialog || surface).remove();
  }
  signal?.addEventListener('abort', close, { once: true });
  if (dialog) {
    dialog.className = 'asset-detail-backdrop ' + className;
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', title);
    dialog.append(surface);
    parent.append(dialog);
    $('.asset-detail-close', bar).onclick = close;
    dialog.onclose = close;
    dialog.oncancel = event => {
      if (!surface.classList.contains('full')) return;
      event.preventDefault();
      full.click();
    };
    // A drag or selection that ends on the backdrop must not dismiss the reader.
    const blank = target => target === dialog || target === surface ||
      (target.matches('.preview-content, .asset-detail-body') && target.closest('dialog') === dialog &&
        target.querySelector(':scope > :is(.asset-detail-image,.asset-detail-video,.asset-detail-audio)'));
    let outside = false;
    dialog.onpointermove = event => {
      if (event.target !== dialog || event.pointerType === 'touch') return;
      if (surface.querySelector(':scope > .media-pager')) return reveal();
      // Moving out of an embedded document can skip the surface entirely.
      const rect = bar.getBoundingClientRect();
      if (event.clientY >= rect.top && event.clientY <= rect.bottom &&
          event.clientX >= rect.left && event.clientX <= rect.right) reveal();
    };
    dialog.onpointerdown = e => {
      outside = !!blank(e.target);
      if (!outside && surface.querySelector(':scope > .media-pager')) reveal();
    };
    dialog.onclick = e => { if (outside && blank(e.target)) close(); outside = false; };
    dialog.showModal();
  } else {
    content.removeAttribute('autofocus');
    parent.append(surface);
  }
  return { dialog, surface, content, actions, label, detail, close, signal: lifetime.signal };
}

// Keep the controls mounted across slides so touch and keyboard focus stay put.
export function mediaPager(host, total, initial, select, kind = 'media') {
  if (total < 2) return;
  let index = initial;
  const nav = document.createElement('nav');
  nav.className = 'media-pager';
  nav.setAttribute('aria-label', kind === 'page' ? 'PDF pages' : 'Images and videos');
  nav.innerHTML = '<button type="button">←</button><output aria-live="polite"></output><button type="button">→</button>';
  const [prev, next] = nav.querySelectorAll('button');
  const count = nav.querySelector('output');
  // Reserve the widest count, including the change from 9 to 10.
  if (host.classList.contains('preview-surface')) count.style.minWidth = (2 * String(total).length + 3) + 'ch';
  prev.setAttribute('aria-label', 'Previous ' + kind);
  next.setAttribute('aria-label', 'Next ' + kind);
  const update = () => { count.textContent = (index + 1) + ' / ' + total; };
  function move(delta) {
    index = (index + delta + total) % total;
    update();
    select(index);
    // WebKit leaves focus outside the gallery after a pointer click. Keep
    // subsequent arrow keys inside the modal, without moving keyboard focus.
    if (host.classList.contains('preview-surface') && !host.contains(document.activeElement))
      host.querySelector('.preview-content')?.focus({preventScroll:true});
  }
  prev.onclick = () => move(-1);
  next.onclick = () => move(1);
  host.addEventListener('keydown', e => {
    if (e.target.closest('video,audio,input,textarea,select,[contenteditable=true]') || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault(); e.stopPropagation();
    move(e.key === 'ArrowLeft' ? -1 : 1);
  });
  update();
  host.append(nav);
}
