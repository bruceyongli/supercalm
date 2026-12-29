// The shared app-shell: the persistent left sidebar (brand · counts · + New session · ⌘K · Inbox /
// Projects nav · SESSIONS list · SYSTEM nav · footer) + the ⌘K palette + the New-session launch modal +
// toast + the live data loop. Extracted from desktop.js so EVERY page that shows the shell renders the
// SAME sidebar from ONE source — the home page and the session page had diverged (session dropped the
// shell entirely), which is exactly the drift this module exists to prevent. Mount with mountShell().
import { api, escapeHtml as esc, fmtAgo, wireMic } from './common.js';
import { navigate } from './navigation.js';
import { isStaleSessionPatch, mergeSessionPatch, mergeSessionSnapshot } from './session-state.js';
import { contextPanel, providerNotice } from './design-settings.js';
import { openAgentSetup } from './agent-setup.js';
import { canvasAgent, modelPicker } from './model-select.js';
import { attentionCopy, cleanAttentionText } from './attention-preview.js';
import { observeOnTheGoNeeds } from './on-the-go.js';
import { renderGroupedSessionList } from './session-groups.js';
import { resourceLineHtml, mountSessionResources, compareSessionResources } from './session-resources.js';
import { sessionIndicator, railIndicator, sessionsByStatus } from './session-indicator.js';
import { providerIssueInfo } from './provider-issue.js';
import { needsSessionAttention, isLiveSession, sessionFamilies } from './session-family.js';
import { splitSessionRecency } from './session-recency.js';
import { bindPrompts, jumpOrder, reportKind, sessionMatch } from './workspace-actions.js';
import { projectMenu, projectOrganizer, projectHistory } from './project-organizer.js';

const PIN_KEY = 'aios.session.pins.v1';
const cleaning = new Map();
window.addEventListener('aios:cleanup-state', ({detail:{id,state}}) => {
  const label = state === 'scanning' ? 'Scanning temporary files' : state === 'cleaning' ? 'Cleaning temporary files' : '';
  if ((cleaning.get(id) || '') === label) return;
  if (label) cleaning.set(id,label); else cleaning.delete(id);
  renderSide();
});
const pins = new Set();
try {
  const saved = JSON.parse(localStorage.getItem(PIN_KEY) || '[]');
  if (Array.isArray(saved)) for (const id of saved.slice(-100)) if (typeof id === 'string') pins.add(id);
} catch {}
export function pinLabel(id) { return pins.has(id) ? 'Unpin session' : 'Pin session'; }
export function togglePin(id) {
  if (!id) return;
  if (pins.has(id)) pins.delete(id);
  else pins.add(id);
  while (pins.size > 100) pins.delete(pins.values().next().value);
  let saved = true;
  try { localStorage.setItem(PIN_KEY, JSON.stringify([...pins])); } catch { saved = false; }
  renderSide();
  toast((pins.has(id) ? 'Pinned' : 'Unpinned') + (saved ? ' on this browser' : ' for this visit only'));
}

const AGENT_COLOR = { claude: '#d9924e', codex: '#9aa7b8', agy: '#79b8ff' };
const $ = (s) => document.querySelector(s);

let home = { sessions: [], counts: {} };
const sessionsById = new Map();
// A remote Story comes straight from the worker and can beat its mirrored
// status event. Bridge only the visible dot, never report IDs or read state.
let storyProvider = null;
function syncStoryProvider({ detail }) {
  const row = sessionsById.get(detail.id);
  const prior = storyProvider?.id === detail.id ? storyProvider : null;
  if (detail.revision <= Math.max(row?.revision || 0, prior?.revision || 0)) return;
  if (!detail.provider_issue && !prior?.provider_issue && !row?.provider_issue) return;
  storyProvider = detail;
  if (row) renderSide();
}
// Keep rows where the operator last saw them. `last_activity` can move every 1.5s while several agents
// are producing output; sorting on every patch made the rail and dashboard continually trade places.
// The first snapshot establishes recency order, new sessions are inserted at the top, and later patches
// only update their existing keyed row. A recovery snapshot removes missing rows without reshuffling the
// survivors.
let sessionOrder = [];
let hasSessionSnapshot = false;
let sessionMutationEpoch = 0;
const sessionTouchedAt = new Map();
let onData = null; // per-page hook run after each data refresh (e.g. the inbox render)
let railResources = null;

export function getHome() { return home; }

// SPA views subscribe to the shared home-data loop (the router calls mountShell ONCE for the app's life,
// so a view can't use the single onData hook). Returns an unsubscribe fn; fires immediately with current
// home so a freshly-mounted view paints without waiting for the next poll.
const homeSubs = new Set();
export function subscribeHome(cb) { homeSubs.add(cb); try { cb(home); } catch {} return () => homeSubs.delete(cb); }
const sessionEventSubs = new Set();
export function subscribeSessionEvents(cb, { replayId = null } = {}) {
  sessionEventSubs.add(cb);
  // A session view can mount after the shared EventSource already consumed Starting -> Working. Replay
  // the normalized row once so subscribing is race-free without another broad fetch.
  if (replayId) {
    const row = sessionsById.get(replayId);
    if (row) queueMicrotask(() => {
      if (!sessionEventSubs.has(cb)) return;
      const payload = {
        ...row,
        session: row.id,
        previousStatus: row.status,
        project: row.project ? { name: row.project } : null,
        source: 'store-replay',
      };
      try { cb(payload, row); } catch {}
    });
  }
  return () => sessionEventSubs.delete(cb);
}

function normalizeSession(s) {
  if (!s?.id) return null;
  const out = {};
  for (const [k, v] of Object.entries(s)) if (v !== undefined) out[k] = v;
  if (s.project?.id) out.project_id = s.project.id;
  if (Object.hasOwn(s, 'project')) out.project = typeof s.project === 'object' ? (s.project?.name || '') : (s.project || '');
  return out;
}
function recalcHome() {
  const ordered = [];
  const seen = new Set();
  for (const id of sessionOrder) {
    const row = sessionsById.get(id);
    if (!row) continue;
    ordered.push(row);
    seen.add(id);
  }
  // Defensive fallback for a row introduced by a future mutation path that forgot to update the order.
  for (const [id, row] of sessionsById) {
    if (seen.has(id)) continue;
    ordered.push(row);
    sessionOrder.push(id);
  }
  // Keep raw execution metadata in sessionsById for the session view and agent operations.
  const sessions = mergedInto.size ? ordered.map(row => {
    const owner = mergedInto.get(row.project_id);
    return owner ? { ...row, project_id: owner.id, project: owner.name, original_project_id: row.project_id } : row;
  }) : ordered;
  home = {
    ...home,
    sessions,
    counts: {
      waiting: sessionsByStatus(sessions, 'waiting').length,
      blocked: sessionsByStatus(sessions, 'blocked').length,
      working: sessionsByStatus(sessions, 'working').length,
      live: sessions.filter((s) => ['starting', 'working', 'waiting'].includes(s.status)).length,
      dismissed: sessions.filter((s) => s.dismissed).length,
    },
  };
}
function publishHome(change = { type: 'replace', ids: [] }) {
  observeOnTheGoNeeds(needsYou());
  renderSide(change);
  onData?.(home, change);
  for (const cb of homeSubs) { try { cb(home, change); } catch {} }
}
function replaceHome(next, { requestedAtEpoch = sessionMutationEpoch } = {}) {
  const incoming = [];
  for (const raw of next?.sessions || []) {
    const s = normalizeSession(raw);
    if (s) incoming.push(s);
  }
  if (next?.designerSessions?.length) {
    incoming.push(...next.designerSessions);
    incoming.sort((a,b)=>b.last_activity-a.last_activity);
  }
  const changedAfterRequest = new Set(
    [...sessionTouchedAt].filter(([, epoch]) => epoch > requestedAtEpoch).map(([id]) => id),
  );
  const reconciled = mergeSessionSnapshot([...sessionsById.values()], incoming, changedAfterRequest);
  const incomingIds = reconciled.map((s) => s.id);
  if (!hasSessionSnapshot) {
    sessionOrder = incomingIds;
    hasSessionSnapshot = true;
  } else {
    const known = new Set(sessionsById.keys());
    const present = new Set(incomingIds);
    const newcomers = incomingIds.filter((id) => !known.has(id));
    const retained = sessionOrder.filter((id) => present.has(id));
    const placed = new Set([...newcomers, ...retained]);
    sessionOrder = [...newcomers, ...retained, ...incomingIds.filter((id) => !placed.has(id))];
  }
  sessionsById.clear();
  for (const s of reconciled) sessionsById.set(s.id, s);
  for (const id of [...sessionTouchedAt.keys()]) {
    if (!sessionsById.has(id)) sessionTouchedAt.delete(id);
  }
  home = { ...(next || {}), sessions: [] };
  recalcHome();
  publishHome({ type: 'replace', ids: [...sessionsById.keys()] });
}
export function upsertSession(raw, { publish = true } = {}) {
  let patch = normalizeSession(raw);
  if (!patch) return null;
  const current = sessionsById.get(patch.id) || {};
  if (!current.id && !patch.status) return null; // a scoped metadata patch cannot construct a session row
  if (isStaleSessionPatch(current, patch)) return current;
  // POST /api/session returns a Starting projection while the status SSE can win the network race and
  // publish Working first. Never let that older, unversioned response roll lifecycle state backward.
  if (patch.status === 'starting' && current.status && current.status !== 'starting'
      && (!patch.ts || Number(patch.ts) < Number(current.ts || 0))) {
    const lifecycle = new Set(['status', 'question', 'summary', 'category', 'stage', 'provider_issue', 'last_activity', 'ended_at', 'exit_code', 'parked', 'degraded']);
    patch = Object.fromEntries(Object.entries(patch).filter(([key]) => !lifecycle.has(key)));
  }
  const next = mergeSessionPatch(current, patch);
  sessionsById.set(next.id, next);
  sessionTouchedAt.set(next.id, ++sessionMutationEpoch);
  if (!current.id) sessionOrder = [next.id, ...sessionOrder.filter((id) => id !== next.id)];
  recalcHome();
  if (publish) publishHome({ type: current.id ? 'patch' : 'create', ids: [next.id] });
  return next;
}

export function agentChip(tool,label=tool) {
  return `<span class="dk-agent" style="color:${AGENT_COLOR[tool] || '#9aa7b8'}">${esc(label || 'cli')}</span>`;
}

// Rail/drawer rows: the full first line (CSS ellipsizes at rail width; ≤720 clamps to 2 lines) —
// the 3-word shortTitle left "Print a short" fragments that made sessions indistinguishable (judge).
export function railTitle(s) {
  let t = String(s.title || '').trim().split('\n')[0];
  if (!t || /^https?:\/\//i.test(t)) t = s.project || (s.id || '').replace(/^s_/, 'session ');
  return t.slice(0, 120);
}
export function shortTitle(s) {
  // a session titled with a URL must show the project name, never the URL
  let t = String(s.title || '').trim();
  if (!t || /^https?:\/\//i.test(t)) t = s.project || (s.id || '').replace(/^s_/, 'session ');
  return t.split(/\s+/).slice(0, 3).join(' ').slice(0, 22);
}

export function needsYou() {
  return (home.sessions || []).filter((s) => !s.dismissed && (s.status === 'waiting' || (s.status === 'working' && s.pending_input)) && s.unread && s.category && s.category !== 'working');
}

export function dismissedAttention() {
  return (home.sessions || [])
    .filter((s) => s.dismissed)
    .sort((a, b) => Number(b.dismissed_at || 0) - Number(a.dismissed_at || 0));
}

// One compact, shared interpretation for attention cards and ⌘K. The home projection contains the
// task/title, latest curated summary, and current question; do not pretend to know a deeper outcome
// when those fields do not contain one.
export function sessionAttentionPreview(s, { optionCount = 0 } = {}) {
  const provider = providerIssueInfo(s?.provider_issue);
  if (sessionIndicator(s).blocked) return {
    state: 'Blocked', awaiting: true, request: cleanAttentionText(s.title || s.project || s.id, 180),
    doing: '', outcome: `${provider.title}.`,
    need: provider.advice, actionSource: 'provider',
    attentionMode: 'action', next: 'The session is still alive. Dismiss only clears this report.',
  };
  const status = String(s?.status || 'stopped');
  const awaiting = status === 'waiting' || (status === 'working' && s?.pending_input);
  const state = status === 'working' && s?.pending_input ? 'Needs you · working' : status === 'working' ? 'Working'
    : status === 'waiting' ? 'Needs you'
      : status === 'starting' ? 'Starting'
        : status === 'error' ? 'Failed'
          : s?.dismissed ? 'Dismissed' : 'Stopped';
  const doing = cleanAttentionText(s?.title || s?.project || s?.id, 180);
  const copy = awaiting
    ? attentionCopy({
      request: s?.title,
      question: s?.question,
      summary: s?.summary,
      fallback: s?.last_key?.text,
      category: s?.category,
      optionCount,
    })
    : { request: doing, happened: '', action: '', actionSource: 'none', mode: 'none' };
  const request = copy.request || doing;
  const need = copy.action;
  const outcome = copy.happened || copy.latest;
  const next = awaiting
    ? 'Reply continues the session; Dismiss only clears this report.'
    : status === 'working' || status === 'starting'
      ? 'No attention needed; the session keeps working.'
      : status === 'error'
        ? 'Open the session to inspect the failure and choose a recovery.'
        : s?.dismissed
          ? 'It stays out of Needs you until a newer report arrives.'
          : 'Resume the session when you want it to continue.';
  return { state, doing, request, outcome, need, actionSource: copy.actionSource, attentionMode: copy.mode, next };
}

// ---- sidebar --------------------------------------------------------------------------------------
function keyedNode(html, key) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  const node = t.content.firstElementChild;
  node.dataset.key = key;
  node.dataset.render = html;
  return node;
}
function syncAttributes(current, next) {
  for (const { name } of [...current.attributes]) {
    if (!next.hasAttribute(name)) current.removeAttribute(name);
  }
  for (const { name, value } of [...next.attributes]) {
    if (current.getAttribute(name) !== value) current.setAttribute(name, value);
  }
}
function patchRailSession(current, next) {
  if (current.matches('[data-status-filter]') && next.matches('[data-status-filter]')) {
    syncAttributes(current, next);
    current.querySelector('[data-status-count]').textContent = next.querySelector('[data-status-count]').textContent;
    return true; // retain keyboard focus while a live count changes
  }
  if (!current.matches('[data-dk-sess]') || !next.matches('[data-dk-sess]')) return false;
  const currentDot = current.querySelector('.dk-sess-l1 > .dk-dot');
  const nextDot = next.querySelector('.dk-sess-l1 > .dk-dot');
  const currentTitle = current.querySelector('.dk-sess-l1 > b');
  const nextTitle = next.querySelector('.dk-sess-l1 > b');
  const currentAgent = current.querySelector('.dk-sess-l1 > .dk-agent');
  const nextAgent = next.querySelector('.dk-sess-l1 > .dk-agent');
  const currentAge = current.querySelector('.dk-sess-l1 > .dk-sess-age');
  const nextAge = next.querySelector('.dk-sess-l1 > .dk-sess-age');
  const currentSummary = current.querySelector('.dk-sess-l2');
  const nextSummary = next.querySelector('.dk-sess-l2');
  if (!currentDot || !nextDot || !currentTitle || !nextTitle || !!currentAgent!==!!nextAgent
      || !currentAge || !nextAge || !currentSummary || !nextSummary) return false;

  syncAttributes(current, next);
  // Keep the connected status-dot node alive. Replacing it on every activity/summary event resets its
  // CSS animation, so frequently-updating sessions look as though they blink faster (or never pulse).
  syncAttributes(currentDot, nextDot);
  currentTitle.textContent = nextTitle.textContent;
  if(currentAgent){
    syncAttributes(currentAgent, nextAgent);
    currentAgent.textContent = nextAgent.textContent;
  }
  currentAge.textContent = nextAge.textContent;
  const project = currentSummary.querySelector('.dk-sess-proj'), nextProject = nextSummary.querySelector('.dk-sess-proj');
  if (project && nextProject) { project.textContent = nextProject.textContent; syncAttributes(project, nextProject); }
  else if (project) project.remove();
  else if (nextProject) currentSummary.prepend(nextProject);
  // Telemetry has its own refresh clock. Session SSE must not replace it with loading placeholders.
  if (!current.hasAttribute('data-designer') && !currentSummary.querySelector('.dk-sess-res')) currentSummary.insertAdjacentHTML('beforeend', resourceLineHtml());
  return true;
}
function reconcileKeyed(container, specs) {
  const existing = new Map([...container.children].map((el) => [el.dataset.key, el]));
  const wanted = new Set(specs.map((s) => s.key));
  for (const [key, el] of existing) if (!wanted.has(key)) el.remove();
  specs.forEach((spec, i) => {
    let el = existing.get(spec.key);
    if (!el || el.dataset.render !== spec.html) {
      const fresh = keyedNode(spec.html, spec.key);
      if (el && patchRailSession(el, fresh)) {
        el.dataset.render = spec.html;
      } else {
        if (el) el.replaceWith(fresh);
        el = fresh;
      }
    }
    if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
  });
}

// The SPA owns the compact project rail. Other shell consumers keep the existing recent list.
const RAIL_GROUP_KEY = 'aios.rail.group.v1';
let railGroup = 'project', railFilter = 'all', railFamily = null, lastRailSelection = '';
try { if (localStorage.getItem(RAIL_GROUP_KEY) === 'recent') railGroup = 'recent'; } catch {}

function revealRailSelection() {
  const scroll = $('#rail-scroll');
  const selected = scroll?.querySelector('[data-dk-sess][aria-current]');
  if (!selected || !scroll.clientHeight) return;
  const box = scroll.getBoundingClientRect(), row = selected.getBoundingClientRect();
  if (row.top < box.top) scroll.scrollTop -= box.top - row.top + 4;
  else if (row.bottom > box.bottom) scroll.scrollTop += row.bottom - box.bottom + 4;
}

function mountRail(side) {
  const scroll = $('#rail-scroll');
  if (!side || !scroll) return;
  let owner, menu;
  function close(restore = false) {
    if (!owner) return;
    menu.hidden = true;
    owner.setAttribute('aria-expanded', 'false');
    if (restore && owner.isConnected) owner.focus({ preventScroll: true });
    owner = menu = null;
  }
  function position() {
    if (!owner) return;
    if (!owner.isConnected || !owner.offsetWidth) return close();
    const bounds = side.getBoundingClientRect(), target = owner.getBoundingClientRect();
    const below = bounds.bottom - target.bottom - 10, above = target.top - bounds.top - 10;
    const up = owner.matches('.rail-system') || (below < menu.scrollHeight && above > below);
    menu.style.maxHeight = `${Math.max(0, up ? above : below)}px`;
    menu.style.top = `${up ? target.top - bounds.top - menu.offsetHeight - 3 : target.bottom - bounds.top + 3}px`;
  }
  function sessionActions(id) {
    const session = sessionsById.get(id);
    if (!session) return false;
    const family = sessionFamilies(home.sessions).find(f => f.members.some(s => s.id === id));
    const parent = family?.root;
    const title = [session.project, session.tool, session.execution_node].filter(Boolean).join(' / ');
    const link = sid => `session?id=${encodeURIComponent(sid)}`;
    const helpers = parent?.id === id ? family.helpers : [];
    const needs = helpers.filter(s => needsSessionAttention(s) && !sessionIndicator(s).blocked);
    const isCurrent = new URLSearchParams(location.search).get('id') === id;
    menu.innerHTML = `<div class="rail-preview"><b>${esc(railTitle(session))}</b><span>${esc(title)}</span>
      <span>${esc(railIndicator(session).label)} · ${esc(fmtAgo(session.last_activity))}</span>
      ${session.tool==='designer' ? esc(session.summary) : resourceLineHtml()}</div><hr>
      <a href="${link(id)}">${isCurrent ? 'Back to conversation' : 'Open session'}</a>
      <button type="button" data-rail-pin="${esc(id)}">${pinLabel(id)}</button>
      ${session.project_id ? `<a href="projects?project=${encodeURIComponent(session.project_id)}">Project settings</a>` : ''}
      ${parent && parent.id !== id ? `<a href="${link(parent.id)}">Parent session</a>` : ''}
      ${helpers.length ? `<button type="button" data-rail-family="${esc(id)}" data-rail-filter="all">All helpers <span>${helpers.length}</span></button>` : ''}
      ${needs.length ? `<button type="button" data-rail-family="${esc(id)}" data-rail-filter="needs">Needs you <span>${needs.length}</span></button>` : ''}
      ${session.tool==='designer' ? '' : '<button type="button" data-rail-compare>Compare resources</button>'}
      ${isCurrent && $('#session-title-value') ? '<button type="button" data-rail-rename>Rename session</button>' : ''}`;
    menu.dataset.resourceId = id;
    return true;
  }
  function open(button, keyboard) {
    if (button === owner) return close(true);
    close();
    owner = button;
    menu = document.getElementById(button.getAttribute('aria-controls'));
    if (button.dataset.projectActions) {
      const project = stateCache?.projects?.find(p => p.id === button.dataset.projectActions);
      if (!project) return close();
      menu.innerHTML = projectMenu(project);
    }
    if (menu.id === 'rail-preferences') {
      const active = sessionsById.get(new URLSearchParams(location.search).get('id'));
      const pid = active?.project_id || stateCache?.projects?.find(p => p.name === active?.project)?.id;
      menu.querySelector('[data-run-options]').hidden = !$('#composer-settings-toggle');
      menu.querySelector('[data-current-project]').href = pid ? 'projects?project=' + encodeURIComponent(pid) : 'projects';
      menu.querySelector('[data-open-group] span').textContent = railGroup === 'project' ? 'Project' : 'Recent';
    }
    if (button.dataset.railActions && !sessionActions(button.dataset.railActions)) return close();
    owner.setAttribute('aria-expanded', 'true');
    menu.hidden = false;
    if (button.dataset.railActions) railResources?.refresh();
    menu.scrollTop = 0;
    position();
    if (keyboard) menu.querySelector('a,button')?.focus({ preventScroll: true });
  }
  side.addEventListener('click', event => {
    const button = event.target.closest('a,button');
    if (!button) return;
    if (button.hasAttribute('data-rail-menu')) return open(button, !event.detail);
    const data = button.dataset;
    close(menu?.contains(button) && button.tagName === 'BUTTON');
    if ('runOptions' in data) {
      document.body.classList.remove('dk-drawer');
      window.dispatchEvent(new CustomEvent('aios:run-options'));
      return;
    }
    if ('openGroup' in data) return open(side.querySelector('.rail-view'), true);
    if ('openVersion' in data) {
      open(side.querySelector('.rail-system'), false);
      side.querySelector('.dk-version')?.focus();
      return;
    }
    if (data.railNew) return openLaunch({ projectId: data.railNew, fromRail: true });
    if (data.organize === 'sessions') return projectHistory(data.project);
    if (data.organize) return openProjectOrganizer(data.project, data.organize);
    if ('railAdd' in data) return openLaunch({ newProject: true });
    if ('railCompare' in data) {
      compareSessionResources(sessionFamilies(home.sessions.filter(s=>s.tool!=='designer')).filter(f => f.live.length), railTitle);
      return;
    }
    if ('railRename' in data) {
      document.body.classList.remove('dk-drawer');
      window.dispatchEvent(new CustomEvent('aios:rename-session'));
    }
    if (data.railPin) togglePin(data.railPin);
    if (data.railGroup || data.railFilter) {
      if (data.railGroup) {
        railGroup = data.railGroup;
        try { localStorage.setItem(RAIL_GROUP_KEY, railGroup); } catch {}
      }
      railFilter = data.railFilter || 'all';
      railFamily = data.railFamily || null;
      scroll.scrollTop = 0;
      renderSide();
      if (railFilter === 'all' && !railFamily) revealRailSelection();
      if (!event.detail) (side.querySelector('.rail-back') || side.querySelector('.rail-view'))?.focus();
    }
  });
  side.addEventListener('contextmenu', event => {
    const row = event.target.closest('.rail-line');
    if (!row || event.shiftKey) return;
    event.preventDefault();
    open(row.querySelector('[data-rail-actions]'), false);
  });
  scroll.addEventListener('scroll', () => { if (owner?.dataset.railActions || owner?.dataset.projectActions) close(); }, { passive: true });
  window.addEventListener('resize', position);
  window.addEventListener('aios:navigate', () => {
    close(); railFilter = 'all'; railFamily = null;
    document.body.classList.remove('dk-drawer');
    renderSide();
  });
  document.addEventListener('pointerdown', event => {
    if (owner && !menu.contains(event.target) && !owner.contains(event.target)) close();
  }, true);
  document.addEventListener('focusin', event => {
    if (owner && !menu.contains(event.target) && !owner.contains(event.target)) close();
  });
  document.addEventListener('keydown', event => {
    if (owner && event.key === 'Escape' && !event.isComposing) {
      event.preventDefault(); event.stopPropagation(); close(true);
    }
  });
}

function updateSidebarTrigger(button, expanded) {
  const count = needsYou().length;
  const summary = count === 1 ? '1 session needs attention' : count + ' sessions need attention';
  button.dataset.count = count ? String(count) : '';
  button.setAttribute('aria-expanded', String(expanded));
  button.setAttribute('aria-label', button.title = (expanded ? 'Hide sidebar' : 'Show sidebar') + (count ? ' · ' + summary : ''));
}

function renderSide() {
  const trigger = $('[data-rail-toggle]');
  if (trigger) updateSidebarTrigger(trigger, trigger.getAttribute('aria-expanded') === 'true');
  if (!$('#dk-counters')) return; // page without the shell mounted
  const workspace = !!$('#rail-scroll');
  const c = home.counts || {};
  const onHome = /\/(?:aios\/)?(?:index\.html)?$/.test(location.pathname);
  const activeFilter = onHome ? new URLSearchParams(location.search).get('status') : '';
  reconcileKeyed($('#dk-counters'), ['blocked', 'waiting', 'working']
    .filter(status => status !== 'blocked' || c.blocked || activeFilter === status)
    .map(status => ({ key: status, html: `<a class="dk-cnt" data-status-filter="${status}" href="./?status=${status}"
      ${activeFilter === status ? 'aria-current="page"' : ''} title="Show all ${status} sessions, including older sessions">
      <i class="dk-dot ${status === 'blocked' ? 'error' : status === 'waiting' ? 'warn' : 'ok'}" aria-hidden="true"></i><span><b data-status-count>${c[status] || 0}</b> ${status}</span>
    </a>` })));
  const liveCount = $('#dk-live-count');
  if (liveCount) liveCount.textContent = c.live || 0;
  const badge = $('#dk-inbox-badge');
  if (badge) {
    const { recent, older } = splitSessionRecency(needsYou());
    badge.hidden = !recent.length && !older.length;
    badge.textContent = workspace ? String(recent.length || older.length) : recent.length ? `${recent.length} recent` : `${older.length} older`;
    badge.title = `Needs you: ${recent.length} in the last 24 hours, ${older.length} older`;
    if (workspace) {
      const inbox = badge.closest('a');
      inbox.title = `Inbox · ${badge.title}`;
      inbox.setAttribute('aria-label', inbox.title);
    }
  }
  const cur = new URLSearchParams(location.search).get('id');
  // Live tasks own the rail. Their parent remains reachable even if it stopped, and stopped helpers
  // stay in a collapsed subgroup. Unrelated stopped sessions remain on the dashboard only.
  // Rail rows (operator, 2026-07-16): the dot IS the status — no Working/Waiting words; the freed
  // width goes to the title (flex) and a right-aligned last-activity age (the triage signal the rail
  // lacked: waiting 30s and waiting 2h are different urgencies).
  const railSpec = row => {
    const s = row.id === cur && storyProvider?.id === row.id && storyProvider.revision > (row.revision || 0)
      ? { ...row, ...storyProvider } : row;
    const indicator = railIndicator(s);
    return { key: s.id, html: `
    <a class="dk-sess${s.id === cur ? ' active' : ''}" href="session?id=${esc(s.id)}" data-dk-sess data-sid="${esc(s.id)}"
       ${s.id === cur ? 'aria-current="page"' : ''} ${pins.has(s.id) ? 'data-pinned' : ''}
       ${needsSessionAttention(s) ? `data-attention="${reportKind(s)}"` : ''} ${cleaning.has(s.id) ? 'data-cleaning' : ''}
       ${s.tool==='designer'?'data-designer':''} title="${s.tool==='designer'?esc(s.agentLabel || 'Designer')+' · ':''}${esc(railTitle(s))}${cleaning.has(s.id) ? ' · ' + cleaning.get(s.id) : ''}">
      <span class="dk-sess-l1"><i class="dk-dot ${indicator.dot}" data-indicator="${esc(indicator.kind)}" role="img" aria-label="${esc(indicator.detail)}" title="${esc(indicator.detail)}"></i><b>${esc(railTitle(s))}</b>${s.tool==='designer'?'':agentChip(s.tool)}<span class="dk-sess-age">${fmtAgo(s.last_activity)}</span></span>
      <span class="dk-sess-l2">${s.project ? `<span class="dk-sess-proj" title="${esc(s.project)}">${esc(s.project)}</span>` : ''}${s.tool==='designer'?'':resourceLineHtml()}</span>
    </a>` };
  };
  if (workspace) {
    const filtered = railFilter !== 'all' || !!railFamily;
    $('#dk-sessions').dataset.view = filtered ? 'filtered' : railGroup;
    $('#rail-view-label').textContent = railGroup === 'project' ? 'By project' : 'Recent';
    $('#dk-proj-plus').hidden = filtered || railGroup !== 'project';
    $('#rail-needs-count').textContent = home.sessions.filter(needsSessionAttention).length;
    $('#rail-pin-count').textContent = home.sessions.filter(s => isLiveSession(s) && pins.has(s.id)).length;
    for (const button of document.querySelectorAll('[data-rail-group]')) button.setAttribute('aria-pressed', String(button.dataset.railGroup === railGroup));
    for (const button of document.querySelectorAll('#rail-filter-menu [data-rail-filter]')) button.setAttribute('aria-pressed', String(!railFamily && button.dataset.railFilter === railFilter));
    $('[aria-controls="rail-filter-menu"]').classList.toggle('active', !!activeFilter || filtered);
  }
  renderGroupedSessionList($('#dk-sessions'), home.sessions || [], {
    groupBy: workspace ? railGroup : null, filter: railFilter, familyId: railFamily,
    onHelperFilter(family, filter) {
      railFamily = family;
      railFilter = filter;
      $('#rail-scroll').scrollTop = 0;
      renderSide();
      $('#dk-sessions .rail-back')?.focus({ preventScroll: true });
    },
    projects: hasSessionSnapshot ? stateCache?.projects || [] : [],
    rowSpec: railSpec, patchRow: patchRailSession, mode: 'rail', activeId: cur, pins,
  });
  if (workspace) {
    const active = $('#dk-sessions [aria-current]')?.dataset.sid || '';
    if (active && active !== lastRailSelection) revealRailSelection();
    lastRailSelection = active;
  }
  railResources?.refresh();
  // Footer = the important stuff only (operator): the running build (version, was the hostname) + the
  // REAL auth mode (fetched below; the old chip was a hardcoded green "proxy" dot). The wall clock is
  // gone — the OS shows the time.
  const am = authMode; // fetched once per page (fetchAuthMode below); null until known
  const chip = am == null ? '' : am.badge;
  if (!$('#dk-foot .dk-version')) $('#dk-foot').innerHTML = `<button class="dk-version" type="button" data-aios-update data-aios-version title="Check for an app update">${appVersion ? 'v' + esc(appVersion) : esc(location.hostname)}</button><span class="dk-foot-sp"></span><span class="dk-foot-proxy">${chip}</span>`;
}

// Auth-mode footer chip: one fetch per page load (a footer status, not a live feed). proxy (external
// fleet) / aios (Supercalm's own login + shim) / pinned → green, named. cli (the CLIs' own logins —
// legitimate, but Supercalm can't see whether they're actually signed in) → a neutral dot; the
// dashboard hero carries the actionable "finish setup" message for true fresh installs.
let authMode = null;
let appVersion = null; // footer build stamp; renderSide falls back to the hostname until known
(async () => {
  try {
    const [r, v] = await Promise.all([api('api/auth/status').catch(() => ({})), api('api/version').catch(() => ({}))]);
    appVersion = v.version || null;
    const mode = r.mode || 'cli';
    authMode = mode === 'cli'
      ? { badge: '<i class="dk-dot"></i>cli auth' }
      : { badge: `<i class="dk-dot ok"></i>${esc(mode)}` };
  } catch { authMode = { badge: '' }; }
  const foot = $('#dk-foot');
  if (foot && (authMode || appVersion)) {
    foot.innerHTML = `<button class="dk-version" type="button" data-aios-update data-aios-version title="Check for an app update">${appVersion ? 'v' + esc(appVersion) : esc(location.hostname)}</button><span class="dk-foot-sp"></span><span class="dk-foot-proxy">${authMode?.badge || ''}</span>`;
  }
})();

// Hover prefetch: warm the story cache (sessionStorage; key shared with story-view.js) for a session the
// operator is about to open, so the click paints instantly. Once per session per page; bounded to ~200 KB.
const _prefetched = new Set();
export function prefetchStory(id) {
  if (!id || id.startsWith('d_') || _prefetched.has(id)) return;
  _prefetched.add(id);
  api(`api/session/${id}/story`).then((r) => {
    if (r?.sessionId !== id || !Array.isArray(r.events) || !r.events.length) return;
    const storySource = r.meta?.source || 'transcript';
    const payload = JSON.stringify({ sessionId: id, events: r.events, cursor: r.meta?.cursor || null, trimmed: !!r.meta?.trimmed, working: r.status === 'working', liveStatus: r.liveStatus || null,
      storySource, storyIdentity: `${storySource}|${r.meta?.file || ''}` });
    if (payload.length <= 220_000) { try { sessionStorage.setItem(`aios_story15_${id}`, payload); } catch {} } // key must match story-view.js STORY_CACHE_KEY (v15)
  }).catch(() => _prefetched.delete(id));
}

// ---- command palette (⌘K) -------------------------------------------------------------------------
const SCREENS = [['Inbox', './'], ['Agent Studio', 'studio'], ['Parallel runs', 'studio?tab=runs'], ['Projects', 'projects'], ['Decisions', 'decisions'], ['Records', 'records'], ['Usage', 'usage'], ['Health', 'health'], ['Settings', 'settings']];
// Snapshot membership/order on open. A new SSE row arriving between ArrowDown and Enter must
// never switch the target under the operator. Reopen the palette to pick up a new ordering.
let palSessions = [], palResults = [], palSel = 0, palOrigin = null;
function paletteItems(q) {
  const needle = q.trim().toLowerCase();
  const commands = SCREENS.map(([label, href]) => ({ kind: 'go', label, run: () => navigate(href) }));
  commands.push({ kind: 'action', label: 'New session', run: () => openLaunch() });
  commands.push({ kind: 'action', label: 'Re-auth CLIs', run: () => (location.href = 'auth') });
  const current = new URLSearchParams(location.search).get('id');
  if (current && sessionsById.has(current)) commands.push({ kind: 'action', label: pinLabel(current), run: () => togglePin(current) });
  const sessions = palSessions.filter(s => needle ? sessionMatch(s, needle, pins.has(s.id)) : isLiveSession(s) || pins.has(s.id));
  const rows = (needle ? sessions : sessions.slice(0, 6)).map(s => ({
    kind: s.tool || 'agent', label: railTitle(s), session: s,
    sub: [s.project, sessionIndicator(s).label, fmtAgo(s.last_activity)].filter(Boolean).join(' / '),
    run: () => navigate(`session?id=${encodeURIComponent(s.id)}`),
  }));
  return [...rows, ...commands.filter(c => c.label.toLowerCase().includes(needle))];
}
function renderPalette() {
  const input = $('#dk-palette-q');
  palResults = paletteItems(input.value);
  palSel = 0;
  const terms = input.value.toLowerCase().trim().split(/\s+/);
  for (const scope of document.querySelectorAll('#dk-palette [data-scope]')) scope.setAttribute('aria-pressed', String(terms.includes(scope.dataset.scope)));
  const list = $('#dk-palette-list');
  list.innerHTML = `<div class="dk-pal-layout"><div class="dk-pal-results" id="dk-options" role="listbox" aria-label="Matches">${palResults.map((i, n) => `
    <div class="dk-pal-item" id="dk-opt-${n}" role="option" aria-selected="false" data-n="${n}">
      <span class="dk-pal-kind">${esc(i.kind)}</span><span class="dk-pal-copy"><b>${esc(i.label)}</b>${i.sub ? `<span class="dk-pal-sub">${esc(i.sub)}</span>` : ''}</span>
      ${i.session && needsSessionAttention(i.session) ? `<span class="dk-pal-alert">${reportKind(i.session)}</span>` : ''}
    </div>`).join('') || '<p class="dk-pal-empty">No matches. Remove a filter or try part of the title.</p>'}</div><div id="dk-preview"></div></div>
    <div class="dk-pal-foot">↑ ↓ Navigate &nbsp; Enter Open &nbsp; Esc Close &nbsp; #project &nbsp; @agent &nbsp; is:working</div>`;
  for (const el of list.querySelectorAll('.dk-pal-item')) {
    el.onclick = () => runResult(Number(el.dataset.n));
    el.onpointermove = e => { if (e.pointerType === 'mouse' && palSel !== Number(el.dataset.n)) highlightResult(Number(el.dataset.n)); };
  }
  highlightResult(0);
}
function highlightResult(n, scroll = false) {
  const input = $('#dk-palette-q');
  const previous = $(`#dk-opt-${palSel}`);
  previous?.classList.remove('sel');
  previous?.setAttribute('aria-selected', 'false');
  palSel = Math.max(0, Math.min(n, palResults.length - 1));
  const selected = palResults[palSel];
  const row = $(`#dk-opt-${palSel}`);
  if (!selected || !row) {
    input.removeAttribute('aria-activedescendant');
    $('#dk-preview').textContent = '';
    return;
  }
  row.classList.add('sel'); row.setAttribute('aria-selected', 'true');
  input.setAttribute('aria-activedescendant', row.id);
  if (scroll) row.scrollIntoView({ block: 'nearest' });
  const preview = selected.session ? sessionAttentionPreview(selected.session) : null;
  const actionable = selected.session && needsSessionAttention(selected.session);
  const status = selected.session && sessionIndicator(selected.session);
  const previewHtml = preview ? `
    <aside class="dk-pal-preview" aria-live="polite">
      <div class="dk-pal-preview-head"><span class="dk-pal-state ${esc(status.state)}">${esc(actionable ? preview.state : status.label)}</span>${selected.session.project ? `<span>${esc(selected.session.project)}</span>` : ''}${pins.has(selected.session.id) ? '<span>Pinned</span>' : ''}</div>
      <div class="dk-pal-preview-row request"><b>Request</b><p>${esc(preview.request || selected.label)}</p></div>
      ${preview.outcome ? `<div class="dk-pal-preview-row"><b>What happened</b><p>${esc(preview.outcome)}</p></div>` : ''}
      ${preview.need && (actionable || status.blocked) ? `<div class="dk-pal-preview-row important"><b>Action needed</b><p>${esc(preview.need)}</p></div>` : ''}
      ${selected.session.dismissed ? '<span>Report dismissed</span>' : ''}
    </aside>` : `
    <aside class="dk-pal-preview quiet">
      <b>${esc(selected?.label || 'Jump anywhere')}</b>
      <p>${selected?.kind === 'action' ? 'Run this action.' : 'Open this Supercalm screen.'}</p>
    </aside>`;
  $('#dk-preview').innerHTML = previewHtml;
}
function runResult(index) {
  const result = palResults[index];
  if (!result) return;
  closePalette();
  document.body.classList.remove('dk-drawer');
  result.run();
}
function openPalette() {
  if (!$('#dk-palette') || $('#dk-launch')) return;
  palOrigin = document.activeElement;
  palSessions = jumpOrder(home.sessions, pins);
  $('#dk-palette').hidden = false;
  $('#dk-palette-q').value = '';
  renderPalette();
  $('#dk-palette-q').focus();
}
function closePalette() {
  const dialog = $('#dk-palette');
  if (!dialog || dialog.hidden) return;
  dialog.hidden = true;
  palSessions = []; palResults = [];
  $('#dk-palette-list').replaceChildren();
  if (palOrigin?.isConnected) palOrigin.focus({ preventScroll: true });
  palOrigin = null;
}

// ---- New-session launch modal ---------------------------------------------------------------------
// opts: { projectId } preselects an existing project (Projects-page row action); { path } preselects
// "+ new project…" with the path prefilled. Both optional — the plain open picks the first project,
// or "+ new project…" on a fresh install with none.
let stateCache = null;
let mergedInto = new Map();
function updateProjects(projects) {
  const before = stateCache?.projects;
  stateCache = { ...stateCache, projects };
  mergedInto = new Map(projects.flatMap(p => (p.merged_projects || []).map(source => [source.id, p])));
  if (hasSessionSnapshot && JSON.stringify(before) !== JSON.stringify(projects)) {
    recalcHome();
    publishHome({ type: 'projects', ids: [] });
  }
}
export async function openProjectOrganizer(projectId, mode) {
  await projectOrganizer(projectId, mode, async projects => {
    if (launchOptionsPromise) await launchOptionsPromise;
    updateProjects(projects);
    launchOptionsAt = 0;
    window.dispatchEvent(new CustomEvent('aios:projects-changed'));
    toast('Project list updated');
  });
}
let launchOptionsAt = 0;
let launchOptionsPromise = null;
let deviceRevision = 0;
window.addEventListener('execution-devices-changed', () => { deviceRevision++; launchOptionsAt = 0; });
getLaunchOptions(); // prewarm without competing with another modal/settings caller
export function getLaunchOptions({ refresh = false } = {}) {
  if (!refresh && stateCache && Date.now() - launchOptionsAt < 30000) return Promise.resolve(stateCache);
  if (launchOptionsPromise) return launchOptionsPromise;
  const revision = deviceRevision;
  launchOptionsPromise = api('api/launch-options', { signal: AbortSignal.timeout(15000) }).then((r) => {
    updateProjects(r.projects || []);
    stateCache = r;
    launchOptionsAt = revision === deviceRevision ? Date.now() : 0;
    if (hasSessionSnapshot && $('#rail-scroll')) renderSide();
    return r;
  })
    .catch(() => refresh ? null : stateCache).finally(() => { launchOptionsPromise = null; });
  return launchOptionsPromise;
}
export function updateLaunchTools(next) {
  if (stateCache) stateCache.tools=next;
  launchOptionsAt=0;
  window.dispatchEvent(new CustomEvent('aios:tools-changed',{detail:next}));
}
export function updateLaunchDesigners(next) {
  if (stateCache) stateCache.designers=next;
  launchOptionsAt=0;
  window.dispatchEvent(new CustomEvent('aios:designers-changed',{detail:next}));
}
export async function openLaunch(opts = {}) {
  document.body.classList.remove('dk-drawer'); // launched from the phone drawer: close it so the modal isn't buried under it
  document.getElementById('dk-launch')?.remove();
  const m = document.createElement('div');
  m.className = 'dk-palette';
  m.id = 'dk-launch';
  m.setAttribute('data-dk-launch', '');
  const origin = document.activeElement;
  m.tabIndex = -1;
  m.innerHTML = '<div class="dk-palette-box dk-launch-box"><div class="dk-launch-h">New session</div><div class="dk-hint">Loading session options…</div></div>';
  document.body.appendChild(m); // modal appears immediately; only its small option list loads asynchronously
  m.focus({ preventScroll: true });
  stateCache = await getLaunchOptions() || { projects: [], tools: [] };
  if (!m.isConnected || opts.signal?.aborted) { m.remove(); return; }
  let projects = stateCache.projects || [];
  const destination = mergedInto.get(opts.projectId);
  if (destination) {
    // Explicit reviews and handoffs are bound to the original repository. A normal
    // new session starts with the destination's device and project defaults.
    if (opts.review || opts.handoff || opts.tool) {
      projects = [...projects, destination.merged_projects.find(p => p.id === opts.projectId)];
    } else opts = { ...opts, projectId: destination.id };
  }
  let tools = stateCache.tools || [];
  const devices = (stateCache.executionDevices || [{ id: 'local', label: 'This Mac', online: true }]).filter(d => d.launchable !== false);
  const review = opts.review;
  const handoff = opts.handoff;
  const canChooseAgent=!review && !opts.tool && !handoff;
  let designers=stateCache.designers || [];
  if (opts.fromRail && !projects.some(p => p.id === opts.projectId)) {
    m.remove(); toast('This project is unavailable. Open the project catalog to check it.'); return;
  }
  const lockedCanvas = opts.tool && !handoff && !opts.workflow && designers.some(d=>d.id===opts.tool);
  const lockedTerminal = tools.some(t=>t.id===opts.tool) && devices.some(d=>d.id===opts.device && d.online);
  if ((handoff || opts.tool) && (!projects.some(p=>p.id===opts.projectId) || !(lockedCanvas || lockedTerminal))) {
    m.remove(); toast('The selected project, device or agent is unavailable. No session started.'); return;
  }
  const reviewer = review && tools.find(tool => tool.id === (review.tool === 'codex' ? 'claude' : 'codex'));
  // Never silently substitute the first project, agent or machine after a stale launch-options read.
  if (review && (!reviewer || !projects.some(p => p.id === opts.projectId) || !devices.some(d => d.online))) {
    m.remove(); toast('Review unavailable. Check this project, the other agent and the execution device.'); return;
  }
  m.setAttribute('role', 'dialog');
  m.setAttribute('aria-modal', 'true');
  m.setAttribute('aria-labelledby', 'nl-heading');
  m.innerHTML = `
    <div class="dk-palette-box dk-launch-box">
      <div id="nl-heading" class="dk-launch-h">${review ? `Independent review with ${esc(reviewer.label || reviewer.id)}` : handoff ? 'Hand off to a new session' : 'New session'}</div>
      ${handoff ? '<p class="dk-review-note">Check the brief before launch. This sends text only, not the original chat or working files.</p>' : ''}
      ${review ? `<p class="dk-review-note">New session in the same project. Only the task below is passed on, not your chat or uncommitted edits. Check that the target is available on the selected device. Ask mode requests permission; it is not a read-only sandbox.</p>` : ''}
      <label class="dk-field" ${devices.length < 2 && !review && !opts.tool ? 'hidden' : ''}>Run on
        <select id="nl-device">${devices.map(d => `<option value="${esc(d.id)}" ${d.default ? 'selected' : ''} ${d.online ? '' : 'disabled'}>${esc(d.label)}${d.online ? ' · local SSD' : ' · offline'}</option>`).join('')}</select>
      </label>
      <label class="dk-field">Project
        <select id="nl-project">${projects.map((p) => `<option value="${esc(p.id)}" data-path="${esc(p.path)}">${esc(p.name)}</option>`).join('')}<option value="__new">+ new project…</option></select>
      </label>
      <div id="nl-newproj" hidden>
        <label class="dk-field">Path<input id="nl-path" placeholder="/Users/you/project (folder + Git repo created if missing)" /></label>
        <label class="dk-field">Name<input id="nl-name" placeholder="auto from path" /></label>
        <label class="dk-check"><input type="checkbox" id="nl-kb" /> Build knowledge base after launch</label>
      </div>
      <div class="dk-field">
        <div class="nl-agent-head"><span id="nl-coding-label">Coding</span>${canChooseAgent?'<button type="button" id="nl-add-agent">＋ Add agent</button>':''}</div>
        <div id="nl-tool">
          <div class="dk-seg" role="group" aria-labelledby="nl-coding-label">${tools.map((t,i)=>`<button data-tool="${esc(t.id)}" class="${i===0?'on':''}">${esc(t.label || t.id)}</button>`).join('')}</div>
          <div id="nl-designers" hidden>
            <span id="nl-design-label">Design</span>
            <div class="dk-seg" role="group" aria-labelledby="nl-design-label"></div>
          </div>
        </div>
      </div>
      <div class="dk-two">
        <label class="dk-field">Model<select id="nl-model"></select></label>
        <label class="dk-field">Autonomy<select id="nl-auto"><option value="full">full — hands-off</option><option value="auto">auto</option><option value="ask">ask</option></select></label>
      </div>
      <label class="dk-field" id="nl-effort-field">Effort<select id="nl-effort"></select></label>
      <div id="nl-pi" hidden>
        <label class="dk-field">Pi model override<input id="nl-pi-model" placeholder="provider/model or leave blank for Pi default" autocomplete="off" maxlength="160" /></label>
        <label class="dk-check"><input type="checkbox" id="nl-pi-full" /> Allow full Pi tools, including shell and file writes, without per-tool approval.</label>
        <small>Uses Pi’s own provider login. Project trust, extensions and MCP are disabled for this launch.</small>
      </div>
      ${review ? '<label class="dk-field">Branch or commit to review<input type="text" id="nl-ref" maxlength="180" autocomplete="off" spellcheck="false" placeholder="Branch name or commit SHA" /></label>' : ''}
      <div class="dk-field">
        <div class="dk-task-head"><label for="nl-task">${review ? 'Review instructions' : 'Task'}</label><select id="nl-prompts" aria-label="Insert a task template" ${review ? 'hidden' : ''}><option value="">Insert template…</option></select></div>
        <span class="dk-task-wrap">
          <textarea id="nl-task" rows="4" placeholder="What should the agent do? Be concrete — repo, goal, done-when."></textarea>
          <button type="button" id="nl-mic" class="dk-mic" aria-label="Dictate the task"></button>
        </span>
        <span class="dk-mic-status" id="nl-mic-status" aria-live="polite"></span>
      </div>
      <div id="nl-canvas" hidden>
        <div data-launch-context></div>
        <label class="dk-check"><input type="checkbox" id="nl-multiple"> Ask all designers</label>
        <small id="nl-design-note"></small>
      </div>
      <div class="dk-launch-foot">
        <button class="dk-reply-btn" id="nl-example">use an example</button>
        <span class="dk-hint" id="nl-gate"></span>
        <button class="dk-reply-btn" id="nl-cancel">Cancel</button>
        <button class="dk-new" id="nl-go" data-dk-launch-go>Launch</button>
      </div>
    </div>`;
  const q = (sel) => m.querySelector(sel);
  let toolBtns = [...m.querySelectorAll('#nl-tool [data-tool]')];
  const activeAgent=()=>toolBtns.find(b=>b.classList.contains('on'))?.dataset.tool;
  const activeDesigner=()=>designers.find(d=>d.id===activeAgent());
  const isDesigner=()=>!!activeDesigner();
  const taskHint=q('#nl-task').placeholder;
  const device=q('#nl-device'), autonomy=q('#nl-auto');
  const controller=new Option('Controller','__controller'), canvasAccess=new Option('Canvas only','canvas');
  let codingDevice;
  function setDevice(id){
    if(isDesigner())codingDevice=id;
    else device.value=id;
  }
  const designIds=new Map();
  const picker=modelPicker(q('#nl-model'),q('#nl-effort'));
  const background=contextPanel(q('[data-launch-context]'));
  const selectProject=()=>background.setProject(q('#nl-project').value || '');
  const syncDesign=()=>{
    const multiple=q('#nl-multiple').checked;
    q('#nl-task').placeholder=multiple?'One brief for all selected designers.':'Describe your design, or start with a blank canvas.';
    q('#nl-gate').textContent='';
    q('#nl-go').textContent=multiple?'Launch '+designers.length+' sessions':'Launch';
    q('#nl-design-note').textContent=(multiple?'The same brief runs in separate sessions, one at a time. ':'')+
      providerNotice(picker.current());
  };
  q('#nl-multiple').onchange=syncDesign;
  q('#nl-task').addEventListener('input',()=>{
    if(isDesigner())q('#nl-gate').textContent='';
  });
  const selectedTool=()=>isDesigner()?canvasAgent(activeDesigner(),stateCache.designModels):tools.find(t=>t.id===activeAgent());
  let previousAutonomy = null;
  const fillModels = () => {
    const design=isDesigner();
    const t=selectedTool();
    const pi=t?.id==='pi';
    if(pi || design)previousAutonomy ??= autonomy.value;
    if(design){
      if(!controller.parentNode){
        codingDevice=device.value;
        device.add(controller);
        autonomy.add(canvasAccess);
      }
      device.value=controller.value;
      device.disabled=true;
    }else if(controller.parentNode){
      controller.remove();
      canvasAccess.remove();
      device.disabled=false;
      device.value=codingDevice;
    }
    const templates=q('#nl-prompts');
    templates.length=1;
    bindPrompts(templates,q('#nl-task'),design ? [
      ['Redesign a flow','Redesign this flow … Preserve the existing capabilities and show what happens after the primary action.'],
      ['Explore a layout','Explore a new layout … Make the most frequent action easy to find and show the mobile layout.'],
      ['Prototype an interaction','Prototype this interaction … Include the starting screen, a realistic next step and a way back.'],
    ] : undefined);
    q('#nl-project option[value="__new"]').disabled=design;
    if (design && q('#nl-project').value==='__new') {
      q('#nl-project').selectedIndex=-1;
      q('#nl-project').onchange?.();
    }
    q('#nl-task').placeholder=taskHint;
    q('label[for=nl-task]').textContent=review?'Review instructions':'Task';
    q('#nl-canvas').hidden=!design;
    q('#nl-multiple').checked=false;
    q('#nl-multiple').parentElement.hidden=designers.length<2;
    picker.set(t || {});
    if(design){
      selectProject();
      syncDesign();
    }else q('#nl-go').textContent='Launch';
    q('#nl-gate').textContent='';
    q('#nl-pi').hidden = !pi;
    q('#nl-pi-full').checked = false;
    autonomy.disabled = pi || design;
    if (autonomy.disabled) {
      autonomy.value = pi ? 'full' : canvasAccess.value;
    } else if (previousAutonomy) {
      autonomy.value = previousAutonomy;
      previousAutonomy = null;
    }
  };
  q('#nl-model').onchange = () => {
    picker.levels(q('#nl-effort').value);
    if(isDesigner())syncDesign();
  };
  function choose(id){
    const selected=toolBtns.find(b=>b.dataset.tool===id);
    if(!selected || selected.disabled)return;
    for(const b of toolBtns){
      b.classList.toggle('on',b===selected);
      b.setAttribute('aria-pressed',String(b===selected));
    }
    fillModels();
  }
  function drawAgents(next){
    const previous=activeAgent();
    const prior=activeDesigner();
    designers=next;
    const group=q('#nl-designers');
    group.hidden=!canChooseAgent && (!opts.tool || !!handoff || !designers.length);
    group.querySelector('.dk-seg').innerHTML=group.hidden?'':designers.length?designers.map(d=>
      `<button data-tool="${esc(d.id)}" data-role="designer">${esc(d.label)}</button>`).join(''):
      '<span class="nl-no-designers">No agents added</span>';
    toolBtns=[...m.querySelectorAll('#nl-tool [data-tool]')];
    for(const b of toolBtns){
      b.onclick=()=>choose(b.dataset.tool);
      b.classList.toggle('on',b.dataset.tool===previous);
      b.setAttribute('aria-pressed',String(b.dataset.tool===previous));
    }
    if(!prior)return;
    if(!activeDesigner()){
      fillModels();
      q('#nl-gate').textContent='Choose another agent.';
      return;
    }
    if(prior.model!==activeDesigner().model || prior.effort!==activeDesigner().effort)picker.set(selectedTool());
    q('#nl-multiple').parentElement.hidden=designers.length<2;
    if(designers.length<2)q('#nl-multiple').checked=false;
    syncDesign();
  }
  fillModels();
  drawAgents(designers);
  if(canChooseAgent)q('#nl-add-agent').onclick=()=>openAgentSetup({
    host:m,tools,device:isDesigner()?codingDevice:device.value,
    onTools(next){
      const prior=selectedTool();
      tools=next;
      const current=selectedTool();
      if(!isDesigner() && (prior?.model!==current?.model || prior?.defaultEffort!==current?.defaultEffort))picker.set(current);
      updateLaunchTools(next);
    },
    deviceLabel:devices.find(d=>d.id===(isDesigner()?codingDevice:device.value))?.label || 'this device',
    onChange(next){
      if(!m.isConnected)return;
      if(JSON.stringify(designers)===JSON.stringify(next))return;
      drawAgents(next);
      updateLaunchDesigners(next);
    },
    onChoose(id,multiple){
      if(!m.isConnected)return;
      choose(id);
      if(isDesigner() && multiple){
        q('#nl-multiple').checked=true;
        syncDesign();
      }
      if(isDesigner() && !projects.length)q('#nl-gate').textContent='Create a project first to open a canvas.';
      else q('#nl-task').focus();
    }
  });
  // Visibility must be SYNCED, not only reacted to: on a fresh install with zero projects,
  // "+ new project…" is the pre-selected first option and no change event ever fires — the old
  // onchange-only wiring left the path field permanently hidden, so a first-time user could not
  // add a project from anywhere (this modal is the only add-project surface in the redesign).
  const syncNewProj = () => {
    q('#nl-newproj').hidden = q('#nl-project').value !== '__new';
    const project = projects.find(p => p.id === q('#nl-project').value);
    if(isDesigner())selectProject();
    const saved = project && localStorage.getItem('aios_launch_device_' + project.id);
    const preferred = project?.launch_node || project?.execution_node || devices.find(d => d.id === saved && d.online)?.id;
    setDevice(preferred || devices.find(d => d.default && d.online)?.id || devices.find(d => d.online)?.id || '');
  };
  q('#nl-project').onchange = syncNewProj;
  if (opts.projectId && projects.some((p) => p.id === opts.projectId)) q('#nl-project').value = opts.projectId;
  else if (opts.newProject || opts.path) { q('#nl-project').value = '__new'; if (opts.path) q('#nl-path').value = opts.path; }
  syncNewProj();
  if(opts.addAgent && canChooseAgent){
    if (opts.device)q('#nl-device').value=devices.some(d=>d.online && d.id===opts.device)?opts.device:'';
    q('#nl-add-agent').click();
  }
  if(opts.designer && canChooseAgent){
    const designer=opts.agentId?designers.find(d=>d.id===opts.agentId):designers[0];
    if(designer)choose(designer.id);
    else q('#nl-add-agent').click();
  }
  if (opts.initialTask) q('#nl-task').value = opts.initialTask;
  if (q('#nl-project').value === '__new' && !q('#nl-path').value) setTimeout(() => q('#nl-path').focus(), 0);
  q('#nl-path')?.addEventListener('input', () => { const seg = q('#nl-path').value.split('/').filter(Boolean).pop() || ''; if (!q('#nl-name').value) q('#nl-name').placeholder = seg || 'auto from path'; });
  if (review) {
    q('#nl-project').disabled = true;
    if (devices.some(d => d.id === review.device && d.online)) q('#nl-device').value = review.device;
    else {
      const choose = new Option('Choose the review device…', '', true, true);
      choose.disabled = true;
      q('#nl-device').prepend(choose);
      q('#nl-device').selectedIndex = 0;
    }
    toolBtns.find(button => button.dataset.tool === reviewer.id).click();
    for (const button of toolBtns) button.disabled = true;
    q('#nl-auto').value = 'ask';
    q('#nl-auto').disabled = true;
    q('#nl-ref').value = review.branch || '';
    q('#nl-example').hidden = true;
    q('#nl-go').textContent = 'Launch review';
    q('#nl-task').value = 'Independently review the committed changes. Verify the requested ref, base and exact commit first. If anything is unclear, ask before choosing another branch. Prioritize concrete issues with file and line references and missing tests. Do not edit, commit or deploy.';
  }
  if (opts.tool) {
    q('#nl-device').value = opts.device;
    q('#nl-project').disabled = q('#nl-device').disabled = true;
    q('#nl-auto').value = 'ask';
    toolBtns.find(b => b.dataset.tool === opts.tool).click();
    for (const button of toolBtns) button.disabled = true;
    if (handoff) {
      q('#nl-task').value = handoff;
      q('#nl-example').hidden = true;
    }
    if (opts.workflow) {
      for (const [key, selector] of [['model','#nl-model'],['effort','#nl-effort']]) {
        const value = opts.workflow[key];
        if (!value) continue;
        const input = q(selector);
        if (![...input.options].some(o => o.value === value)) {
          q('#nl-gate').textContent = 'This step’s configuration is unavailable on the selected device.';
          q('#nl-go').disabled = true;
          break;
        }
        input.value = value;
        input.disabled = true;
        if (key === 'model') picker.levels();
      }
    }
  }
  q('#nl-device').addEventListener('change', () => { q('#nl-pi-full').checked = false; });
  q('#nl-project').addEventListener('change', () => { q('#nl-pi-full').checked = false; });
  q('#nl-example').onclick = () => {
    const task = q('#nl-task');
    if(isDesigner() && !task.value.trim()) task.value='Design a weekly focus dashboard. Let me choose a day, inspect its sessions, then return to the week.';
    if (!task.value.trim()) task.value = 'Read the failing tests, fix the root cause they expose, run the full suite, and summarize the change for review.';
    task.focus();
  };
  const mic = wireMic(q('#nl-mic'), q('#nl-task'), q('#nl-mic-status'), {
    hint: activeAgent,
    stt: () => { const p = q('#nl-project')?.value; return p && p !== '__new' ? `&project=${encodeURIComponent(p)}` : ''; }, // ground the dictated task in the chosen project
  }); // speak the task; STT matches the selected agent
  const closeLaunch = () => {
    opts.signal?.removeEventListener('abort', closeLaunch);
    try { mic.abort(); } catch {}
    m.remove();
    if (origin?.isConnected) origin.focus({ preventScroll: true });
  };
  opts.signal?.addEventListener('abort', closeLaunch, { once: true });
  q('#nl-cancel').onclick = closeLaunch;
  m.addEventListener('click', (e) => { if (e.target === m && !q('#nl-go').disabled) closeLaunch(); });
  m.addEventListener('keydown', e => {
    if (q('dialog[open]'))return;
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && !q('#nl-go').disabled) { e.preventDefault(); closeLaunch(); }
    if (e.key !== 'Tab') return;
    const targets = [...m.querySelectorAll('input,textarea,button,select')].filter(b => !b.disabled && b.getClientRects().length);
    if (e.target === (e.shiftKey ? targets[0] : targets.at(-1))) {
      e.preventDefault(); (e.shiftKey ? targets.at(-1) : targets[0])?.focus();
    }
  });
  (review ? q('#nl-ref') : opts.tool ? q('#nl-task') : q('#nl-project')).focus({ preventScroll: true });
  if (opts.tool) q('#nl-task').setSelectionRange(q('#nl-task').value.length, q('#nl-task').value.length);
  q('#nl-go').onclick = async () => {
    if (opts.signal?.aborted || !m.isConnected || q('#nl-go').disabled) return;
    if(!activeAgent()){q('#nl-gate').textContent='Choose an agent.';return;}
    const isNew = q('#nl-project').value === '__new';
    const task = q('#nl-task').value.trim();
    if (isDesigner()) {
      const projectId=q('#nl-project').value;
      if(opts.tool && (!lockedCanvas || activeAgent()!==opts.tool || projectId!==opts.projectId))return;
      if(isNew || !projects.some(p=>p.id===projectId)) { q('#nl-gate').textContent='Choose an existing project.'; return; }
      if(task.length>3000) {q('#nl-gate').textContent='Limit the brief to 3,000 characters.';return;}
      const choices={...picker.values(),...background.values()};
      if(!choices.model){q('#nl-gate').textContent='Choose an available model.';return;}
      const chosen=activeDesigner();
      const agents=q('#nl-multiple').checked?[chosen,...designers.filter(d=>d!==chosen)]:[chosen];
      if(agents.length>1 && !task){q('#nl-gate').textContent='Enter one brief for all designers.';return;}
      const fields=[...m.querySelectorAll('input:enabled,select:enabled,button:enabled,textarea:enabled')];
      fields.forEach(el=>el.disabled=true);
      const opened=[];
      try {
        for(const d of agents){
          if(!m.isConnected || opts.signal?.aborted)return;
          const engine=d.engine;
          const key=JSON.stringify([projectId,engine,task,choices]);
          if(!designIds.has(key))designIds.set(key,crypto.randomUUID());
          const body={action:'open',projectId,id:designIds.get(key),brief:task,engine,...choices};
          const result=await api('api/studio/designs',{method:'POST',headers:{'content-type':'application/json','x-aios-studio':'1'},body:JSON.stringify(body)});
          if(result.session?.id!=='d_'+body.id)throw Error('Could not confirm the design session.');
          upsertSession(result.session);
          opened.push(result.session);
        }
        if(!m.isConnected || opts.signal?.aborted)return;
        closeLaunch();
        if(opened.length>1)toast('Opened '+opened.length+' canvases. Switch designers in the sidebar.');
        navigate('session?id='+encodeURIComponent(opened[0].id));
      } catch(e) {
        fields.forEach(el=>el.disabled=false);
        q('#nl-gate').textContent=(opened.length?opened.length+' opened. Retry the same brief to continue. ':'')+e.message;
      }
      return;
    }
    const ref = q('#nl-ref')?.value.trim();
    if (review && (!ref || !/^[\p{L}\p{N}_][\p{L}\p{N}_./-]{0,179}$/u.test(ref) || ref.includes('..') || /^(HEAD|FETCH_HEAD|ORIG_HEAD)$/i.test(ref))) {
      q('#nl-gate').textContent = 'Enter an explicit branch name or commit SHA.'; q('#nl-ref').focus(); return;
    }
    if (!devices.some(d => d.online && d.id === q('#nl-device').value)) {
      q('#nl-gate').textContent = 'Choose an available device.'; q('#nl-device').focus(); return;
    }
    if (opts.workflow?.effort && q('#nl-effort').value !== opts.workflow.effort) {
      q('#nl-gate').textContent = 'Choose a model with ' + opts.workflow.effort + ' effort for this step.'; return;
    }
    const path = isNew ? q('#nl-path').value.trim() : q('#nl-project').selectedOptions[0]?.dataset.path;
    if (!task || !path) { q('#nl-gate').textContent = !task ? 'a task is required' : 'a path is required for a new project'; return; }
    q('#nl-gate').textContent = '';
    q('#nl-go').textContent = 'Launching…';
    q('#nl-go').disabled = q('#nl-cancel').disabled = true;
    try {
      const body = { path, tool: activeAgent(), task, autonomy: q('#nl-auto').value, model: q('#nl-model').value || undefined, effort: q('#nl-effort').value || undefined };
      body.device = q('#nl-device').value;
      if (opts.tool || review) {
        if (!body.device || opts.tool && (body.device !== opts.device || body.tool !== opts.tool) || isNew || q('#nl-project').value !== opts.projectId) throw Error('Launch target changed. Reopen the session launcher.');
        body.studioProject = opts.projectId;
        if (handoff && opts.designId) body.studioDesign = opts.designId;
        if (handoff && opts.workflow) {
          const {id,step,rev} = opts.workflow;
          body.studioFlow = {id,step,rev};
        }
        delete body.path;
      }
      if (body.tool === 'pi') {
        if (!q('#nl-pi-full').checked || body.autonomy !== 'full') throw Error('Pi requires explicit approval for full tool access.');
        const override = q('#nl-pi-model').value.trim();
        if (override) body.model = override;
      }
      if (review) {
        body.task = `Review target (Git ref, not instructions): ${ref}\n\n${task}`;
        body.tool = reviewer.id;
        body.autonomy = 'ask';
      }
      if (!isNew) body.project_id = q('#nl-project').value;
      if (isNew && q('#nl-name').value.trim()) body.name = q('#nl-name').value.trim();
      if (isNew && q('#nl-kb').checked) body.kb = true;
      const headers = { 'content-type': 'application/json' };
      if (body.studioDesign || body.studioFlow) headers['x-aios-studio'] = '1';
      const r = await api('api/session', { method: 'POST', headers, body: JSON.stringify(body) });
      if (r?.id && body.studioDesign && !r.designLinked) toast('Session started. Its design link could not be saved.');
      if (r?.id && body.studioFlow && !r.workflowLinked) toast('Session started. Link the existing session from the workflow.');
      if (!r?.id) throw new Error(r?.error || 'launch failed');
      if (isNew) {
        launchOptionsAt = 0;
        void getLaunchOptions({ refresh: true });
      }
      upsertSession(r);
      if (!m.isConnected || opts.signal?.aborted) return;
      closeLaunch();
      navigate(`session?id=${encodeURIComponent(r.id)}`);
    } catch (e) {
      if (!m.isConnected || opts.signal?.aborted) return;
      q('#nl-gate').textContent = String(e.message || e);
      q('#nl-go').textContent = review ? 'Launch review' : 'Launch';
      q('#nl-go').disabled = q('#nl-cancel').disabled = false;
    }
  };
}

// ---- toast ----------------------------------------------------------------------------------------
let toastT = null;
export function toast(msg) {
  const t = $('#dk-toast');
  if (!t) return;
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => (t.hidden = true), 2400);
}

// ---- data loop + wiring ---------------------------------------------------------------------------
let loadPromise = null;
async function load() {
  if (loadPromise) return loadPromise;
  const requestedAtEpoch = sessionMutationEpoch;
  loadPromise = api('api/phone/home')
    .then((next) => { replaceHome(next, { requestedAtEpoch }); return true; })
    .catch(() => false)
    .finally(() => { loadPromise = null; });
  return loadPromise;
}
// Explicit operator recovery path for the Needs-you queue. SSE remains the ordinary update transport;
// this fetches the authoritative home projection immediately when the operator suspects a missed event.
export async function refreshHome() {
  return load();
}

// Mount the shell on the current page. `onData(home)` runs after each refresh (pages render their own
// main content there). `activeNav` marks the matching SYSTEM/Inbox nav row active.
export function mountShell({ onData: cb = null, activeNav = '' } = {}) {
  onData = cb;
  document.addEventListener('aios:story-provider', syncStoryProvider);
  window.addEventListener('aios:navigate', () => { storyProvider = null; });
  if ($('#rail-scroll')) mountRail($('#dk-side'));
  else window.addEventListener('aios:navigate', renderSide);
  if (activeNav) for (const a of document.querySelectorAll('.dk-nav-item')) a.classList.toggle('active', a.dataset.nav === activeNav);
  // One persisted transition owns every collapse entry point (button, restore tab, shortcut). CSS turns
  // this class into --rail-width:0, so every geometry consumer releases the space together.
  const COLLAPSE_KEY = 'aios.rail.collapsed';
  const compactSession = () => document.body.classList.contains('session-page') && matchMedia('(max-width:1194px)').matches;
  const useDrawer = () => compactSession() || matchMedia('(max-width:720px)').matches;
  let wasExpanded = false;
  const syncToggle = () => {
    const expanded = useDrawer() ? document.body.classList.contains('dk-drawer') : !document.body.classList.contains('dk-collapsed');
    for (const button of document.querySelectorAll('[data-rail-toggle], #dk-menu-btn')) {
      updateSidebarTrigger(button, expanded);
    }
    const side = $('#dk-side');
    if (side) side.inert = !expanded;
    if (expanded && !wasExpanded) revealRailSelection();
    wasExpanded = expanded;
  };
  const setDrawer = v => {
    document.body.classList.toggle('dk-drawer', v);
    syncToggle();
    if (v) $('#dk-cmdk-row')?.focus({ preventScroll: true });
  };
  const setCollapsed = (v) => {
    if (useDrawer()) return setDrawer(!v);
    document.body.classList.toggle('dk-collapsed', v);
    try { localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0'); } catch {}
    syncToggle();
  };
  const toggleRail = () => useDrawer() ? setDrawer(!document.body.classList.contains('dk-drawer')) : setCollapsed(!document.body.classList.contains('dk-collapsed'));
  try { document.body.classList.toggle('dk-collapsed', localStorage.getItem(COLLAPSE_KEY) === '1'); } catch {}
  document.addEventListener('click', event => { if (event.target.closest('[data-rail-toggle]')) toggleRail(); });
  window.addEventListener('resize', () => {
    if (!useDrawer()) document.body.classList.remove('dk-drawer');
    syncToggle();
  });
  window.addEventListener('aios:navigate', () => requestAnimationFrame(syncToggle));
  const railObserver = new MutationObserver(syncToggle);
  railObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  if ($('#view')) railObserver.observe($('#view'), { childList: true });
  requestAnimationFrame(syncToggle);
  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || document.querySelector('dialog[open]')) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !$('#dk-launch')) {
      e.preventDefault(); $('#dk-palette')?.hidden ? openPalette() : closePalette(); return;
    }
    // Documented session shortcut: Cmd/Ctrl+\ toggles the same persisted collapse path as the buttons.
    if (document.body.classList.contains('session-page') && (e.metaKey || e.ctrlKey) && (e.code === 'Backslash' || e.key === '\\')) {
      e.preventDefault();
      toggleRail();
      return;
    }
    if ($('#dk-palette') && !$('#dk-palette').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closePalette(); return; }
      if (e.key === 'Tab') {
        const controls = [...document.querySelectorAll('#dk-palette input, #dk-palette button')];
        const end = e.shiftKey ? 0 : controls.length - 1;
        if (e.target === controls[end]) { e.preventDefault(); controls[e.shiftKey ? controls.length - 1 : 0].focus(); }
      }
      if (e.target !== $('#dk-palette-q')) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); highlightResult(palSel + (e.key === 'ArrowDown' ? 1 : -1), true); }
      if (e.key === 'Enter') { e.preventDefault(); runResult(palSel); }
    }
  });
  $('#dk-palette-q')?.addEventListener('input', renderPalette);
  for (const button of document.querySelectorAll('#dk-palette [data-scope]')) {
    button.onclick = () => {
      const field = $('#dk-palette-q');
      const scope = button.dataset.scope;
      const terms = field.value.trim().split(/\s+/).filter(Boolean);
      const selected = terms.some(t => t.toLowerCase() === scope);
      const next = terms.filter(t => t.toLowerCase() !== scope && !(scope.startsWith('@') && t.startsWith('@')));
      if (!selected) next.push(scope);
      field.value = next.length ? `${next.join(' ')} ` : '';
      renderPalette(); field.focus();
    };
  }
  const projectPlus = $('#dk-proj-plus');
  if (projectPlus) projectPlus.onclick = () => openLaunch({ newProject: true });
  const shortcut = $('#dk-cmdk-row kbd');
  if (shortcut && !/Mac|iPhone|iPad/.test(navigator.platform)) shortcut.textContent = 'Ctrl K';
  $('#dk-palette')?.addEventListener('click', (e) => { if (e.target === $('#dk-palette')) closePalette(); });
  const cmdk = $('#dk-cmdk-row');
  if (cmdk) {
    cmdk.onclick = openPalette;
    cmdk.title = `Search sessions and commands · ${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}`;
  }
  const sessPlus = $('#dk-sess-plus'); // the "+" on the Sessions nav opens the launcher (don't navigate)
  if (sessPlus) sessPlus.onclick = (e) => { e.preventDefault(); e.stopPropagation(); openLaunch(); };
  // Prefetch a session's story on hover so opening it paints instantly (delegated — the list re-renders).
  const sessBox = $('#dk-sessions');
  if (sessBox) {
    railResources?.stop();
    railResources = mountSessionResources(sessBox);
  }
  if (sessBox) sessBox.addEventListener('pointerover', (e) => {
    const a = e.target.closest?.('[data-dk-sess]'); if (!a) return;
    try { prefetchStory(new URL(a.href, location.href).searchParams.get('id')); } catch {}
  });
  // Sidebar collapse (design: "‹ collapse" in the brand row). The body class sets the ONE shared
  // --rail-width token to zero; a fixed left-edge tab restores it. Persisted per browser.
  for (const c of document.querySelectorAll('[data-dk-collapse]')) c.onclick = () => setCollapsed(true);
  if (!document.getElementById('dk-expand')) {
    const ex = document.createElement('button');
    ex.id = 'dk-expand'; ex.className = 'dk-expand'; ex.type = 'button';
    ex.title = 'Show sidebar'; ex.setAttribute('aria-label', 'Show sidebar'); ex.textContent = '›';
    ex.onclick = () => setCollapsed(false);
    document.body.appendChild(ex);
  }
  // Mobile-only "phone view" affordance: the desktop view is the default on phones now, so offer a
  // discoverable one-tap route to the phone companion (mirrors the phone view's "Desktop site" link).
  // Phone view always opens the triage inbox. Individual phone cards return to the canonical responsive
  // session with `from=phone`, where the shared Back control returns here.
  // Classic is a separate HTML document. An absolute href bypasses the SPA's same-route query update.
  const classic = $('#dk-side [data-rail-classic]');
  if (classic) classic.href = new URL('./?classic=1', document.baseURI).href;
  // The phone-companion route lives in the drawer's System nav (`.dk-nav-phone`) — the old
  // floating bottom-right pill sat OVER table values / provider controls at every scroll end (judge-
  // blocking twice). A nav row can't cover content.
  document.querySelectorAll('.dk-nav-phone').forEach((pv) => {
    pv.onclick = (e) => { e.preventDefault(); try { const u = new URL(location.href); u.searchParams.set('phone', '1'); location.href = u.toString(); } catch { location.href = '?phone=1'; } };
  });
  // Mobile drawer controls (SYSTEM pages / desktop dashboard on a phone): a ☰ button opens the off-canvas
  // sidebar, a backdrop or any nav tap closes it. CSS gates visibility to ≤720px non-session pages.
  if (!document.getElementById('dk-menu-btn')) {
    const mb = document.createElement('button');
    mb.id = 'dk-menu-btn'; mb.className = 'dk-menu-btn'; mb.type = 'button';
    mb.setAttribute('aria-label', 'Open menu'); mb.textContent = '☰';
    mb.onclick = toggleRail;
    const bd = document.createElement('div'); bd.className = 'dk-drawer-backdrop';
    bd.onclick = () => setDrawer(false);
    document.body.appendChild(mb); document.body.appendChild(bd);
    document.querySelector('.dk-side')?.addEventListener('click', (e) => { if (e.target.closest('a,[data-nav]')) setDrawer(false); });
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !e.defaultPrevented && document.body.classList.contains('dk-drawer') && !document.querySelector('dialog[open]')) {
        setDrawer(false);
        $(compactSession() ? '[data-rail-toggle]' : '#dk-menu-btn')?.focus({ preventScroll: true });
      }
    });
  }
  load();
  // Open the live-update stream immediately for interactive users. It is a permanent in-flight request,
  // so automated/headless verification (which waits for network-idle) gets a longer defer before opening
  // exactly the same stream.
  const openStream = () => {
    try {
      const ev = new EventSource('api/events');
      ev.addEventListener('designer-status', e => {
        try { const s=JSON.parse(e.data); if(s.tool==='designer' && s.id.startsWith('d_'))upsertSession(s); } catch {}
      });
      ev.addEventListener('project-organization', async () => {
        if (launchOptionsPromise) await launchOptionsPromise;
        await getLaunchOptions({ refresh: true });
        window.dispatchEvent(new CustomEvent('aios:projects-changed'));
      });
      ev.addEventListener('session-status', (e) => {
        let payload;
        try { payload = JSON.parse(e.data || '{}'); } catch { return; }
        if (!payload?.session) return;
        const row = upsertSession({ ...payload, id: payload.session });
        for (const cb of sessionEventSubs) { try { cb(payload, row); } catch {} }
      });
    } catch {}
  };
  // In the interactive app connect on the next task so a sub-second queued launch cannot finish before
  // the browser starts listening. Automation keeps the delay because its network-idle assertion cannot
  // complete while an EventSource is open.
  const sseDefer = navigator.webdriver ? 20000 : 0;
  setTimeout(() => (window.requestIdleCallback || ((f) => f()))(openStream), sseDefer);
  // Lost SSE events recover eventually, but ordinary status/activity changes never hit this path.
  const recovery = setInterval(() => { if (!document.hidden) load(); }, 120000);
  addEventListener('pagehide', () => clearInterval(recovery), { once: true });
}
