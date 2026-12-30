// Project catalog and addressable project settings. Each render owns its DOM subtree so a slow
// response for one project can never update the next project's controls.
import { api, escapeHtml as esc, fmtAgo } from '../common.js';
import { getHome, getLaunchOptions, openLaunch, openProjectOrganizer, subscribeHome } from '../shell.js';
import { projectSettings } from './project-settings.js';
import { chatGPTAgent } from '../agent-identity.js';

function graphInfo(p) {
  if (p.status === 'error') return 'Index unavailable';
  if (p.status !== 'ready') return 'No code graph yet';
  return (p.counts?.file || 0) + ' files · ' + (p.counts?.route || 0) + ' routes' +
    (p.indexed_at ? ' · Indexed ' + fmtAgo(p.indexed_at) + ' ago' : '') + (p.stale ? ' · Head changed' : '');
}

function graphControls(p) {
  return `<div class="pj-graph">
    <div><b>Code graph</b><span title="${esc((p.stale_reasons || []).join(', '))}" data-pj-counts>${graphInfo(p)}</span></div>
    <button data-pj-index="${esc(p.project_id)}">${p.status === 'ready' ? 'Re-index' : 'Index repo'}</button>
  </div>`;
}

let unsubscribe;
function projectActivity() {
  const counts = new Map();
  for (const s of getHome().sessions || []) {
    const count = counts.get(s.project_id) || { total: 0, live: 0 };
    count.total++;
    if (['starting', 'working', 'waiting'].includes(s.status)) count.live++;
    counts.set(s.project_id, count);
  }
  return counts;
}

// The sidebar combines registered sessions, merged projects and browser-only
// Desktop links. Only the first set belongs to this project's transfer.
function updateMigrationScope(host, id) {
  const note = host.querySelector('[data-hm-outside]');
  if (!note) return;
  let desktop = 0;
  const merged = new Map();
  for (const row of getHome().sessions || []) {
    if (row.project_id !== id) continue;
    if (row.original_project_id) merged.set(row.original_project_id, (merged.get(row.original_project_id) || 0) + 1);
    else if (row.tool === chatGPTAgent.id) desktop++;
  }
  const items = [...merged].map(([source,n]) =>
    `<a href="projects?project=${encodeURIComponent(source)}&amp;tab=host%20device%20migration">${esc(note.projectNames?.get(source) || source)} (${n}) ↗</a>`);
  if (desktop) items.push(desktop + ' linked desktop chat' + (desktop === 1 ? '' : 's'));
  const label = items.length ? 'Grouped in the sidebar, outside this move · ' + items.join(' · ') : '';
  if (note.scopeLabel === label) return;
  note.scopeLabel = label;
  note.hidden = !label;
  note.innerHTML = label;
}

function updateActivity(host) {
  if (!host.isConnected) return;
  const counts = projectActivity();
  for (const el of host.querySelectorAll('[data-pj-live]')) {
    const { live = 0, total = 0 } = counts.get(el.dataset.pjLive) || {};
    if (el.closest('.pj-crumb')) {
      updateMigrationScope(host, el.dataset.pjLive);
      el.textContent = total + ' session' + (total === 1 ? '' : 's') + (live ? ' · ' + live + ' live' : '');
    } else {
      el.hidden = !live;
      el.textContent = live ? live + ' live' : '';
      const button = el.closest('[data-pj-row]').querySelector('[data-pj-delete]');
      if (button.dataset.deleting || button.hasAttribute('data-linked')) continue;
      button.disabled = !!live;
      button.title = live ? 'Stop live sessions before deleting' : 'Delete project';
    }
  }
}

function projectRow(p, linked = false) {
  const href = 'projects?project=' + encodeURIComponent(p.project_id);
  return `
    <article class="pj-row" data-pj-row="${esc(p.project_id)}">
      <div class="pj-main">
        <div class="pj-l1">
          <a href="${href}">${esc(p.name)}</a>
          <span data-pj-live="${esc(p.project_id)}" hidden></span>
          ${p.lifecycle === 'temporary' ? '<span>temporary · auto-clean</span>' : ''}
        </div>
        <div class="pj-path" title="${esc(p.path)}">${esc(p.path)}</div>
        ${p.parent_id ? `<button class="pj-undo" data-organize="undo" data-project="${esc(p.project_id)}">Undo move</button>` : ''}
        ${p.merged_projects?.length ? `<details class="pj-sources"><summary>Merged projects (${p.merged_projects.length})</summary>
          ${p.merged_projects.map(m => `<div><a href="projects?project=${encodeURIComponent(m.id)}">${esc(m.name)}</a>
            <button class="pj-undo" data-organize="undo" data-project="${esc(m.id)}">Undo merge</button></div>`).join('')}</details>` : ''}
        ${graphControls(p)}
        <a class="pj-attention" href="${href}&amp;tab=directory" data-pj-gap hidden></a>
        <a class="pj-attention" href="${href}&amp;tab=release" data-pj-release-state hidden></a>
      </div>
      <div class="pj-actions">
        <a class="pj-btn" href="${href}">Settings</a>
        <button data-pj-launch="${esc(p.project_id)}">New session</button>
        ${p.lifecycle === 'temporary' ? '' : `<button data-organize="merge" data-project="${esc(p.project_id)}">Organize</button>`}
        <button class="pj-delete" data-pj-delete="${esc(p.project_id)}" ${linked ? 'data-linked title="Undo project links before deleting"' : ''} disabled>Delete</button>
      </div>
    </article>`;
}

async function catalog(host, force = false) {
  const ticket = host.catalogTicket = Symbol();
  const [health, options] = await Promise.all([api(`api/product/health${force ? '?fresh=1' : ''}`), getLaunchOptions({refresh:true})]);
  if (!host.isConnected || host.catalogTicket !== ticket) return;
  if (!options) throw Error('Project list unavailable. Reopen Projects to try again.');
  const graphs = health.graphs || [];
  const byId = new Map(graphs.map(g => [g.project_id,g]));
  const persistent = options.projects.map(p => ({...byId.get(p.id), ...p, project_id:p.id}));
  function showProject(p) {
    const children = persistent.filter(child => child.parent_id === p.id);
    return projectRow(p, !!(p.parent_id || p.merged_projects?.length || children.length)) +
      (children.length ? `<div class="pj-children">${children.map(showProject).join('')}</div>` : '');
  }
  const temporary = graphs.filter(p => p.lifecycle === 'temporary');
  host.innerHTML = `
    <div class="pj-head"><h1>Projects</h1><input type="search" data-pj-find placeholder="Find by name or path" aria-label="Find projects"><button class="pj-primary" data-pj-add>+ Add project</button></div>
    <p class="pj-sub">Select a project to configure its context, repository, working agreements and release checks.</p>
    <p data-pj-empty hidden>No matching projects.</p>
    <div id="pj-list">
      ${persistent.filter(p => !p.parent_id).map(showProject).join('')}
      ${temporary.length ? `<details class="pj-temp-group"><summary>Temporary work (${temporary.length}) · cleaned automatically after its sessions finish</summary>${temporary.map(p => projectRow(p)).join('')}</details>` : ''}
      ${persistent.length || temporary.length ? '' : '<div class="pj-empty">No projects yet. Add a project to start a session in a new directory.</div>'}
    </div>`;
  updateActivity(host);
  const search = host.querySelector('[data-pj-find]');
  const rows = [...host.querySelectorAll('[data-pj-row]')];
  const temp = host.querySelector('.pj-temp-group');
  let wasOpen;
  search.oninput = () => {
    const term = search.value.trim().toLowerCase();
    for (const row of rows) {
      const match = [...row.querySelectorAll('.pj-l1 a,.pj-path,.pj-sources a')]
        .some(node => node.textContent.toLowerCase().includes(term));
      row.hidden = !match;
    }
    for (const children of [...host.querySelectorAll('.pj-children')].reverse()) {
      children.hidden = !children.querySelector('[data-pj-row]:not([hidden])');
      if (!children.hidden) children.previousElementSibling.hidden = false;
    }
    if (temp) {
      if (term && wasOpen === undefined) wasOpen = temp.open;
      temp.hidden = !temp.querySelector('[data-pj-row]:not([hidden])');
      if (term) temp.open = !temp.hidden;
      else if (wasOpen !== undefined) { temp.open = wasOpen; wasOpen = undefined; }
    }
    host.querySelector('[data-pj-empty]').hidden = !term || rows.some(row => !row.hidden);
  };
  // One fleet read keeps release health visible from the catalog. Fetch per-project isolation
  // warnings only for live projects. Detailed settings are always read from the owning project.
  const targets = api('api/release').then(r => new Map(r.targets.map(t => [t.project_id, t]))).catch(() => new Map());
  for (const row of host.querySelectorAll('[data-pj-row]')) {
    const id = row.dataset.pjRow;
    if (!row.querySelector('[data-pj-live]').hidden) {
      api(`api/project/${encodeURIComponent(id)}/helpers`).then(({ isolation_gap: gap }) => {
        if (!gap) return;
        const warning = row.querySelector('[data-pj-gap]');
        warning.textContent = gap + ' live session' + (gap > 1 ? 's share' : ' shares') + ' this tree. Review isolation.';
        warning.hidden = false;
      }).catch(() => {});
    }
    targets.then(items => {
      const target = items.get(id);
      if (!target) return;
      const status = row.querySelector('[data-pj-release-state]');
      status.textContent = 'Release · ' + (!target.enabled ? 'Monitoring paused' :
        ({ ok: 'Current', stale: 'Marker mismatch', down: 'Unreachable' }[target.last_status] || 'Not checked yet'));
      status.classList.toggle('pj-alert', target.enabled && ['stale', 'down'].includes(target.last_status));
      status.hidden = false;
    });
  }
  for (const b of host.querySelectorAll('[data-pj-delete]')) b.onclick = async () => {
    const project = graphs.find(item => item.project_id === b.dataset.pjDelete);
    if (!project) return;
    const choice = await confirmProjectDelete(host, project);
    if (!choice || b.disabled || !host.isConnected) return;
    const previous = b.textContent;
    b.disabled = true;
    b.dataset.deleting = 'true';
    b.textContent = 'Deleting…';
    try {
      const result = await api(`api/projects/${encodeURIComponent(project.project_id)}`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ delete_folder: choice.deleteFolder, confirm_path: choice.deleteFolder ? project.path : '' }),
      });
      if (choice.deleteFolder && !result?.folderDeleted && !result?.folderMissing) throw new Error('project was unlisted but the folder was not removed');
    } catch (error) {
      delete b.dataset.deleting;
      updateActivity(host);
      b.textContent = previous;
      alert('Delete failed: ' + (error.message || error));
      return;
    }
    getLaunchOptions({ refresh: true });
    if (host.isConnected) catalog(host, true).catch(error => showError(host, error));
  };
}

function showError(host, error) {
  host.innerHTML = `<a class="pj-back" href="projects">All projects</a><p role="alert">${esc(error.message || error)}</p>`;
}

function updateGraph(root, graph) {
  const label = root.querySelector('[data-pj-counts]');
  label.textContent = graphInfo({ ...graph.meta, counts: graph.counts, stale: graph.staleness?.stale });
  label.title = (graph.staleness?.reasons || []).join(', ');
  root.querySelector('[data-pj-index]').textContent = graph.ok ? 'Re-index' : 'Index repo';
}

async function detail(host, pid, tab) {
  // Fetch the registry directly. Opening a single project shouldn't run a fleet health check.
  const projects = await api('api/projects');
  const project = projects.find(p => p.id === pid);
  if (!host.isConnected) return;
  if (!project) throw new Error('This project is no longer available.');
  await projectSettings(host, project, graphControls({ project_id: pid }));
  const device = host.querySelector('[name=launch_device]');
  if (device && !project.launch_node && !project.execution_node && project.lifecycle !== 'temporary') {
    void getLaunchOptions().then(data => {
      if (!device.isConnected) return;
      for (const d of data?.executionDevices || []) {
        if (d.launchable === false) continue;
        const option = new Option(d.label + (d.online ? '' : ' · offline'),d.id);
        option.disabled = !d.online;
        device.add(option);
      }
      if (![...device.options].some(o => o.value === device.dataset.preferred)) device.dataset.preferred = '';
      device.value = device.dataset.preferred;
      device.disabled = device.options.length <= 1;
    });
  }
  if (!host.isConnected) return;
  const outside = host.querySelector('[data-hm-outside]');
  outside.projectNames = new Map(projects.map(p=>[p.id,p.name]));
  outside.scopeLabel = null;
  updateActivity(host);
  if (tab) [...host.querySelectorAll('[role=tab]')].find(b => b.textContent.toLowerCase() === tab)?.click();
  const index = host.querySelector('[data-pj-index]');
  index.disabled = true;
  const graph = host.querySelector('.pj-graph');
  try {
    const data = await api(`api/project/${encodeURIComponent(pid)}/graph`);
    updateGraph(graph, data.graph);
  } catch { graph.querySelector('[data-pj-counts]').textContent = 'Index status unavailable'; }
  finally { index.disabled = false; }
}

export function init(el, params = {}) {
  unsubscribe = mountProjects(el,params);
}

export function projectDialog(project, signal) {
  if (document.querySelector('.pj-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'pj-dialog';
  dialog.setAttribute('aria-label','Project settings');
  dialog.innerHTML = '<button type="button" aria-label="Close project settings">×</button><div></div>';
  document.body.append(dialog);
  const dispose = mountProjects(dialog.lastChild,{ project });
  const close = () => {
    dialog.close();
    dialog.remove();
    dispose?.();
    signal.removeEventListener('abort',close);
  };
  function canLeave() {
    const form = dialog.querySelector('.pj-form');
    if (form?.disabled) return false;
    return !form?.hasAttribute('data-unsaved') || confirm('Discard unsaved project changes?');
  }
  dialog.firstChild.onclick = () => { if (canLeave()) close(); };
  dialog.oncancel = e => { e.preventDefault(); if (canLeave()) close(); };
  dialog.addEventListener('click',e => {
    if (!e.target.closest('[data-pj-launch],[data-pj-add],a[href]')) return;
    if (!canLeave()) { e.stopPropagation(); e.preventDefault(); return; }
    queueMicrotask(close);
  },true);
  signal.addEventListener('abort',close,{once:true});
  dialog.showModal();
}

function mountProjects(el,params) {
  if (!document.getElementById('view-projects-css')) {
    const css = document.createElement('link');
    css.id = 'view-projects-css';
    css.rel = 'stylesheet';
    css.href = new URL('./projects.css', import.meta.url).href;
    document.head.appendChild(css);
  }
  const host = document.createElement('div');
  host.className = 'pj-wrap';
  host.dataset.pj = '';
  host.textContent = 'Loading projects…';
  el.replaceChildren(host);
  const off = subscribeHome(() => updateActivity(host));
  host.onclick = async (event) => {
    const b = event.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-pj-add')) {
      const path = host.querySelector('[name=alternate_path]')?.value.trim();
      return path ? openLaunch({ newProject: true, path }) : openLaunch({ newProject: true });
    }
    if (b.dataset.pjLaunch) return openLaunch({ projectId: b.dataset.pjLaunch });
    if (b.dataset.organize) return openProjectOrganizer(b.dataset.project, b.dataset.organize);
    if (!b.dataset.pjIndex) return;
    b.disabled = true;
    b.textContent = 'Indexing…';
    const root = b.closest('.pj-graph');
    try {
      const { graph } = await api(`api/project/${encodeURIComponent(b.dataset.pjIndex)}/graph/rebuild`, { method: 'POST' });
      updateGraph(root, graph);
    } catch (e) {
      b.textContent = 'Retry';
      root.querySelector('[data-pj-counts]').textContent = 'Index failed · ' + e.message;
    } finally { b.disabled = false; }
  };
  (params.project ? detail(host, params.project, params.tab) : catalog(host)).catch(error => showError(host, error));
  const changed = () => { if (host.isConnected) catalog(host).catch(error => showError(host,error)); };
  if (!params.project) window.addEventListener('aios:projects-changed',changed);
  return () => { off(); window.removeEventListener('aios:projects-changed',changed); };
}

export function teardown() {
  unsubscribe?.();
  unsubscribe = null;
}

function confirmProjectDelete(host, project) {
  return new Promise((resolveChoice) => {
    const layer = document.createElement('div');
    layer.className = 'pj-delete-layer';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', 'true');
    layer.setAttribute('aria-labelledby', 'pj-delete-title');
    layer.innerHTML = `
      <div class="pj-delete-card">
        <h2 id="pj-delete-title">Delete ${esc(project.name)}?</h2>
        <p>This removes the project from AIOS. Existing session records stay.</p>
        <code class="pj-delete-path">${esc(project.path)}</code>
        <label class="pj-delete-folder">
          <input type="checkbox" data-pj-delete-folder>
          <span><b>Also permanently delete the project folder</b><br>This removes every file inside it and cannot be undone.</span>
        </label>
        <div class="pj-delete-actions">
          <button class="dk-reply-btn" data-pj-delete-cancel>Cancel</button>
          <button class="dk-new sm pj-delete-confirm" data-pj-delete-confirm>Delete from AIOS</button>
        </div>
      </div>`;
    host.appendChild(layer);
    const folder = layer.querySelector('[data-pj-delete-folder]');
    const confirm = layer.querySelector('[data-pj-delete-confirm]');
    const previous = document.activeElement;
    const cancel = layer.querySelector('[data-pj-delete-cancel]');
    cancel.focus();
    const finish = (choice) => { layer.remove(); previous?.focus(); resolveChoice(choice); };
    layer.onkeydown = (e) => {
      if (e.key === 'Escape') finish(null);
      if (e.key === 'Tab' && (e.shiftKey ? e.target === folder : e.target === confirm)) {
        e.preventDefault();
        (e.shiftKey ? confirm : folder).focus();
      }
    };
    folder.onchange = () => {
      confirm.textContent = folder.checked ? 'Delete folder + project' : 'Delete from AIOS';
      confirm.classList.toggle('danger', folder.checked);
    };
    confirm.onclick = () => finish({ deleteFolder: folder.checked });
    cancel.onclick = () => finish(null);
    layer.onclick = (event) => { if (event.target === layer) finish(null); };
  });
}
