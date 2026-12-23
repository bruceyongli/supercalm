import { api, escapeHtml as esc } from './common.js';

const pending = job => ['queued','installing','offline'].includes(job?.phase);
const titles = { codex:'Codex', claude:'Claude Code' };

function running(sessions, tool, installed) {
  const matches = sessions?.filter(s=>s.tool===tool);
  if (!matches) return '—';
  if (!matches.length) return 'No sessions';
  const counts = new Map();
  for (const {version} of matches) counts.set(version,(counts.get(version)||0)+1);
  const summary = [...counts].map(([v,n])=>esc(v||'Unknown')+' × '+n).join(', ');
  return '<details><summary>'+summary+'</summary>'+matches.map(s=>
    '<div>'+esc(s.id)+' · '+esc(s.version||'Unknown')+(s.version && installed && s.version!==installed?' · previous version':'')+'</div>').join('')+'</details>';
}
function jobLabel(job, current) {
  if (!job) return '';
  const text = {queued:job.error||'Queued',installing:'Installing',offline:'Waiting for connection',failed:job.error,
    verified:current===job.current?'Verified':''}[job.phase];
  return text ? '<small data-phase="'+esc(job.phase)+'">'+esc(text)+(pending(job)?' · '+esc(job.version):'')+'</small>' : '';
}
function card(data,tool) {
  const latest=data.latest[tool], target=data.targets[tool];
  const jobs=data.jobs.filter(j=>j.tool===tool);
  const canUpdate = d => !pending(jobs.find(j=>j.device===d.id)) && latest &&
    (!d.installed?.[tool] || d.installed[tool].localeCompare(latest,'en',{numeric:true})<0);
  const button = (id,label,enabled) => '<button type="button" class="dk-reply-btn" data-update-tool="'+tool+'" data-destination="'+esc(id)+'" '+(enabled?'':'disabled')+'>'+label+'</button>';
  const rows = data.devices.map(d=>{
    const installed=d.installed?.[tool], job=jobs.find(j=>j.device===d.id);
    return '<div class="st-tool-row"><div><b>'+esc(d.label)+'</b>'+(!d.online?'<small>Offline</small>':'')+'</div>'+
      '<div><span class="st-tool-label">Installed </span>'+esc(installed||'—')+jobLabel(job,installed)+'</div>'+
      '<div><span class="st-tool-label">Running </span>'+running(d.sessions,tool,installed)+'</div>'+
      button(d.id,!d.online?'Queue':job?.phase==='failed'?'Retry':'Update',canUpdate(d))+
      (d.error?'<small class="st-tool-error">'+esc(d.error)+'</small>':'')+'</div>';
  }).join('');
  return '<section class="ob-card st-tool"><div class="st-device-heading"><div><strong>'+titles[tool]+'</strong>'+
    '<small>'+(latest?'Latest '+esc(latest):'Registry unavailable')+(target?' · New devices '+esc(target):'')+'</small></div>'+
    button('*','Update all devices',latest && (target!==latest || data.devices.some(canUpdate)) && !jobs.some(j=>j.phase==='installing'))+'</div>'+
    '<div class="st-tool-row st-tool-head"><span>Device</span><span>Installed</span><span>Running · sessions</span></div>'+rows+'</section>';
}

export function mountToolSettings(host) {
  const list=host.querySelector('[data-tool-list]'), note=host.querySelector('[role=status]');
  const refresh=host.querySelector('[data-tool-refresh]');
  let stopped=false, sending=false, timer, generation=0, data;
  function paint() {
    if (!data?.devices?.length) { list.textContent='No execution devices connected.'; return; }
    const opened=[...list.querySelectorAll('details')].map(d=>d.open);
    list.innerHTML=Object.keys(titles).map(tool=>card(data,tool)).join('');
    list.querySelectorAll('details').forEach((d,i)=>{d.open=!!opened[i];});
    if (sending) list.querySelectorAll('button').forEach(b=>{b.disabled=true;});
  }
  function schedule() {
    clearTimeout(timer);
    if (stopped) return;
    const poll=data?.jobs?.some(pending);
    timer=setTimeout(()=>load(false,poll),poll?3000:60000);
  }
  async function load(force=false, poll=false) {
    if (stopped || sending) return;
    if (!force && data && document.hidden) { schedule(); return; }
    const token=++generation;
    try {
      if (force) refresh.disabled=true;
      if (poll) {
        const state=await api('api/tools/rollout');
        if (token!==generation || stopped) return;
        if (!note.textContent && JSON.stringify(state.jobs)===JSON.stringify(data.jobs)) return;
      }
      const next=await api('api/tools/devices'+(force?'?force=1':''));
      if (token!==generation || stopped) return;
      data=next;
      note.textContent='';
      paint();
    } catch(e) {
      if (!stopped && token===generation) {
        note.textContent='Version check failed. '+e.message;
        if (!data) list.textContent='';
        else paint();
      }
    } finally { if (token===generation && !stopped) {refresh.disabled=false; schedule();} }
  }
  list.onclick=async event=>{
    const b=event.target.closest('[data-update-tool]');
    if (!b || b.disabled || sending) return;
    ++generation;
    sending=true; refresh.disabled=true;
    clearTimeout(timer);
    note.textContent='Queueing update…';
    paint();
    try {
      await api('api/tools/rollout',{method:'POST',headers:{'content-type':'application/json','x-aios-pairing':'1'},
        body:JSON.stringify({tool:b.dataset.updateTool,device:b.dataset.destination})});
      sending=false;
      await load();
    } catch(e) {
      if (stopped) return;
      sending=false; refresh.disabled=false;
      note.textContent=e.message;
      paint(); schedule();
    }
  };
  const reload=()=>load(true);
  refresh.onclick=reload;
  window.addEventListener('execution-devices-changed',reload);
  void load();
  return ()=>{stopped=true;clearTimeout(timer);window.removeEventListener('execution-devices-changed',reload);};
}
