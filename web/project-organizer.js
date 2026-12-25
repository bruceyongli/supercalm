import { api, escapeHtml as esc, fmtAgo } from './common.js';

export function projectMenu(p) {
  const button = (mode, label, id = p.id) =>
    `<button type="button" data-organize="${mode}" data-project="${esc(id)}">${esc(label)}</button>`;
  return `<strong>${esc(p.name)}</strong>
    ${button('sessions', 'All sessions')}<hr>
    ${button('merge', 'Merge into…')}${button('nest', 'Move under project…')}
    ${p.parent_id ? button('undo', 'Undo move') : ''}
    ${p.merged_projects?.length ? '<hr><strong>Merged projects</strong>' : ''}
    ${(p.merged_projects || []).map(m => button('undo', 'Undo merge · ' + m.name, m.id)).join('')}`;
}

export async function projectHistory(id) {
  if (document.querySelector('.po-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'po-dialog po-history';
  dialog.setAttribute('aria-label','All sessions');
  dialog.innerHTML = `<header><h2>All sessions</h2><button aria-label="Close">×</button></header>
    <input type="search" aria-label="Search sessions" placeholder="Search by title, ID or device" autofocus>
    <p aria-live="polite">Loading…</p><div class="po-rows"></div>`;
  dialog.onclose = () => dialog.remove();
  dialog.onclick = e => { if (e.target.closest('button,a')) dialog.close(); };
  document.body.append(dialog);
  dialog.showModal();
  const status = dialog.querySelector('p'), search = dialog.querySelector('input');
  try {
    const { name, sessions } = await api('api/projects/' + encodeURIComponent(id) + '/sessions', {signal:AbortSignal.timeout(15000)});
    if (!dialog.open) return;
    dialog.querySelector('h2').textContent = name;
    const rows = dialog.querySelector('.po-rows');
    search.oninput = () => {
      const query = search.value.trim().toLowerCase();
      const matches = sessions.filter(s => [s.title,s.id,s.project,s.tool,s.execution_node,s.status].join(' ').toLowerCase().includes(query));
      status.textContent = query ? `${matches.length} of ${sessions.length} sessions` : `All sessions · ${sessions.length}`;
      rows.innerHTML = matches.map(s => `<a href="session?id=${encodeURIComponent(s.id)}">
        <b>${esc(s.title || s.id)}</b><small>${esc([s.parent_session_id && 'Helper',s.project,s.tool,s.execution_node,s.status,fmtAgo(s.last_activity)].filter(Boolean).join(' · '))}</small>
        </a>`).join('');
      rows.scrollTop = 0;
    };
    search.oninput();
  } catch(e) { status.textContent = e.message; }
}

function description(mode) {
  return mode === 'merge' ? 'Group the sessions under another project and hide the source from the project list.'
    : mode === 'nest' ? 'Keep a separate project with its own settings and place it inside another project.'
    : 'Restore the previous project grouping. Sessions created in the destination will stay there.';
}

function previewHtml(plan) {
  const { mode, source, parent, target, total, live, helpers, devices, subprojects } = plan;
  const location = parent ? parent.name : 'Top level';
  const name = mode === 'merge' ? target.name : source.name;
  return `<div class="po-location"><span>${mode === 'merge' ? 'Sessions shown in' : 'Project location'}</span>
      <b>${esc(mode === 'merge' ? name : location + ' / ' + name)}</b>
      ${mode === 'undo' ? '' : `<code>${esc(target.path)}</code>`}</div>
    <div class="po-stats">${[[total,'Sessions'],[helpers,'Helpers'],[live,'Live'],[devices.length,'Devices']]
      .map(([n,title]) => `<div><b>${n}</b>${title}</div>`).join('')}</div>
    ${devices.length ? `<p>${esc(devices.map(d => d === 'local' ? 'This Mac' : d).join(' · '))}</p>` : ''}
    ${subprojects ? `<p>${subprojects} nested project${subprojects === 1 ? '' : 's'} will move with this group. Their sessions stay separate.</p>` : ''}
    <p class="po-safe">Existing sessions keep their files, history, devices and release settings. No process will restart.</p>
    ${mode === 'merge' ? '<p>New sessions use the destination defaults. Undo from its project menu.</p>' : ''}`;
}

export async function projectOrganizer(id, initialMode, changed) {
  if (document.querySelector('.po-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'po-dialog';
  dialog.setAttribute('aria-labelledby','po-heading');
  dialog.innerHTML = `<header><h2 id="po-heading">Organize project</h2><button aria-label="Close" data-close>×</button></header>
    <div data-fields>Loading projects…</div><div aria-live="polite" data-preview></div>
    <p role="alert" hidden></p>
    <footer><button data-close>Cancel</button><button data-apply disabled>Apply</button></footer>`;
  document.body.append(dialog);
  const q = s => dialog.querySelector(s);
  const fields = q('[data-fields]'), output = q('[data-preview]'), apply = q('[data-apply]'), error = q('[role=alert]');
  let generation = 0, saving = false;
  dialog.oncancel = e => { if (saving) e.preventDefault(); };
  dialog.onclose = () => { generation++; dialog.remove(); };
  dialog.querySelectorAll('[data-close]').forEach(b => b.onclick = () => { if (!saving) dialog.close(); });
  dialog.showModal();
  const fail = e => { error.textContent = e.message; error.hidden = false; };
  try {
    const { projects } = await api('api/launch-options', { signal: AbortSignal.timeout(15000) });
    if (!dialog.open) return;
    const byId = new Map(projects.map(p => [p.id, p]));
    const project = byId.get(id) || projects.flatMap(p => p.merged_projects || []).find(p => p.id === id);
    if (!project) throw Error('This project is no longer available.');
    const undo = initialMode === 'undo';
    const destinations = projects.filter(p => {
      for (let ancestor = p; ancestor; ancestor = byId.get(ancestor.parent_id)) if (ancestor.id === id) return false;
      return true;
    });
    fields.innerHTML = `<div class="po-source"><b>${esc(project.name)}</b><code>${esc(project.path)}</code></div>
      ${undo ? '' : `<div class="po-modes"><button data-mode="merge">Merge into</button><button data-mode="nest">Move under</button></div>`}
      <p data-explain></p>
      ${undo ? '' : `<label>Destination project<select><option value="">Choose project…</option>
        ${destinations.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.parent_id ? ' · ' + esc(byId.get(p.parent_id)?.name) : ''}</option>`).join('')}</select></label>`}`;
    const select = q('select');
    let mode = initialMode, plan;
    const post = body => api('api/projects/' + encodeURIComponent(id) + '/organize', {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body), signal:AbortSignal.timeout(15000),
    });
    async function preview() {
      const ticket = ++generation;
      plan = null;
      apply.disabled = true;
      error.hidden = true;
      output.textContent = '';
      dialog.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
      q('[data-explain]').textContent = description(mode);
      q('h2').textContent = undo ? (byId.has(id) ? 'Undo move' : 'Undo merge') : 'Organize project';
      apply.textContent = undo ? q('h2').textContent : mode === 'merge' ? 'Merge projects' : 'Move project';
      if (!undo && !destinations.length) { output.textContent = 'No other eligible projects available.'; return; }
      if (!undo && !select.value) return;
      output.textContent = 'Checking sessions…';
      try {
        const result = await post({ preview:true, mode, target:select?.value });
        if (ticket !== generation || !dialog.open) return;
        output.innerHTML = previewHtml(result);
        plan = result;
        apply.disabled = !plan.token;
      } catch (e) {
        if (ticket === generation) { output.textContent = ''; fail(e); }
      }
    }
    dialog.querySelectorAll('[data-mode]').forEach(button => button.onclick = () => { mode = button.dataset.mode; preview(); });
    if (select) select.onchange = preview;
    apply.onclick = async () => {
      if (!plan || saving) return;
      saving = true;
      dialog.querySelectorAll('button,select').forEach(b => b.disabled = true);
      try {
        const result = await post({ mode, target:plan.target.id, token:plan.token });
        if (!result.ok) throw Error('Cannot verify the change. Refresh the project list.');
        dialog.close();
        await changed(result.projects);
      } catch (e) {
        saving = false;
        dialog.querySelectorAll('button,select').forEach(b => b.disabled = false);
        await preview();
        fail(e);
      }
    };
    await preview();
    select?.focus();
  } catch (e) { fail(e); }
}
