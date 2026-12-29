// One surface for comparing actual device capabilities and dispatching an isolated run.
import { api, escapeHtml as esc, fmtAgo } from '../common.js';
import { getHome, getLaunchOptions, openLaunch, refreshHome, subscribeHome, updateLaunchDesigners, updateLaunchTools } from '../shell.js';
import { openAgentSetup } from '../agent-setup.js';
import { sessionIndicator } from '../session-indicator.js';
import { navigate, designURL } from '../navigation.js';
import { mountWorkflows } from '../studio-workflows.js';
import { bindPrompts, taskPrompts } from '../workspace-actions.js';
import { designerById } from '../design-identity.js';
import { canvasAgent } from '../model-select.js';
import { designModelLabel } from '../design-settings.js';
import { labels, stamp, runPicker } from '../run-picker.js';

let lifetime;
const option = (value, name, selected, disabled) => `<option value="${esc(value)}" ${selected ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${esc(name)}</option>`;
const short = sha => esc(String(sha || '').slice(0, 9));

// A lost response leaves the user on an immutable request. Never silently issue another run ID.
export function init(host, params = {}) {
  teardown();
  const ctrl = lifetime = new AbortController();
  const alive = () => !ctrl.signal.aborted && lifetime === ctrl;
  // Preserve exact-version bookmarks without mounting the retired workspace.
  if (params.design && !params.flow) {
    host.textContent='Opening design session…';
    api('api/studio/designs?'+new URLSearchParams({project:params.project,id:params.design}),{signal:ctrl.signal})
      .then(({design})=>{if(alive())navigate(designURL(design),{push:false});})
      .catch(e=>{if(alive())host.textContent=e.message;});
    return;
  }
  if(params.tab==='design')void openLaunch({projectId:params.project,designer:true,signal:ctrl.signal});
  host.innerHTML = `<section class="studio st-ui">
    <header class="st-heading"><h1>Agent Studio</h1>
    <nav class="st-tabs" aria-label="Agent Studio"><button data-tab-studio="flow">Workflows</button><button data-tab-studio="agents">Capabilities</button><button data-tab-studio="runs">Parallel runs</button></nav><button type="button" data-refresh>Refresh</button></header>
    <div class="st-target"><label>Project <select data-project></select></label><label>Run on<select data-device></select></label><span data-device-info role="status"></span></div>
    <div data-load role="status">Loading projects…</div>
    <div data-workflows hidden></div>
    <section data-agent-setup hidden>
      <div class="st-heading"><span>Models are launch options. Sign-in and inference are checked when you use a model.</span>
        <button type="button" data-add-agent class="st-primary">＋ Add agent</button></div>
    </section>
    <div data-agents hidden></div>
    <section data-runs hidden>
      <div class="st-brief">
        <div class="st-brief-head"><h2>One task, multiple agents</h2><select aria-label="Insert task template" data-template><option value="">Insert template…</option></select>
          <button type="button" data-run-add>＋ Add agent</button></div>
        <textarea data-task rows="4" maxlength="16000" aria-label="Parallel task" placeholder="Describe the task or design brief for all selected agents…"></textarea>
        <div data-choices class="st-roster"></div>
        <label data-pi-check class="st-warn" hidden><input type="checkbox" /> Allow Pi to run shell commands and write files without per-tool approval.</label>
        <div class="st-actions"><span data-info></span><button class="st-primary" data-start disabled>Start parallel run</button></div>
        <div data-outcome role="status"></div>
      </div>
      <div class="st-heading st-history-head"><h2>Recent runs</h2><span data-history-note></span></div>
      <div data-history></div>
    </section>
  </section>`;
  const root = host.firstElementChild;
  const q = selector => root.querySelector(selector);
  const project = q('[data-project]'), device = q('[data-device]'), task = q('[data-task]');
  const go = q('[data-start]'), pi = q('[data-pi-check] input'), outcome = q('[data-outcome]');
  let tools = [], projects = [], devices = [], inventory, epoch = 0, historyEpoch = 0;
  let runs = [], selected = params.run, attempt = null, busy = false;
  // Retain only an opaque receipt, never the user's task. A reload checks this ID before a new run.
  const receiptKey = 'aios.studio.pending';
  let pendingId = '';
  try { pendingId = sessionStorage.getItem(receiptKey) || ''; } catch {}
  function remember(id) {
    pendingId = id;
    try { if (id) sessionStorage.setItem(receiptKey, id); else sessionStorage.removeItem(receiptKey); } catch {}
  }
  const link = (id, action = '') => `session?id=${encodeURIComponent(id)}${action ? `&amp;inspectWork=${action}` : ''}`;
  const tool = id => tools.find(t => t.id === id) || { id, label: id };
  let designModels=[], canvasTools=[];
  const modelLabel=(key,effort)=>designModelLabel(designModels,key,effort);
  const picker = runPicker(q('[data-choices]'), update);
  const parallel = () => !q('[data-runs]').hidden;
  const locked = () => busy || !!attempt;
  q('[data-add-agent]').onclick=()=>openLaunch({projectId:project.value,device:device.value,addAgent:true,signal:ctrl.signal});
  q('[data-run-add]').onclick=()=>openAgentSetup({host,tools,onTools:updateLaunchTools,device:device.value,
    deviceLabel:device.selectedOptions[0]?.textContent || 'the selected device',onChange:updateLaunchDesigners});
  function showDesigners(designers=[]){
    canvasTools=designers.map(d=>canvasAgent(d,designModels));
    renderCapabilities();
    picker.showDesign(canvasTools,inventory);
    update();
  }
  window.addEventListener('aios:designers-changed',e=>showDesigners(e.detail),{signal:ctrl.signal});
  window.addEventListener('aios:tools-changed',e=>{
    tools=e.detail;
    renderCapabilities();
    picker.showCoding(tools,inventory,device.selectedOptions[0]?.textContent);
    update();
  },{signal:ctrl.signal});
  window.addEventListener('aios:cli-changed',e=>{
    if(device.value===e.detail.device)void inspect();
  },{signal:ctrl.signal});
  const workflows = mountWorkflows(q('[data-workflows]'), {
    signal:ctrl.signal, params, project:()=>project.value,device:()=>device.value,launch:openLaunch,
    sessions:()=>getHome().sessions.filter(s=>s.project_id===project.value),
    catalog:()=>tools.map(t=>({...t,available:inventory?.agents.some(a=>a.id===t.id && a.supported && a.state==='installed'),
      reason:inventory?'':q('[data-load]').textContent})),
  });
  async function mapWork(designId,runId) {
    await tab('flow');
    if(alive()) await workflows.create(designId,runId);
  }
  function update() {
    picker.sync(locked(),project.value);
    const {tools:ids,agentSettings} = picker.request(), n = ids.length;
    const visual=ids.filter(designerById);
    const code = ids.some(id=>!designerById(id));
    const tooLong = visual.length && task.value.trim().length > 3000;
    q('[data-pi-check]').hidden = !ids.includes('pi');
    if (!ids.includes('pi')) pi.checked = false;
    for (const el of [project, device, task, pi, q('[data-template]'), q('[data-run-add]'), q('[data-add-agent]')]) el.disabled = locked();
    const unavailable = code && (!inventory?.parallel || inventory.device !== device.value || inventory.projectId !== project.value);
    go.disabled = busy || !attempt && (!!pendingId || !project.value || unavailable || visual.some(id=>!agentSettings[id].model) || !task.value.trim() || tooLong || n < 2 || (ids.includes('pi') && !pi.checked));
    go.textContent = busy ? 'Checking launch…' : attempt ? 'Retry same request' : n > 1 ? `Start ${n} agents` : 'Start parallel run';
    q('[data-info]').textContent = tooLong ? 'Limit the design brief to 3,000 characters.' :
      n < 2 ? 'Choose at least two agents. You can combine coding and design.' :
      [code && 'Coding agents share one commit.', ids.some(id=>id==='codex'||id==='claude') && 'Codex and Claude use Ask.',
        visual.length>0 && 'Each design opens in its own session.'].filter(Boolean).join(' ');
    q('[data-refresh]').disabled = busy;
  }
  function renderCapabilities() {
    const list=q('[data-agents]');
    const expanded=new Set([...list.querySelectorAll('details[open]')].map(el=>el.closest('article').dataset.agent));
    function row(t){
      const canvas=t.workspace==='canvas';
      const a=inventory?.agents.find(entry=>entry.id===t.id) || {
        state:canvas?'connected':'unknown', supported:true, version:t.version, flags:[], skills:t.skill?[t.skill]:[],
      };
      const supported=a.supported && ['installed','connected'].includes(a.state);
      const state=a.supported ? labels[a.state] || labels.unknown : 'Not available here';
      const wiki=['claude','codex'].includes(t.id) && inventory ? inventory.wiki?'Enabled for project':'Off for project' : 'Not connected';
      const session=canvas?'Canvas on the controller. No shell or project file access.':
        t.id==='pi'?'Full tools only. Uses Pi’s login. Extensions, MCP and project trust are disabled.':
        [t.fastMode && 'Fast mode', t.orchestrations?.length && 'Orchestration', 'Native terminal'].filter(Boolean).join(', ');
      const models=t.models || [];
      return `<article class="st-agent" data-agent="${esc(t.id)}"><div class="st-agent-line">${stamp(t.id)}<div><h2>${esc(t.label)}</h2><span class="${supported?'st-on':'st-muted'}">${esc(state)}${a.version?' · '+esc(a.version):''}</span></div>
        <div class="st-model"><span>Launch default</span><strong>${esc(t.modelLabel || t.model || 'Native default')}</strong></div>
        <div class="st-effort"><span>${t.id==='pi'?'Thinking':'Effort'}</span><strong>${esc(t.defaultEffort || 'Not set')}</strong></div>
        <button type="button" data-new="${esc(t.id)}" ${supported && project.value?'':'disabled'}>New session</button></div>
        <details ${expanded.has(t.id)?'open':''}><summary>${models.length || canvas?`${models.length} model${models.length===1?'':'s'}`:'Native model'} &nbsp; / &nbsp; ${a.skills.length} skill${a.skills.length===1?'':'s'} found &nbsp; / &nbsp; Wiki MCP: ${esc(wiki)}</summary>
        <dl><dt>Catalog</dt><dd>${esc(models.map(m=>m.label || m.modelLabel || m.id).join(', ') || (canvas?'No models available':'Use the provider set in the CLI.'))}</dd>
        <dt>Effort levels</dt><dd>${esc(t.efforts?.join(', ') || 'Not configured')}</dd>
        <dt>CLI flags</dt><dd>${esc(a.flags.join('  ') || (canvas?'Not applicable':'No flags verified'))}</dd>
        <dt>Skills</dt><dd>${esc(a.skills.join(', ') || 'None detected')}<small>${canvas?'Verified design profile.':'Standard user folders only, up to 40 names.'}</small></dd>
        <dt>Session</dt><dd>${esc(session)}</dd></dl></details></article>`;
    }
    list.innerHTML=[['Coding',tools],['Design',canvasTools]].map(([label,agents])=>
      `<section aria-label="${label}"><h3>${label}</h3><div class="st-matrix">${agents.map(row).join('') || '<p class="st-muted">Use Add agent to connect an agent.</p>'}</div></section>`
    ).join('');
  }
  q('[data-agents]').onclick=e=>{
    const b=e.target.closest('[data-new]');
    if(b && !b.disabled)void openLaunch({projectId:project.value,device:device.value,tool:b.dataset.new,signal:ctrl.signal});
  };
  function showAgents() {
    renderCapabilities();
    picker.showDesign(canvasTools,inventory);
    picker.showCoding(tools,inventory,device.selectedOptions[0]?.textContent);
    pi.checked = false;
    if (inventory.pinned && inventory.pinned !== device.value) q('[data-load]').textContent = 'This project belongs to a different device. Choose its registered device.';
    else if (!inventory.parallel) q('[data-load]').textContent = 'Parallel coding requires a registered launch repository on this device.';
    else q('[data-load]').textContent = '';
    update();
  }
  function pickDevice() {
    const p = projects.find(r => r.id === project.value);
    const target = p?.launch_node || (p?.execution_node !== 'local' && p?.execution_node);
    const preferred = devices.find(d => d.id === target) || devices.find(d => d.default && d.online) || devices.find(d => d.online);
    device.value = preferred?.id || '';
  }
  async function inspect() {
    if (locked()) return;
    const token = ++epoch;
    inventory = null;
    renderCapabilities();
    picker.showDesign(canvasTools,inventory);
    picker.showCoding(tools,null,device.selectedOptions[0]?.textContent);
    q('[data-device-info]').textContent = ''; update();
    if (!project.value || !devices.some(d => d.id === device.value && d.online)) {
      q('[data-load]').textContent = project.value ? 'Choose an online device to use coding agents.' : 'Register a project in Projects to see its agents.'; workflows.inspect(); return;
    }
    q('[data-load]').textContent = 'Checking installed tools…';
    workflows.inspect();
    try {
      const data = await api('api/studio/capabilities?' + new URLSearchParams({device:device.value, project:project.value}), {signal:ctrl.signal});
      if (!alive() || epoch !== token) return;
      if (data.device !== device.value || data.projectId !== project.value || !Array.isArray(data.agents)) throw Error('Could not verify the selected device.');
      inventory = data;
      q('[data-device-info]').textContent = 'Checked ' + new Date(data.checkedAt).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
      showAgents();
    } catch (error) { if (alive() && epoch === token) q('[data-load]').textContent = error.message || 'Device unavailable. Retry refresh.'; }
    finally { if (alive() && epoch===token) workflows.inspect(); }
  }
  function live() {
    const index = new Map(getHome().sessions.map(s => [s.id, s]));
    workflows.live(index);
    for (const lane of root.querySelectorAll('[data-lane]')) {
      const row = index.get(lane.dataset.lane);
      if (!row || row.tool !== lane.dataset.tool) continue;
      const state = laneStatus(row);
      const status = lane.querySelector('[data-status]'); status.textContent = state.label; status.style.color = state.color;
      lane.querySelector('p').textContent = row.question || row.summary || state.detail;
    }
  }
  function laneStatus(row) {
    if (row.tool!=='designer') return sessionIndicator(row);
    if (row.category==='action') return {label:'Needs attention',color:'#f0c47a'};
    if (row.status==='working') return {label:row.summary==='Queued'?'Queued':'Working',color:'#79deca'};
    return {label:'Ready',color:'#79deca'};
  }
  function laneCard(l) {
    const canvas=l.tool==='designer', agent=canvas?designerById(l.agentId):tool(l.tool);
    const state=laneStatus(l);
    const links=canvas ? `<a href="${link(l.sessionId)}">Open canvas</a>` :
      `<a href="${link(l.sessionId)}">Session</a><a href="${link(l.sessionId,'changes')}">Changes</a><a href="${link(l.sessionId,'handoff')}">Hand off</a>`;
    return `<div class="st-lane" data-tool="${esc(l.tool)}" data-lane="${esc(l.sessionId || '')}"><div>${stamp(l.agentId || l.tool)}<b>${esc(agent?.label || l.agentId)}</b><span data-status style="color:${state.color}">${esc(l.sessionId ? state.label : 'Unconfirmed')}</span></div>
        <code>${esc(canvas ? (l.designModel ? 'Canvas · '+modelLabel(l.designModel,l.designEffort) : 'Canvas') : l.branch || l.sessionId || 'No session ID')}</code>
        <p>${esc(l.summary || (l.sessionId ? state.detail || '' : ''))}</p>
        ${l.error ? `<span class="st-warn">${esc(l.error)}</span>` : ''}
        ${l.sessionId ? `<nav>${links}</nav>` : ''}</div>`;
  }
  function historyView() {
    const box = q('[data-history]');
    const related = runs.filter(r => r.projectId === project.value);
    q('[data-history-note]').textContent = `${related.length} in this project`;
    box.innerHTML = related.map((r, i) => `<details class="st-run" ${r.id === selected || !selected && !i ? 'open' : ''}>
      <summary><strong>${esc(r.title)}</strong><span>${esc(r.base ? r.device : 'Design')} / ${esc(fmtAgo(r.createdAt))} ago</span></summary>
      ${r.lanes.some(l=>l.tool==='designer') ? '' : `<button data-map-run="${esc(r.id)}">Create workflow</button>`}
      <div class="st-base">${r.base ? `Base <code title="${esc(r.base)}">${short(r.base)}</code>` : 'Independent canvases'}
        ${r.lanes.some(l => l.error) ? `<button data-recover="${esc(r.id)}">Recover task as draft</button>` : ''}</div>
      <div class="st-lanes">${r.lanes.map(laneCard).join('')}</div></details>`).join('') || '<p class="st-muted">No parallel runs for this project yet.</p>';
    for (const button of box.querySelectorAll('[data-map-run]')) button.onclick = ()=>mapWork(null,button.dataset.mapRun);
    for (const button of box.querySelectorAll('[data-recover]')) button.onclick = async () => {
      if (locked() || task.value.trim()) { outcome.textContent = 'Finish or clear your current task first.'; return; }
      const id = button.dataset.recover;
      try {
        const result = await api(`api/studio/runs/${encodeURIComponent(id)}/draft`, {signal:ctrl.signal});
        if (!alive() || !button.isConnected || locked() || task.value.trim() || result.id !== id || result.projectId !== project.value) return;
        task.value = result.task;
        // Explicitly reselect destinations: a partial run may already have a working session.
        for (const input of root.querySelectorAll('[data-choice]')) input.checked = false;
        outcome.textContent = 'Draft recovered. Check existing sessions before starting a new run.';
        task.focus(); update();
      } catch (e) { if (alive()) outcome.textContent = e.message; }
    };
    live();
  }
  async function historyLoad() {
    const token = ++historyEpoch;
    try {
      const result = await api('api/studio/runs', {signal:ctrl.signal});
      if (!alive() || token !== historyEpoch) return;
      if (!Array.isArray(result.runs)) throw Error('Run history not available.');
      runs = result.runs;
      const found = runs.find(r => r.id === pendingId);
      if (found && attempt) done(found);
      else {
        if (pendingId && !attempt) {
          if (found) {
            selected = found.id;
            if (projects.some(p => p.id === found.projectId) && project.value !== found.projectId) {
              project.value = found.projectId; pickDevice(); void inspect();
            }
            outcome.textContent = `Previous request found in ${found.project}. Check its sessions below.`;
            remember('');
          } else {
            outcome.textContent = 'A previous launch has not been confirmed. Check the session list before starting more work. ';
            const clear = document.createElement('button');
            clear.textContent = 'I checked the sessions';
            clear.onclick = () => { remember(''); outcome.textContent = ''; update(); };
            outcome.append(clear);
          }
          update();
        }
        historyView();
      }
    } catch (e) { if (alive() && token === historyEpoch) q('[data-history-note]').textContent = 'Cannot load runs. Refresh to retry.'; }
  }
  function done(run) {
    selected = run.id;
    ++historyEpoch;
    runs = [run, ...runs.filter(r => r.id !== run.id)];
    remember(''); task.value = ''; attempt = null; busy = false; pi.checked = false; picker.reset();
    outcome.textContent = run.lanes.some(l => l.error) ? 'Check each session below. Failed launches were not retried.' : 'Run recorded. Check each session below for startup and results.';
    update(); historyView(); void refreshHome();
  }
  go.onclick = async () => {
    if (go.disabled || busy) return;
    const selection=picker.request();
    const code=selection.tools.some(id=>!designerById(id));
    attempt ||= { id: crypto.randomUUID(), projectId:project.value, ...(code && {device:device.value}), ...selection, piFull:pi.checked, task:task.value.trim() };
    const request = attempt;
    remember(request.id);
    busy = true; update(); outcome.textContent = 'Preparing the selected workspaces…';
    try {
      const { run } = await api('api/studio/runs', { method:'POST', headers:{'content-type':'application/json','x-aios-studio':'1'}, body:JSON.stringify(request), signal:AbortSignal.any([ctrl.signal, AbortSignal.timeout(45000)]) });
      if (!alive() || attempt !== request) return;
      if (run?.id !== request.id || !Array.isArray(run.lanes)) throw Error('Unconfirmed launch');
      done(run);
    } catch (e) {
      if (!alive() || attempt !== request) return;
      busy = false;
      if (e.status >= 400 && e.status < 500) { remember(''); attempt = null; outcome.textContent = e.message; }
      else { outcome.textContent = 'Result unknown. Refresh to check or retry this same request. No automatic resend.'; void historyLoad(); }
      update();
    }
  };
  function tab(name) {
    q('[data-agent-setup]').hidden=name!=='agents';
    q('[data-runs]').hidden = name !== 'runs'; q('[data-agents]').hidden = name !== 'agents';
    q('[data-workflows]').hidden = name !== 'flow';
    root.classList.toggle('show-workflows',name==='flow');
    if(name!=='flow') workflows.stop();
    q('[data-load]').hidden = name==='flow';
    for (const b of root.querySelectorAll('[data-tab-studio]')) b.setAttribute('aria-pressed', String(b.dataset.tabStudio === name));
    if (parallel() && projects.length) void historyLoad();
    if(name==='flow' && projects.length) return workflows.start();
  }
  bindPrompts(q('[data-template]'), task, [
    ['Design prototype','Design an interactive prototype for the following task. Show the main screen, one detail view and a way back. Check both desktop and mobile layouts.'],
    ...taskPrompts,
  ]);
  for (const b of root.querySelectorAll('[data-tab-studio]')) b.onclick = () => tab(b.dataset.tabStudio);
  task.oninput = () => { if (!pendingId) outcome.textContent = ''; update(); };
  pi.onchange = update;
  project.onchange = () => { pickDevice(); historyView(); workflows.start(); void inspect(); };
  device.onchange = () => void inspect();
  async function load() {
    const token = ++epoch;
    if (locked()) { if (!busy) await historyLoad(); return; }
    inventory = null;
    renderCapabilities(); picker.showCoding(tools,null); update();
    const options = await getLaunchOptions({ refresh: !!projects.length });
    if (!alive() || token !== epoch) return;
    if (!options) { q('[data-load]').hidden = false; q('[data-load]').textContent = 'Cannot load launch options. Try Refresh.'; return; }
    projects = options.projects || []; devices = (options.executionDevices || []).filter(d => d.launchable !== false); tools = options.tools || [];
    designModels=options.designModels || [];
    showDesigners(options.designers);
    let oldProject = project.value || params.project;
    // A pinned design or workflow in a merged project still belongs to its original repository.
    if(oldProject && (params.flow || params.fromDesign)){
      const source=projects.flatMap(p=>p.merged_projects || []).find(p=>p.id===oldProject);
      if(source)projects=[...projects,source];
    }
    if (!oldProject && !q('[data-workflows]').hidden) {
      try { oldProject=projects.find(p=>p.id===localStorage.getItem('studio.workflow.project'))?.id; }catch{}
    }
    const oldDevice = device.value;
    project.innerHTML = projects.map(p => option(p.id,p.name,p.id === oldProject)).join('');
    device.innerHTML = devices.map(d => option(d.id,d.label + (d.online ? '' : ' (offline)'),false,!d.online)).join('');
    if (oldProject && !projects.some(p => p.id === oldProject)) project.selectedIndex = -1;
    if (oldDevice) device.value = devices.some(d => d.id === oldDevice && d.online) ? oldDevice : '';
    else pickDevice();
    const starting=workflows.start();
    if(params.fromDesign && params.project===project.value) {
      const version=params.fromDesign;
      delete params.fromDesign;
      await starting;
      if(alive() && token===epoch) await workflows.create(version);
    }
    if (parallel()) void historyLoad();
    if (alive() && token === epoch) await inspect();
  }
  q('[data-refresh]').onclick = load;
  const unsubscribe = subscribeHome(live);
  ctrl.signal.addEventListener('abort', unsubscribe, {once:true});
  tab(params.flow || params.fromDesign ? 'flow' : params.tab === 'runs' || params.run || pendingId ? 'runs' : params.tab === 'agents' ? 'agents' : 'flow');
  void load();
}
export function teardown() { lifetime?.abort(); lifetime = null; }
