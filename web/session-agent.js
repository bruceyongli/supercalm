// The composer, drafts and Story stay mounted. A dialog owns its own choices
// until the operator submits, and follows only the session that opened it.
import { api } from './common.js';

export async function openAgentChange({id,signal},catalog,refresh) {
  if (signal.aborted || document.querySelector('.agent-change')) return;
  const dialog=document.createElement('dialog');
  dialog.className='agent-change';
  dialog.setAttribute('aria-labelledby','agent-heading');
  dialog.innerHTML=`<div class="ac-heading"><div><small data-current></small><div role="heading" aria-level="2" id="agent-heading">Change agent</div></div>
    <button type="button" data-close aria-label="Close">×</button></div>
    <form hidden>
      <div class="ac-choices"><button type="button" data-tool="claude">Claude Code</button>
        <button type="button" data-tool="codex">Codex</button></div>
      <label>Model<select name="model"></select></label>
      <label>Reasoning<select name="effort"></select></label>
      <label hidden>Fast mode<input name="fast" type="checkbox"></label>
      <label>Context<select name="mode"></select></label>
      <label>Switch<select name="when"><option value="idle">After this turn</option><option value="now">Interrupt now</option></select></label>
      <p data-note></p>
      <button class="ac-primary" type="submit">Switch agent</button>
    </form>
    <div role="status">Checking session…</div>
    <button type="button" data-cancel hidden>Cancel change</button>`;
  document.body.append(dialog);
  const find=selector=>dialog.querySelector(selector);
  const form=find('form'),{model,effort,fast,mode,when}=form.elements;
  const status=find('[role=status]'),cancel=find('[data-cancel]'),submit=find('[type=submit]');
  const url='api/session/'+encodeURIComponent(id)+'/agent-change';
  const label=t=>t==='codex'?'Codex':'Claude Code';
  let info, tools, selected, timer;
  const close=()=>dialog.close();
  signal.addEventListener('abort',close,{once:true});
  dialog.onclose=()=>{clearTimeout(timer); signal.removeEventListener('abort',close); dialog.remove();};
  find('[data-close]').onclick=close;
  dialog.onclick=e=>{
    const r=dialog.getBoundingClientRect();
    if (e.target===dialog && (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)) close();
  };
  dialog.showModal();
  function options(sel,values,value) {
    sel.replaceChildren(...values.map(([id,title])=>new Option(title,id)));
    if (values.some(([id])=>id===value)) sel.value=value;
  }
  const meta=()=>tools.find(t=>t.id===selected);
  function levels() {
    const m=meta().models?.find(item=>item.id===model.value);
    const choices=m?.efforts || meta().efforts || [];
    effort.parentElement.hidden=!choices.length;
    options(effort,choices.map(x=>[x,x]),info.last[selected]?.effort || m?.defaultEffort || meta().defaultEffort);
    fast.parentElement.hidden=selected!=='codex' || !m?.supportsFast;
    fast.checked=!fast.parentElement.hidden && !!info.last[selected]?.fastMode;
  }
  function describe() {
    const same=selected===info.tool;
    find('#agent-heading').textContent=same?'Refresh context':'Change agent';
    submit.textContent=(when.value==='now'?'Interrupt & ':'')+(same?'Refresh context':'Switch to '+label(selected));
    find('[data-note]').textContent=(mode.value==='resume'?'Resume the last '+label(selected)+' conversation with a handoff. ':'Start a new conversation with a handoff. ')+
      'Story, files and managed agents stay here. CLI-only tasks may stop.';
  }
  function choose(t) {
    selected=t;
    for (const btn of form.querySelectorAll('[data-tool]')) {
      const current=btn.dataset.tool===info.tool;
      btn.textContent=current?'Refresh context':label(btn.dataset.tool);
    }
    for (const button of form.querySelectorAll('[data-tool]')) button.setAttribute('aria-pressed',String(button.dataset.tool===t));
    const previous=info.last[t];
    const list=(meta().models || []).map(m=>[m.id,m.label || m.id]);
    if (!list.length) list.push([meta().model || '',meta().modelLabel || 'Default']);
    options(model,list,list.some(([id])=>id===previous?.model)?previous.model:meta().model);
    const contexts=[['fresh','Fresh context']];
    if (previous?.resume) contexts.unshift(['resume','Resume last chat']);
    options(mode,contexts,contexts[0][0]);
    mode.disabled=contexts.length===1;
    when.value='idle';
    levels(); describe();
  }
  for (const button of form.querySelectorAll('[data-tool]')) button.onclick=()=>choose(button.dataset.tool);
  model.onchange=levels;
  mode.onchange=when.onchange=describe;
  function show(next) {
    if (signal.aborted || !dialog.open) return;
    clearTimeout(timer);
    const changed=info && info.since!==next.since;
    info=next;
    const c=info.change;
    find('[data-current]').textContent=label(info.tool)+' · '+(info.status==='working'?'Working':info.status==='waiting'?'Waiting':info.status);
    cancel.hidden=!c || !['waiting','failed'].includes(c.state);
    cancel.textContent=c?.state==='failed'?'Dismiss':'Cancel change';
    form.hidden=!!c;
    if (changed && !c) { refresh(); close(); return; }
    if (!c) {
      if (!['working','waiting'].includes(info.status)) {
        form.hidden=true;
        status.textContent='Resume this session before changing its agent.';
        return;
      }
      status.textContent='';
      choose(info.tool==='claude'?'codex':'claude');
      when.parentElement.hidden=info.status!=='working';
      return;
    }
    find('#agent-heading').textContent=c.state==='failed'?'Change unsuccessful':c.state==='waiting'?'Change queued':'Changing agent…';
    status.textContent=[label(c.tool),c.model].filter(Boolean).join(' · ')+' — '+(c.detail || 'Checking the new terminal…');
    if (c.state!=='failed') timer=setTimeout(()=>read(),1200);
  }
  function failed(e) { if (!signal.aborted) status.textContent=e.message; }
  async function read(body) {
    submit.disabled=cancel.disabled=true;
    try {
      const opts=body ? {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)} : {};
      show(await api(url,{...opts,signal}));
    } catch(e) { failed(e); }
    finally { submit.disabled=cancel.disabled=false; }
  }
  form.onsubmit=e=>{
    e.preventDefault();
    if (submit.disabled) return;
    void read({from:info.tool,since:info.since,tool:selected,mode:mode.value,model:model.value,
      effort:effort.value || null,fastMode:fast.checked,immediate:when.value==='now'});
  };
  cancel.onclick=()=>read({cancel:true});
  try {
    const data=await catalog();
    tools=[...(data.tools || []),...(data.hiddenTools || [])];
    if (!['claude','codex'].every(id=>tools.some(t=>t.id===id))) throw Error('Agent catalog unavailable.');
    await read();
  } catch(e) { failed(e); }
}
