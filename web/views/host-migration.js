import { api, escapeHtml as esc } from '../common.js';

const hostName = id => id === 'local' ? 'Controller' : id;
const count = (n,word) => n+' '+word+(n===1?'':'s');
const space = bytes => Number.isFinite(bytes) ? (bytes/1024**3).toFixed(1)+' GiB free' : 'Space unknown';
const checks = {
  data:'Application stores, databases and external inputs were restored and checked.',
  runtime:'Git history, repository access and the offline build work on this host.',
  workflow:'A real session, its helpers, old file links and live previews were tested.',
  rollback:'The backup can be restored and the release owner is documented.',
};
const check = (id,text,required=true) => `<label class="hm-check">
  <input type="checkbox" data-item="${id}" ${required?'required':''}><span>${text}</span></label>`;

function handoff(plan) {
  const target = esc(plan.device);
  if (plan.pending) return `
    <h3>Prepare the move</h3>
    <p>Copies Git, working files, native conversations, uploads and reports. Move application data, SDKs and services separately. Keep credentials on their own device.</p>
    ${check('rebuild','Leave rebuildable dependencies and build caches at source for new transfers.',false)}
    ${check('prepared','I checked backup recovery, external dependencies and peak space including the 10 GiB receiver reserve.')}
    <button class="pj-primary" data-action="move" disabled>Move ${plan.pending} to ${target}</button>
    <small>Sessions stay stopped. Verify the project before switching new launches.</small>`;
  return `<h3>Project handoff</h3>
    <p>Confirm each applicable check and record any exceptions. This review covers development only.</p>
    ${Object.entries(checks).map(([key,text])=>check(key,text)).join('')}
    <label class="pj-field">Evidence or handover reference
      <input data-evidence maxlength="1000" required placeholder="Report name, test results or exceptions · no secrets" value="${esc(plan.review?.evidence)}">
    </label>
    <button class="pj-primary" data-action="verify" disabled>${plan.placed?'Save review':'Use '+target+' for new sessions'}</button>`;
}

function markup(plan) {
  const {device,targets,rows,blockers,checked,busy,job} = plan;
  const target = targets.find(d=>d.id===device);
  const issues = rows.filter(s=>s.issue);
  const retries = rows.filter(s=>s.retry);
  const linked = rows.filter(s=>s.parent).length;
  const history = rows.filter(s=>s.history).length;
  const clear = !busy && !issues.length && !blockers.length;
  const current = rows.find(s=>s.phase && !['complete','failed','cancelled'].includes(s.phase));
  const status = busy ? job?.pause ? 'Pausing after this session' : 'Transfer in progress'
    : !clear ? 'Needs attention' : plan.pending ? checked ? 'Ready to move' : 'Review before moving'
    : checked ? 'Device checks passed' : plan.review ? 'Handoff reviewed' : plan.placed ? 'Sessions on host' : 'Check the destination';
  const tools = Object.entries(checked?.tools || {}).filter(([,v])=>v).map(([k,v])=>esc(k)+' '+esc(v));
  if (checked?.launchHead) tools.push('Launch HEAD '+esc(checked.launchHead.slice(0,9)));
  const summary = [count(rows.length-linked,'root'),count(linked,'helper'),`${rows.filter(r=>r.state==='waiting').length} waiting`,
    history ? history+' history only' : ''].filter(Boolean).join(' · ');
  const session = s => `<div class="hm-session">
    <div><a href="session?id=${encodeURIComponent(s.id)}">${esc(s.title)}</a>
    <small>${esc(s.id)} · ${esc(s.tool)} · ${esc(hostName(s.host))}${s.parent?' · child of '+esc(s.parent):''}</small>
    ${s.failure?`<small class="hm-alert">${esc(s.failure)}</small>`:''}</div>
    <span class="${s.issue?'hm-alert':''}">${esc(s.issue || (s.history?'History only':s.retry?'Retry original transfer':s.here?s.state:'Ready'))}</span></div>`;
  return `<div class="hm-route">
    <div><small>Project host</small><strong>${esc(hostName(plan.owner))}</strong>
    <small>New sessions · ${esc(plan.launch || 'Default device')}</small></div>
    <span aria-hidden="true">${plan.owner===device?'·':'→'}</span>
    <label class="pj-field">${plan.owner===device?"Check device":"Destination"}
    <select ${!targets.length||busy?'disabled':''}>
      ${targets.map(d=>`<option value="${esc(d.id)}" ${d.id===device?'selected':''}>${esc(d.label)}${d.online?'':' · offline'}</option>`).join('') || '<option>No paired devices</option>'}
    </select><small>${target?.online?space(checked?.free ?? target.free):'Connection required'}</small></label>
  </div>
  <div class="hm-status">
    <div><h2 class="${clear?'':'hm-alert'}">${status}</h2>
    <small>${rows.length-plan.pending} of ${count(rows.length,"session")} on ${esc(device || 'destination')}</small></div>
    ${busy ? job?.running && !job.pause ? '<button data-action="pause">Pause after current</button>' : '' :
      `<button class="${checked || !clear?'':'pj-primary'}" data-action="inspect">${checked || !clear?'Check again':'Run checks'}</button>`}
  </div>
  <div class="hm-track"><i style="width:${rows.length?100*(1-plan.pending/rows.length):0}%"></i></div>
  <small>${summary}</small>
  ${checked?`<small class="hm-pass">Checked ${esc(new Date(checked.at).toLocaleTimeString())} · ${tools.join(' · ')}</small>`:''}
  ${current?`<small>${esc(current.title)} · ${esc(current.phase)}</small>`:''}
  ${retries.length&&!busy?`<div class="pj-warn">${count(retries.length,'failed transfer')} · Moving again retries the original operation and copy settings.</div>`:''}
  ${[...blockers,job?.error].filter(Boolean).map(b=>`<div class="pj-warn">${esc(b)}</div>`).join('')}
  ${plan.review?`<div class="hm-record">Last review · ${esc(new Date(plan.review.checked_at).toLocaleString())}<small>${esc(plan.review.evidence)}</small></div>`:''}
  ${rows.length?`<details ${(issues.length||retries.length)&&!busy?'open':''}><summary>${issues.length&&!busy?issues.length+' to resolve · ':''}Session inventory (${rows.length})</summary>
    <div class="hm-list">${[...issues,...rows.filter(s=>!s.issue)].map(session).join('')}</div></details>`:''}
  ${clear && checked?handoff(plan):''}
  <small class="hm-foot">Originals stay in place. Running sessions and production permissions stay unchanged.</small>`;
}

export function hostMigration(panel, url, placed) {
  const path = url+'/host-migration';
  let plan, timer, loading = false, active = false;
  panel.innerHTML = '<div role="status" class="hm-message"></div><small data-hm-outside hidden></small><fieldset></fieldset>';
  const box = panel.querySelector('fieldset'), message = panel.firstElementChild;
  const items = () => [...box.querySelectorAll('[data-item]')];
  const evidence = () => box.querySelector('[data-evidence]')?.value.trim();
  const poll = () => {
    clearTimeout(timer);
    if (active && panel.isConnected && plan?.busy) timer = setTimeout(()=>load('refresh'),3000);
  };
  async function load(action, device = plan?.device) {
    if (loading || !panel.isConnected || !active) return;
    clearTimeout(timer);
    loading = box.disabled = true;
    const writing = !['refresh','inspect'].includes(action);
    message.textContent = action==='inspect'?'Checking workspaces, conversations and device tools…':writing?'Saving…':!plan?'Loading sessions…':'';
    try {
      const params = new URLSearchParams({device:device||'',inspect:action==='inspect'?'1':'0'});
      const result = writing ? await api(path,{
        method:'POST',headers:{'content-type':'application/json','x-aios-pairing':'1'},
        body:JSON.stringify({ action,device,token:plan.token,evidence:evidence(),
          ...Object.fromEntries(items().map(i=>[i.dataset.item,i.checked])) }),
      }) : await api(path+'?'+params);
      if (!panel.isConnected) return;
      const open = box.querySelector('details')?.open, scroll = box.querySelector('.hm-list')?.scrollTop;
      plan = result;
      box.innerHTML = markup(plan);
      if (open && action==='refresh' && box.querySelector('details')) {
        box.querySelector('details').open = true;
        box.querySelector('.hm-list').scrollTop = scroll;
      }
      message.textContent = '';
      if (action==='verify') placed(plan.owner);
    } catch (error) {
      message.textContent = error.message;
      if (writing) message.scrollIntoView({block:'nearest'});
      if (!plan) box.innerHTML = '<button data-action="refresh">Retry</button>';
      else if (box.querySelector('select')) box.querySelector('select').value = plan.device;
    } finally { loading = box.disabled = false; poll(); }
  }
  box.onchange = e => { if (e.target.matches('select')) load('refresh',e.target.value); };
  box.oninput = () => {
    const button = box.querySelector('[data-action=move],[data-action=verify]');
    if (button) button.disabled = items().some(i=>i.required&&!i.checked) || (button.dataset.action==='verify'&&!evidence());
  };
  box.onclick = e => { if (e.target.dataset.action) load(e.target.dataset.action); };
  return visible => {
    active = visible;
    if (!active) clearTimeout(timer);
    else if (!plan || plan.busy || !plan.checked) load('refresh');
  };
}
