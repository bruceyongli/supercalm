import { escapeHtml as esc } from './common.js';
import { sessionFamilies, isLiveSession, needsSessionAttention } from './session-family.js';
import { splitSessionRecency, SESSION_RECENCY_WINDOW_MS } from './session-recency.js';
import { sessionIndicator, railIndicator, failedLaunch } from './session-indicator.js';
import { navigate } from './navigation.js';

const EXPANSION_KEY = 'aios.session-groups.v1';
let expansions = {};
try { const saved = JSON.parse(localStorage.getItem(EXPANSION_KEY) || '{}'); if (saved && typeof saved === 'object' && !Array.isArray(saved)) expansions = saved; } catch {}
const mounted = new WeakSet(), selected = new WeakMap(), initialOpen = new WeakMap();

function remember(key, open) {
  delete expansions[key]; expansions[key] = !!open;
  expansions = Object.fromEntries(Object.entries(expansions).slice(-256));
  try { localStorage.setItem(EXPANSION_KEY, JSON.stringify(expansions)); } catch {}
}

function showProjectHistory(button, rows, open) {
  rows.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
}

function nodeFor(spec) {
  const template = document.createElement('template'); template.innerHTML = spec.html.trim();
  const node = template.content.firstElementChild;
  node.dataset.key = spec.key; node.dataset.render = spec.html;
  return node;
}
// Session rows contain display-only elements. Patch in place so status pulses keep their phase.
function patchDisplay(current, next) {
  if (current.nodeType !== next.nodeType || current.nodeName !== next.nodeName) { current.replaceWith(next); return; }
  if (current.nodeType === 3) { if (current.data !== next.data) current.data = next.data; return; }
  if (current.nodeType !== 1) return;
  for (const attr of [...current.attributes]) if (!next.hasAttribute(attr.name)) current.removeAttribute(attr.name);
  for (const attr of next.attributes) if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
  const old = [...current.childNodes], fresh = [...next.childNodes];
  fresh.forEach((child, index) => old[index] ? patchDisplay(old[index], child) : current.appendChild(child));
  old.slice(fresh.length).forEach(child => child.remove());
}

// One keyed pool for the entire list, including Older and Stopped. Moving between these containers
// preserves the row, live CPU values, status dot, keyboard focus and disclosure state.
function reconcileTree(container, specs, patchRow) {
  const pool = new Map([...container.querySelectorAll('[data-key]')].map(node => [node.dataset.key, node]));
  const used = new Set();
  const focus = container.contains(document.activeElement) ? document.activeElement : null;
  function visit(target, items) {
    items.forEach((spec, index) => {
      let node = pool.get(spec.key);
      if (!node) { node = nodeFor(spec); spec.created?.(node); }
      else if (node.dataset.render !== spec.html) {
        const fresh = nodeFor(spec);
        if (!patchRow?.(node, fresh)) patchDisplay(node, fresh);
        node.dataset.render = spec.html;
      }
      used.add(spec.key);
      if (target.children[index] !== node) target.insertBefore(node, target.children[index] || null);
      spec.update?.(node);
      for (const [selector, children] of spec.slots || []) visit(node.querySelector(selector), children);
    });
  }
  visit(container, specs);
  for (const [key, node] of pool) if (!used.has(key)) node.remove();
  if (focus?.isConnected && document.activeElement !== focus) focus.focus({ preventScroll: true });
}

export function renderGroupedSessionList(container, sessions, {
  groupBy = null, projects = [], filter = 'all', familyId = null, onHelperFilter = null,
  rowSpec, patchRow = null, mode = 'rail', activeId = null, stoppedExpanded = false, onStoppedToggle = null, pins = null,
} = {}) {
  if (!container) return;
  if (!mounted.has(container)) {
    mounted.add(container);
    // Touch browsers can retarget a tap in the gutter to the nearest link or
    // disclosure, even adjusting click.clientX. Check the original pointer instead.
    let gutter = null;
    container.addEventListener('pointerdown', event => {
      gutter = null;
      if (event.pointerType !== 'touch') return;
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      if (hit?.matches('.rail-family-line,.rail-family-line .dk-helper-alerts')) {
        gutter = hit.closest('[data-agent-family]');
      }
    }, true);
    container.addEventListener('click', event => {
      const missed = gutter;
      gutter = null;
      if (event.detail && missed?.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }, true);
    // Native `toggle` is queued: an immediate navigation can happen before it saves.
    // Commit the user's choice in the click (also emitted by Enter/Space), while
    // retaining toggle for programmatic opening and the telemetry visibility hook.
    container.addEventListener('click', event => {
      const history = event.target.closest?.('.rail-history');
      if (history && !event.defaultPrevented && !event.button) {
        event.preventDefault(); // The parent summary controls the whole project.
        const project = history.closest('.rail-project');
        const rows = project.querySelector('.rail-history-rows');
        showProjectHistory(history, rows, !project.open || rows.hidden);
        project.open = true;
        rows.dispatchEvent(new Event('toggle')); // Refresh visible resource metrics.
        return;
      }
      const summary = event.target.closest?.('summary');
      const details = summary?.parentElement;
      const key = details?.dataset?.agentDisclosure;
      if (!key || event.defaultPrevented || event.button > 0 || event.target.closest?.('a,button,input,select,textarea')) return;
      event.preventDefault();
      details.open = !details.open;
      remember(key, details.open);
    });
    container.addEventListener('toggle', event => {
      const key = event.target?.dataset?.agentDisclosure;
      // Native toggle also fires for initially open groups. Do not evict saved user
      // preferences by writing a default for every project at startup.
      if (initialOpen.has(event.target)) {
        const initial = initialOpen.get(event.target);
        initialOpen.delete(event.target);
        if (initial === event.target.open) return;
      }
      if (key) remember(key, event.target.open);
    }, true);
  }
  const selection = JSON.stringify([activeId, groupBy, filter, familyId,
    projects.map(p => [p.id, p.parent_id, p.merged_projects?.map(child => child.id)])]);
  const followSelected = selected.get(container) !== selection;
  if (activeId && !sessions.some(s => s.id === activeId)) selected.delete(container);
  else selected.set(container, selection);
  const workspace = mode === 'rail' && !!groupBy;
  const all = sessionFamilies(sessions);
  const live = all.filter(f => f.live.length);
  const stopped = all.filter(f => !f.live.length);
  const row = s => {
    const link = { ...rowSpec(s), key: `row:${s.id}` };
    if (!workspace) return link;
    // Keep the action outside the link so native navigation and keyboard focus both work.
    return {
      key: `line:${s.id}`,
      html: `<div class="rail-line"><div data-rail-link></div>
        <button type="button" class="rail-icon" data-rail-actions="${esc(s.id)}" data-rail-menu
          aria-controls="rail-session-menu" aria-expanded="false" title="Session actions">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h.01M10 10h.01M16 10h.01" stroke-width="3"/></svg>
        </button></div>`,
      update(node) {
        node.querySelector('[data-rail-actions]').setAttribute('aria-label', `Session actions for ${s.title || s.id}`);
      },
      slots: [['[data-rail-link]', [link]]],
    };
  };
  const restoreDisclosure = (node, key) => { node.dataset.agentDisclosure = key; node.open = expansions[key] === true; };
  const familySpec = family => {
    if (!family.helpers.length) return row(family.root);
    const active = family.helpers.filter(isLiveSession), inactive = family.helpers.filter(s => !isLiveSession(s));
    const needs = family.helpers.filter(s => needsSessionAttention(s) && !sessionIndicator(s).blocked);
    const blocked = family.helpers.filter(s => sessionIndicator(s).blocked);
    const alerts = '<span class="dk-helper-alerts"><button type="button" data-helper-needs></button><button type="button" data-helper-blocked></button></span>';
    return {
      key: `family:${family.id}`,
      html: `<section class="dk-agent-group" data-agent-family="${esc(family.id)}">
        ${workspace ? `<div class="rail-family-line"><div data-agent-root></div>${alerts}</div>` : '<div data-agent-root></div>'}
        <details class="dk-agent-helpers"><summary><span data-helper-count></span>${workspace ? '' : alerts}</summary>
          <div class="dk-agent-children" data-agent-active></div>
          <details class="dk-agent-stopped"><summary>Stopped helpers <span data-helper-stopped-count></span></summary><div class="dk-agent-children" data-agent-stopped></div></details>
        </details>
      </section>`,
      created(node) {
        restoreDisclosure(node.querySelector('.dk-agent-helpers'), `${mode}:${family.id}`);
        restoreDisclosure(node.querySelector('.dk-agent-stopped'), `${mode}:stopped:${family.id}`);
      },
      update(node) {
        if (workspace) {
          const count = node.querySelector('[data-helper-count]');
          count.dataset.count = family.helpers.length;
          const summary = count.parentElement;
          summary.title = `Show or hide ${family.helpers.length} ${family.helpers.length === 1 ? 'helper' : 'helpers'}`;
          summary.setAttribute('aria-label', summary.title);
          node.querySelector('.dk-helper-alerts').hidden = !needs.length && !blocked.length;
          node.toggleAttribute('data-multiple-alerts', !!needs.length && !!blocked.length);
        }
        node.querySelector('[data-helper-count]').textContent = `${family.helpers.length} ${family.helpers.length === 1 ? 'helper' : 'helpers'}`;
        for (const [type, rows, label] of [['needs', needs, 'needs you'], ['blocked', blocked, 'blocked']]) {
          const button = node.querySelector(`[data-helper-${type}]`);
          button.textContent = rows.length ? `${rows.length} ${label}` : '';
          button.hidden = !rows.length;
          if (workspace) {
            button.dataset.count = rows.length;
            // Keep a helper request on its own button, separate from the parent's state.
            const requests = rows.filter(s => ['decision', 'action'].includes(railIndicator(s).kind));
            button.toggleAttribute('data-needs-input', requests.length > 0);
          }
          const showGroup = workspace && rows.length > 1 && onHelperFilter;
          const action = showGroup ? 'Show helpers' : rows.length ? `Open ${rows[0].title || rows[0].id}` : '';
          button.title = workspace && rows.length ? `${type === 'needs' ? 'Needs you' : 'Blocked'} · ${action}` : action;
          if (workspace) {
            const priority = button.hasAttribute('data-needs-input') ? ' · Reply or action needed' : '';
            button.title += priority;
            button.setAttribute('aria-label', `${rows.length} ${label}${priority} · ${action}`);
          }
          button.onclick = event => {
            event.preventDefault(); event.stopPropagation();
            if (showGroup) return onHelperFilter(family.id, type);
            if (rows.length) navigate(`session?id=${encodeURIComponent(rows[0].id)}`);
          };
        }
        node.querySelector('[data-helper-stopped-count]').textContent = inactive.length;
        node.querySelector('.dk-agent-stopped').hidden = !inactive.length;
        if (followSelected && family.helpers.some(s => s.id === activeId)) {
          node.querySelector('.dk-agent-helpers').open = true;
          if (inactive.some(s => s.id === activeId)) node.querySelector('.dk-agent-stopped').open = true;
        }
      },
      slots: [['[data-agent-root]', [row(family.root)]], ['[data-agent-active]', active.map(row)], ['[data-agent-stopped]', inactive.map(row)]],
    };
  };
  // A pin promotes a whole family, never a copy of a helper outside its original context.
  const pinned = pins?.size ? live.filter(f => f.members.some(s => pins.has(s.id))) : [];
  const promoted = new Set(pinned.map(f => f.id));
  const { recent, older } = splitSessionRecency(live.filter(f => !promoted.has(f.id)));
  const specs = [];
  const olderSpec = rows => ({
    key: 'older:live',
    html: `<details class="dk-older ${mode === 'rail' ? 'dk-older-rail' : ''}" id="${mode === 'rail' ? 'dk-older-side' : 'dk-older-live'}"><summary>Older sessions <span data-older-count></span></summary><div class="dk-sessions" data-older-rows></div></details>`,
    update(node) {
      node.querySelector('[data-older-count]').textContent = rows.reduce((n, family) => n + family.live.length, 0);
      if (followSelected && rows.some(f => f.members.some(s => s.id === activeId))) node.open = true;
    },
    slots: [['[data-older-rows]', rows.map(familySpec)]],
  });
  if (workspace && (filter !== 'all' || familyId)) {
    const members = familyId ? all.find(f => f.id === familyId)?.helpers || [] : sessions.filter(isLiveSession);
    const results = members.filter(s => {
      if (filter === 'blocked') return sessionIndicator(s).blocked;
      if (filter === 'needs') return needsSessionAttention(s) && (!familyId || !sessionIndicator(s).blocked);
      if (filter === 'pinned') return pins?.has(s.id);
      return true;
    });
    const label = { blocked: 'Blocked helpers', needs: 'Needs you', pinned: 'Pinned' }[filter] || 'All helpers';
    specs.push({ key: 'filter:back', html: `<button type="button" class="rail-back" data-rail-filter="all">← ${label} <span>${results.length}</span></button>` }, ...results.map(row));
    if (!results.length) specs.push({ key: 'filter:empty', html: '<div class="dk-empty-side">No matching sessions</div>' });
  } else if (workspace && groupBy === 'project') {
    // An explicit parent owns its family, including helpers that run in temporary checkouts.
    // Project names are display labels only. Legacy rows without IDs never get a guessed target.
    const groups = new Map();
    function group(id, name) {
      const key = id ? `id:${id}` : `legacy:${name || ''}`;
      if (!groups.has(key)) groups.set(key, { key, id, name: name || 'No project', current: [], older: [] });
      return groups.get(key);
    }
    const projectNames = new Map(projects.map(p => [p.id, p.name]));
    const old = new Set(older);
    for (const family of live) {
      const { project_id: id, project: name } = family.root;
      const g = group(id, projectNames.get(id) || name);
      (old.has(family) ? g.older : g.current).push(family);
    }
    // Registered projects with no live session remain launchable, after projects with activity.
    for (const p of projects) if (p.id) group(p.id, p.name);
    const roots = [];
    const byId = new Map(projects.map(p => [p.id, p]));
    for (const g of groups.values()) {
      const parent = groups.get('id:' + byId.get(g.id)?.parent_id);
      if (parent) (parent.children ??= []).push(g);
      else roots.push(g);
    }
    function projectSpec({ key, id, name, current, older: history, children = [] }) {
      current.sort((a,b) => Number(promoted.has(b.id)) - Number(promoted.has(a.id)));
      const nested = children.map(projectSpec);
      const members = [...current, ...history].flatMap(f => f.members).concat(nested.flatMap(s => s.members));
      const disclosure = `rail:project:${key}`;
      // Keep single older families and projects with only older sessions directly accessible.
      const grouped = current.length > 0 && history.length > 1;
      const content = (grouped ? current : current.concat(history)).map(familySpec);
      const historyId = 'rail-history-' + encodeURIComponent(key);
      if (!content.length && !nested.length && id) content.push({ key: `start:${key}`, html: `<button type="button" class="rail-start" data-rail-new="${esc(id)}">Start a session</button>` });
      return {
        members,
        key: `project:${key}`,
        html: `<details class="rail-project"><summary>
          <svg class="rail-caret" viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5"/></svg>
          <${id ? `a href="projects?project=${encodeURIComponent(id)}"` : 'span'} class="rail-project-name">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 5a1.5 1.5 0 0 1 1.5-1.5H8L10 6h6.5A1.5 1.5 0 0 1 18 7.5v7a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 14.5z"/></svg><span></span>
          </${id ? 'a' : 'span'}>
          <small data-rail-pending></small>
          <button type="button" class="rail-history" aria-controls="${historyId}" aria-expanded="false" hidden>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2.7 7.4M3 5v6h6M12 7v5l3 2"/></svg><span></span>
          </button>
          ${id ? `<button type="button" class="rail-icon" data-project-actions="${esc(id)}" data-rail-menu aria-controls="rail-project-menu" aria-expanded="false"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h.01M10 10h.01M16 10h.01" stroke-width="3"/></svg></button>` : ''}
          ${id ? `<button type="button" class="rail-icon" data-rail-new="${esc(id)}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v14M3 10h14"/></svg></button>` : ''}
        </summary><div data-project-rows></div><div class="rail-history-rows dk-sessions" id="${historyId}" hidden></div><div data-project-children></div></details>`,
        created(node) {
          node.dataset.agentDisclosure = disclosure;
          node.open = expansions[disclosure] ?? (!!current.length || !!nested.length);
          if (node.open) initialOpen.set(node, true);
        },
        update(node) {
          const title = node.querySelector('.rail-project-name');
          title.querySelector('span').textContent = name;
          title.title = id ? `Open ${name} settings` : name;
          const add = node.querySelector('[data-rail-new]');
          const actions = node.querySelector('[data-project-actions]');
          if (actions) {
            actions.hidden = !byId.has(id);
            actions.setAttribute('aria-label', actions.title = `Project actions for ${name}`);
          }
          if (add) add.setAttribute('aria-label', add.title = `New session in ${name}`);
          const pending = members.filter(needsSessionAttention).length;
          node.querySelector('[data-rail-pending]').textContent = pending ? `${pending} need you` : '';
          if (followSelected && members.some(s => s.id === activeId)) node.open = true;
          const button = node.querySelector('.rail-history');
          const rows = node.querySelector('.rail-history-rows');
          const wasGrouped = !button.hidden;
          button.hidden = !grouped;
          if (!grouped) {
            if (wasGrouped) showProjectHistory(button, rows, false);
            return;
          }
          const count = history.reduce((n, family) => n + family.live.length, 0);
          button.querySelector('span').textContent = count;
          button.setAttribute('aria-label', button.title = `Older sessions in ${name} (${count})`);
          if ((followSelected || !wasGrouped) && history.some(f => f.members.some(s => s.id === activeId))) {
            showProjectHistory(button, rows, true);
          }
        },
        slots: [['[data-project-rows]', content], ['.rail-history-rows', grouped ? history.map(familySpec) : []], ['[data-project-children]', nested]],
      };
    }
    specs.push(...roots.map(projectSpec));
  } else {
    if (pinned.length) {
      specs.push({ key: 'pins:heading', html: '<div class="dk-group-caption">Pinned</div>' }, ...pinned.map(familySpec));
      if (recent.length) specs.push({ key: 'recent:heading', html: '<div class="dk-group-caption">Recent</div>' });
    }
    specs.push(...recent.map(familySpec));
    if (older.length) specs.push(olderSpec(older));
  }
  if (mode === 'rail' && filter === 'all' && !familyId) {
    // A new task that never reached its agent is not an intentionally stopped session.
    // Keep its retry reachable without counting it as running or duplicating it in Needs You.
    const failed = stopped.flatMap(f=>f.members).filter(s=>failedLaunch(s) && s.started_at >= Date.now()-SESSION_RECENCY_WINDOW_MS);
    if (failed.length) specs.push({key:'failed-launch:header',html:'<div class="dk-sec-row dk-sec-row-sub">Launch failed</div>'}, ...failed.map(row));
  }
  if (mode !== 'rail' && stopped.length) {
    specs.push({ key: 'stopped:header', html: `<div class="dk-sec-row dk-sec-row-sub">STOPPED · ${stopped.reduce((n, f) => n + f.members.length, 0)}</div>` });
    specs.push(...(stoppedExpanded ? stopped : stopped.slice(0, 10)).map(familySpec));
    if (stopped.length > 10) specs.push({ key: 'stopped:toggle', html: `<button class="dk-show-more" data-dk-stopped-toggle>${stoppedExpanded ? 'show fewer' : `show all ${stopped.length} stopped tasks`}</button>` });
  }
  if (!specs.length && mode === 'rail') specs.push({ key: 'empty', html: '<div class="dk-empty-side">No live sessions</div>' });
  reconcileTree(container, specs, patchRow);
  const toggle = container.querySelector('[data-dk-stopped-toggle]');
  if (toggle) toggle.onclick = onStoppedToggle;
}

export function parentContextHtml(session, sessions) {
  if (!session?.parent_session_id || session.parent_session_id === session.id) return '';
  const parent = sessions.find(s => s.id === session.parent_session_id);
  const label = String(parent?.title || parent?.project || session.parent_session_id).trim().split('\n')[0];
  return `<div class="dk-parent-context">Helper for <a href="session?id=${esc(session.parent_session_id)}" title="${esc(label)}">${esc(label)}</a></div>`;
}
