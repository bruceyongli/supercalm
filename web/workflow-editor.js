import { escapeHtml as esc } from './common.js';
import { icon, tools } from './workflow-graph.js';
import { editImpact, isSource, orderSteps, projectDevice, workflowDevice } from './workflow-plan.js';
import { workflowCanvas } from './workflow-canvas.js';
import { templates, templateSteps } from './workflow-templates.js';

export const option=(id,label,selected=false)=>`<option value="${esc(id)}" ${selected?'selected':''}>${esc(label)}</option>`;
export function sessionOptions(sessions,tool,sid) {
  return option('','Choose a session',!sid)+sessions.filter(s=>(s.agent_profile || s.tool)===tool).map(s=>
    option(s.id,(s.title || s.id)+' · '+s.id,sid===s.id)).join('');
}

export function studioDialog(root,heading,html,action) {
  const dialog=document.createElement('dialog');
  dialog.className='wf-dialog';
  dialog.innerHTML=`<form><header><h2>${esc(heading)}</h2><button type="button" data-dismiss aria-label="Close">×</button></header>
    <div class="wf-dialog-body">${html}</div>
    <footer><span role="alert"></span>${action?`<button class="st-primary" type="submit">${esc(action)}</button>`:''}</footer></form>`;
  root.append(dialog);
  const q=s=>dialog.querySelector(s);
  const close=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  dialog.onclick=e=>{if(e.target===dialog)close();};
  q('[data-dismiss]').onclick=close;
  dialog.showModal();
  function submit(fn) {
    q('form').onsubmit=async e=>{
      e.preventDefault();
      const go=q('button[type=submit]');
      if(go.disabled) return;
      go.disabled=true;
      try {if(await fn()!==false)close();}
      catch(e){q('[role=alert]').textContent=e.message;}
      finally{go.disabled=false;}
    };
  }
  return {dialog,q,submit,close};
}

const button=(key,label,extra='')=>`<button type="button" data-${key} ${extra}>${label}</button>`;
const sourceNodes=[
  {id:'design',kind:'design',name:'Design',needs:[]},
  {id:'approval',kind:'human',name:'Design review',needs:['design']}
];
function editorShell(project,devices,device,versions,runs,flow){
  const pinned=projectDevice(project);
  const list=pinned?[devices.find(d=>d.id===pinned)||{id:pinned,label:pinned}]:devices;
  return `<div class="wb-meta">
    <input data-wf-name maxlength="100" placeholder="New workflow" aria-label="Workflow name">
    <span class="wb-project" title="${esc(project.name)}">${esc(project.name)}</span>
    <select data-wf-device aria-label="Device" ${pinned?'disabled title="Set by project placement"':''}>
      ${list.map(d=>option(d.id,d.label+(d.online?'':' · offline'),d.id===device)).join('')||option('','Choose at launch')}
    </select>
  </div>
  <div class="wb-prompt">
    <textarea rows="2" maxlength="2000" data-wf-brief aria-label="Workflow goal" placeholder="Describe the workflow, e.g. have two agents propose designs, let me pick one, then build and test it."></textarea>
    <textarea rows="2" maxlength="2000" data-wf-change hidden aria-label="Ask AI to edit the workflow" placeholder="Ask AI to change the workflow, e.g. add a review before sign-off."></textarea>
    <div class="wb-prompt-actions">${button('generate','Generate with AI')}${button('switch-goal','Edit shared goal','hidden')}</div>
  </div>
  <div class="wb-tools">
    <select data-wf-template aria-label="Templates">
      ${option('','Templates',true)}
      ${templates.map(([key,label])=>option(key,label)).join('')}
      ${runs.length?'<optgroup label="From parallel runs">'+runs.map(r=>option(r.id,r.title)).join('')+'</optgroup>':''}
    </select>
    <select data-wf-design aria-label="Design input" title="Attach a saved design and its approval step">
      ${option('','No design input')}${versions.map(v=>option(v.id,'v'+v.version+' · '+v.title)).join('')}
    </select>
    ${button('add',icon('plus')+'Agent')}${button('approval',icon('plus')+'Approval')}
    ${button('undo-step','↶','title="Undo" aria-label="Undo change"')}${button('redo-step','↷','title="Redo" aria-label="Redo change"')}
  </div>
  <div class="wb-main">
    <div class="wb-stage">
      <div class="wb-viewport" data-work-view tabindex="0" aria-label="Workflow canvas">
        <div class="wb-plane"><div class="wb-surface"></div></div>
      </div>
      <div class="wb-controls">
        ${button('zoom="out"',icon('minus'),'aria-label="Zoom out"')}${button('zoom="fit"','Fit','title="Fit workflow"')}${button('zoom="in"',icon('plus'),'aria-label="Zoom in"')}
        ${button('arrange','Auto layout')}
        ${button('expand-canvas',icon('expand'),'title="Expand canvas" aria-label="Expand canvas" aria-pressed="false"')}
        <small>Drag to move · Connect with +</small>
      </div>
    </div>
    <div class="wb-side"></div>
  </div>
  <div role="status" data-wb-note></div>
  <div class="wb-save">
    ${flow?button('delete-flow','Delete workflow'):''}
    <small>Saving never starts a session or sends a message.</small>
  </div>`;
}

export function editWorkflow(root,{catalog,sessions,versions,runs,focusDesign,focusRun,save,project,devices,flow,focus,plan,remove}) {
  const id=flow?.id || crypto.randomUUID();
  const pickDesign=flow?.designId || focusDesign;
  if(flow?.design && !versions.some(v=>v.id===pickDesign))versions.unshift({...flow.design,title:flow.design.brief.slice(0,80)});
  const selectedRun=runs.find(r=>r.id===focusRun);
  const device=workflowDevice(project,devices,flow?.device || selectedRun?.device);
  const {dialog,q,submit,close}=studioDialog(root,flow?'Edit workflow':'New workflow',
    editorShell(project,devices,device,versions,runs,flow),flow?'Save changes':'Create workflow');
  dialog.classList.add('wf-builder');
  dialog.setAttribute('aria-label',flow?'Edit workflow':'New workflow');
  q('header h2').replaceWith(q('.wb-meta'));
  q('footer').prepend(q('.wb-save'));
  const expand=q('[data-expand-canvas]');
  expand.onclick=()=>{
    const full=dialog.classList.toggle('wb-wide');
    expand.setAttribute('aria-pressed',String(full));
    expand.title=full?'Show step settings':'Expand canvas';
    expand.setAttribute('aria-label',expand.title);
  };
  const title=q('[data-wf-name]'),brief=q('[data-wf-brief]'),source=q('[data-wf-design]'),template=q('[data-wf-template]');
  const generate=q('[data-generate]'),request=q('[data-wf-change]'),toggle=q('[data-switch-goal]');
  // Instructions for changing the graph stay out of the shared task brief.
  function promptMode(revise,canRevise=true){
    brief.hidden=revise;
    request.hidden=!revise;
    toggle.hidden=!canRevise;
    toggle.textContent=revise?'Edit shared goal':'Back to AI';
    generate.hidden=canRevise && !revise;
    generate.textContent=revise?'Revise with AI':'Generate with AI';
  }
  toggle.onclick=()=>{
    promptMode(request.hidden);
    (brief.hidden?request:brief).focus();
  };
  const side=q('.wb-side'),note=q('[data-wb-note]'),alert=q('[role=alert]'),go=q('[type=submit]');
  const sessionMap=new Map(sessions.map(s=>[s.id,s]));
  for(const s of flow?.steps || [])if(s.session && !sessionMap.has(s.sid))sessionMap.set(s.sid,s.session);
  const undo=[],redo=[];
  let steps=[],active,nextIndex=flow?.nextIndex ?? (flow?.steps.filter(s=>!isSource(s)).length || 0);
  let waiting=false,changed=!!flow,priorDesign=pickDesign || '';
  const newId=()=>'n'+nextIndex++;
  const selected=()=>steps.find(s=>s.id===active);
  const bound=s=>sessionMap.get(s.sid);
  const missing=s=>s.kind==='agent' && !s.sid && !catalog.some(t=>t.id===s.tool) &&
    !flow?.steps.some(n=>n.id===s.id && !n.sid && n.tool===s.tool);
  const unresolved=()=>steps.filter(missing).length;
  function designSteps(){
    if(source.value===flow?.designId)return flow.steps.filter(isSource);
    const version=versions.find(v=>v.id===source.value);
    return [sourceNodes[0],{...sourceNodes[1],completedAt:version?.approvedAt}];
  }
  const reviewStatus=s=>s.completedAt?'Approved':s.state==='locked'?'Awaiting revision':'Pending approval';
  const describe=s=>s.id==='design'?source.selectedOptions[0]?.textContent:s.id==='approval'?reviewStatus(s):
    s.missing?'Choose an agent':s.reopen?'Will reopen':s.completedAt?'Completed':
    s.kind==='human'?'Approval':s.sid?bound(s)?.title || s.sid:'New session';
  function notice(text){
    const count=unresolved();
    note.textContent=text || (count?`${count} unavailable ${count===1?'agent':'agents'}. Choose an agent or existing session for each marked step.`:'');
  }
  const snapshot=()=>({steps:structuredClone(steps),active,title:title.value,goal:brief.value,designId:priorDesign,changed,revise:!request.hidden,canRevise:!toggle.hidden});
  let field,currentTemplate='';
  function checkpoint(key){
    if(key && field===key)return;
    if(key!==brief && key!==title)template.value=currentTemplate='';
    field=key;
    undo.push(snapshot());if(undo.length>50)undo.shift();
    redo.length=0;if(key!==brief && key!==title)changed=true;
    syncUndo();
  }
  function syncUndo(){
    q('[data-undo-step]').disabled=!undo.length;
    q('[data-redo-step]').disabled=!redo.length;
  }
  function undoChange(stack,inverse){
    if(!stack.length || waiting)return;
    inverse.push(snapshot());
    const state=stack.pop();
    steps=state.steps;active=state.active;title.value=state.title;brief.value=state.goal;
    promptMode(state.revise,state.canRevise);
    template.value=currentTemplate='';source.value=priorDesign=state.designId;changed=state.changed;field=null;
    draw();
  }
  q('[data-undo-step]').onclick=()=>undoChange(undo,redo);
  q('[data-redo-step]').onclick=()=>undoChange(redo,undo);
  dialog.onkeydown=e=>{
    if(e.key==='Enter' && e.target.tagName==='INPUT')e.preventDefault();
    if((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='z' && !e.target.matches('input,textarea')){
      e.preventDefault();(e.shiftKey?q('[data-redo-step]'):q('[data-undo-step]')).click();
    }
  };
  function select(key){
    if(dialog.classList.contains('wb-wide'))expand.click();
    active=key;field=null;draw();
  }
  function updateNeeds(key,needs){
    const copy=steps.map(s=>s.id===key?{...s,needs}:s);
    let ordered;
    try{ordered=orderSteps(copy,!!source.value);}catch(e){notice(e.message);inspector();return;}
    checkpoint();
    for(const node of ordered)if(node.needs.length===1 && node.needs[0]==='approval')node.needs=[];
    steps=ordered;active=key;draw();
  }
  function connect(from,to){
    const node=steps.find(s=>s.id===to);
    if(!node){notice('Design inputs and their reviews are managed together.');return;}
    if(from==='approval' && !node.needs.length){notice('This first step requires design approval.');return;}
    const needs=node.needs.includes(from)?node.needs.filter(id=>id!==from):[...node.needs,from];
    updateNeeds(to,needs);
  }
  const canvas=workflowCanvas(dialog,{select,connect,describe,notice,move(key,positions){
    checkpoint();
    for(const s of steps)s.point=positions.get(s.id);
    active=key;draw();
  }});
  function ordered(){
    return orderSteps(steps.map(s=>({...s,needs:source.value && !s.needs.length?['approval']:s.needs})),!!source.value);
  }
  function paint(follow=false){
    const rows=ordered();
    const impact=flow && editImpact(flow,rows,source.value,brief.value.trim());
    for(const s of rows){
      s.missing=missing(s);
      if(s.completedAt && impact?.changed.has(s.id)){
        s.reopen=true;
        s.completedAt=null;
      }
    }
    const all=source.value?[...designSteps(),...rows]:rows;
    if(!all.some(s=>s.id===active))active=steps[0].id;
    canvas.draw(all,active,follow);
  }
  function draw(follow=false){
    notice('');alert.textContent='';syncUndo();
    go.disabled=waiting || !!unresolved();
    source.title=source.value?source.selectedOptions[0].textContent:'Attach a saved design and its approval step';
    paint(follow);
    inspector();
    for(const el of dialog.querySelectorAll('[data-add],[data-approval],[data-copy]'))el.disabled=steps.length>=20;
  }
  function inspector(){
    const s=selected();
    side.scrollTop=0;
    if(!s){
      side.innerHTML=`<h3>Design & approval</h3><p>${esc(source.selectedOptions[0].textContent)}</p>
        <p>Design review · <strong>${reviewStatus(designSteps()[1])}</strong></p>
        <p>The design and its review stay together. Choose another version in Design input or remove both steps.</p>
        ${button('detach','Remove design input')}`;
      q('[data-detach]').onclick=()=>{source.value='';source.onchange();};
      return;
    }
    const human=s.kind==='human', config=catalog.find(t=>t.id===s.tool);
    const models=config?.models || [];
    const efforts=models.find(m=>m.id===s.model)?.efforts || config?.efforts || [];
    const candidates=[...sessionMap.values()].filter(r=>r.id===s.sid || (r.project_id===project.id &&
      !steps.some(n=>n.sid===r.id) && (r.agent_profile || r.tool) in tools));
    const sessionLabel=r=>[tools[r.agent_profile || r.tool],r.title || r.id,r.execution_node,r.id].filter(Boolean).join(' · ');
    const settings=(key,label,rows)=>`<label>${label}<select data-prop="${key}">${option('','Agent default',!s[key])}
      ${s[key] && !rows.some(t=>t.id===s[key])?option(s[key],s[key],true):''}
      ${rows.map(t=>option(t.id,t.label || t.id,t.id===s[key])).join('')}</select></label>`;
    side.innerHTML=`<div class="wb-fields" data-row="${steps.indexOf(s)}">
      <div class="wb-step-head"><strong>${human?'Approval':'Agent step'}</strong>
        ${!human?button('copy','Duplicate','title="Add a parallel copy"'):''}
        ${button('remove','Remove',steps.length===1?'disabled':'')}
      </div>
      ${missing(s)?'<p class="wb-warning">This agent is unavailable. Choose another agent or link a session below.</p>':''}
      <label>Name<input data-prop="name" maxlength="50" value="${esc(s.name)}"></label>
      ${human?'':`<label>Session<select data-prop="sid">${option('','New session when started',!s.sid)}
        ${s.sid && !bound(s)?option(s.sid,'Unavailable · '+s.sid,true):''}
        ${candidates.length?`<optgroup label="Existing in ${esc(project.name)}">${candidates.map(r=>option(r.id,sessionLabel(r),r.id===s.sid)).join('')}</optgroup>`:''}
      </select></label>
      ${s.sid?`<small>${esc([tools[s.tool],bound(s)?.model,bound(s)?.effort,bound(s)?.execution_node].filter(Boolean).join(' · '))} · Existing work stays in the session.</small>`:
      `<label>Agent<select data-prop="tool">${config?'':option(s.tool,tools[s.tool]+' · unavailable',true)}${catalog.map(t=>option(t.id,t.label || tools[t.id],t.id===s.tool)).join('')}</select></label>`}`}
      <label>${human?'What to confirm':'Task'}<textarea rows="3" maxlength="3000" data-prop="task">${esc(s.task)}</textarea></label>
      <details data-inputs><summary>Inputs · ${s.needs.length || (source.value?1:0)}</summary>
        ${source.value && !s.needs.length?'<small>Starts after design approval.</small>':''}
        ${source.value && s.needs.length?`<label><input type="checkbox" data-need="approval" ${s.needs.includes('approval')?'checked':''}>Design review</label>`:''}
        ${steps.filter(n=>n!==s).map(n=>`<label><input type="checkbox" data-need="${n.id}" ${s.needs.includes(n.id)?'checked':''}>${esc(n.name)}</label>`).join('') || '<small>Only step in this workflow.</small>'}
      </details>
      <details data-more><summary>${human || s.sid?'Acceptance criteria':'Model, effort & checks'}</summary>
        ${human || s.sid?'':settings('model','Model',models)+settings('effort','Effort',efforts.map(id=>({id})))}
        <label>Acceptance criteria<textarea rows="2" maxlength="1200" data-prop="checks">${esc(s.checks || '')}</textarea></label>
      </details></div>`;
    if(q('[data-copy]'))q('[data-copy]').onclick=()=>add('copy');
    q('[data-remove]').onclick=()=>{
      checkpoint();
      steps=steps.filter(n=>n!==s);
      // Bridge through a removed node, retaining the other dependencies.
      for(const next of steps)if(next.needs.includes(s.id))
        next.needs=[...new Set(next.needs.flatMap(id=>id===s.id?s.needs:[id]))];
      active=steps[0].id;draw(true);
    };
  }
  dialog.onbeforeinput=e=>{
    if(e.target!==request && e.target.matches('input,textarea'))checkpoint(e.target);
  };
  brief.oninput=()=>{if(flow)paint();};
  side.oninput=e=>{
    const key=e.target.dataset.prop,s=selected();
    if(!s || !key || e.target.tagName==='SELECT')return;
    s[key]=e.target.value;
    if(key==='name')canvas.rename(s.id,s.name);
    else if(flow)paint();
  };
  side.onchange=e=>{
    const key=e.target.dataset.prop,s=selected(),value=e.target.value;
    const need=e.target.dataset.need;
    if(!s || (!need && (!key || e.target.tagName!=='SELECT')))return;
    const scroll=side.scrollTop,inputs=q('[data-inputs]').open,more=q('[data-more]').open;
    if(need)connect(need,s.id);
    else setOption(s,key,value);
    q('[data-inputs]').open=inputs;
    q('[data-more]').open=more;
    side.scrollTop=scroll;
    q(need?'[data-need="'+need+'"]':'[data-prop="'+key+'"]')?.focus({preventScroll:true});
  };
  function setOption(s,key,value){
    checkpoint();
    s[key]=value;
    if(key==='sid' || key==='tool'){
      if(key==='sid' && bound(s))s.tool=bound(s).agent_profile || bound(s).tool;
      s.model=s.effort='';
    }
    if(key==='model')s.effort='';
    draw();
  }
  function arrange(){
    for(const s of steps)delete s.point;
    draw(true);
  }
  q('[data-arrange]').onclick=()=>{checkpoint();arrange();};
  function add(kind){
    const s=selected();
    if(steps.length>=20)return;
    checkpoint();
    if(dialog.classList.contains('wb-wide'))expand.click();
    const node={id:newId(),kind,needs:s?[s.id]:[]};
    if(kind==='copy'){
      Object.assign(node,{name:s.name.slice(0,44)+' copy',task:s.task,kind:'agent',tool:s.tool,
        effort:s.effort,model:s.model,checks:s.checks,needs:[...s.needs]});
      steps.splice(steps.indexOf(s)+1,0,node);
      for(const next of steps)if(next.needs.includes(s.id))next.needs.push(node.id);
    }else{
      if(kind==='human')Object.assign(node,{name:'Approval',task:'Review the inputs and decide whether to proceed.'});
      else Object.assign(node,{name:'New step',tool:catalog[0]?.id || 'codex',task:'Complete this step and report results.'});
      steps.push(node);
    }
    active=node.id;draw(true);
    q('[data-prop=name]').select();
  }
  q('[data-add]').onclick=()=>add('agent');
  q('[data-approval]').onclick=()=>add('human');
  source.onchange=()=>{
    checkpoint();
    priorDesign=source.value;
    if(!source.value)for(const s of steps)s.needs=s.needs.filter(key=>key!=='approval');
    draw(true);
  };
  function install(rows,prior=[]){
    const ids=rows.map(s=>prior[s.ref]?.id || newId());
    steps=rows.map(({name,task,kind,tool,after,sid,ref},i)=>{
      const keep=prior[ref];
      const needs=after.map(k=>ids[k]);
      if(needs.length && keep?.needs.includes('approval'))needs.unshift('approval');
      return {id:ids[i],name,task,kind,tool,sid:keep?.sid || sid,model:keep?.model,effort:keep?.effort,
        checks:keep?.checks,completedAt:keep?.completedAt,point:keep?.point,needs};
    });
    active=steps[0].id;
    draw();
  }
  function preset(value){
    const run=runs.find(r=>r.id===value);
    if(run){
      const rows=run.lanes.map((l,i)=>({kind:'agent',name:(tools[l.tool]||l.tool)+' · '+(i+1),
        tool:l.tool,task:run.title,sid:l.sessionId || '',after:[]}));
      rows.push({kind:'human',name:'Choose result',task:'Compare the handoffs and record the chosen result.',after:rows.map((_,i)=>i)});
      title.value=run.title.slice(0,100);
      source.value=priorDesign='';
      install(rows);
    }else install(templateSteps(value));
    template.value=currentTemplate=value;
  }
  template.onchange=async()=>{
    const value=template.value;
    if(!value)return;
    if(!currentTemplate || runs.some(r=>r.id===currentTemplate)){
      template.value=currentTemplate;
      const ok=await confirmChange('Replace these steps?',
        '<p>Using this template replaces the current steps, connections and session links in this draft. You can undo this change before saving.</p>','Replace steps');
      if(!ok)return;
    }
    checkpoint();preset(value);
  };
  const controller=new AbortController();
  dialog.addEventListener('close',()=>controller.abort(),{once:true});
  generate.onclick=async()=>{
    const prompt=brief.hidden?request:brief;
    const intent=prompt.value.trim();
    if(!intent){notice(brief.hidden?'Describe the change first.':'Describe your goal first.');prompt.focus();return;}
    const prior=changed?steps:[];
    const current=prior.map(s=>({name:s.name,tool:s.tool,task:s.task,after:s.needs.filter(n=>n!=='approval').map(n=>prior.findIndex(x=>x.id===n))}));
    waiting=true;
    generate.textContent='Planning…';go.disabled=true;
    q('.wf-dialog-body').inert=true;
    notice('Preparing a draft. No sessions will start.');
    try{
      const result=await plan({intent,current,goal:brief.hidden?brief.value:undefined},controller.signal);
      if(!dialog.open)return;
      checkpoint();
      if(!title.value.trim())title.value=result.title;
      template.value='';
      request.value='';
      promptMode(true);
      install(result.steps,prior);
      notice('Draft ready. Review the steps or undo to restore the previous graph.');
    }catch(e){if(dialog.open)notice(e.message);}
    finally{waiting=false;go.disabled=!!unresolved();generate.textContent=brief.hidden?'Revise with AI':'Generate with AI';q('.wf-dialog-body').inert=false;}
  };
  function confirmChange(heading,body,label){
    return new Promise(resolve=>{
      const dlg=studioDialog(root,heading,body,label);
      dlg.q('footer').insertAdjacentHTML('afterbegin',button('keep-editing','Keep editing'));
      dlg.q('[data-keep-editing]').onclick=dlg.close;
      dlg.q('[data-keep-editing]').focus();
      dlg.dialog.addEventListener('close',()=>resolve(false),{once:true});
      dlg.submit(()=>{resolve(true);});
    });
  }
  if(flow)q('[data-delete-flow]').onclick=async()=>{
    if(waiting || (go.disabled && !unresolved()))return;
    const confirm=studioDialog(root,'Delete workflow?',`<h3>${esc(flow.title)}</h3>
      <p>This removes the workflow, its history and its session links. Sessions, files and saved designs will stay intact. Running work will continue.</p>`,'Delete workflow');
    confirm.dialog.classList.add('wb-delete');
    confirm.submit(async()=>{await remove();close();});
  };
  submit(async()=>{
    if(request.value.trim()){
      promptMode(true);
      request.focus();
      notice('This request has not been applied. Choose Revise with AI or clear the request before saving.');
      return false;
    }
    const rows=ordered();
    const goal=brief.value.trim(),name=title.value.trim() || goal.split(/[\n。.!?]/)[0].trim().slice(0,100) || rows[0].name;
    const bad=rows.find(s=>!s.name.trim() || !s.task.trim());
    if(bad){select(bad.id);throw Error('Give this step a name and task.');}
    const ids=new Map(rows.map((s,i)=>[s.id,flow?s.id:'n'+i]));
    const body={action:flow?'edit':'create',id,rev:flow?.rev,title:name,device:q('[data-wf-device]').value,goal,designId:source.value || null,
      steps:rows.map(({id,name,kind,needs,task,checks,tool,model,effort,sid,point})=>({
        id:ids.get(id),name,kind,task,checks,tool,model,effort,sid,point,needs:needs.map(key=>ids.get(key)||key)
      }))};
    if(flow){
      const impact=editImpact(flow,rows,body.designId,goal);
      const detached=flow.steps.filter(s=>s.sid && !rows.some(n=>n.id===s.id && n.sid===s.sid));
      if(impact.completed.length || detached.length || impact.removed.length){
        const names=nodes=>esc(nodes.map(s=>s.name).join(' · '));
        const ok=await confirmChange('Review workflow changes',[
          impact.removed.length?`<p>Remove steps<br>${names(impact.removed)}</p>`:'',
          impact.completed.length?`<p>Clear completed results and reopen affected work<br>${names(impact.completed)}</p>`:'',
          detached.length?`<p>Detach existing sessions<br>${names(detached)}</p>`:'',
          '<p>No sessions will be stopped or sent a message. Files and saved designs stay intact.</p>'
        ].join(''),'Confirm changes');
        if(!ok)return false;
        body.confirmReset=true;
      }
    }
    await save(body,flow && (ids.get(active) || (source.value && active)));
  });
  title.value=flow?.title || versions.find(v=>v.id===pickDesign)?.title.slice(0,100) || '';
  brief.value=flow?.goal || '';
  source.value=priorDesign;
  if(flow){
    brief.placeholder='Optional goal shared with every agent in the workflow.';
    promptMode(true);
    steps=flow.steps.filter(s=>!isSource(s)).map(({id,kind,name,task,checks,needs,model,effort,tool,sid,point,completedAt})=>({
      id,kind,name,task,checks,needs:needs.length===1 && needs[0]==='approval'?[]:[...needs],model,effort,tool,sid,point,completedAt}));
    active=focus || steps.find(n=>!n.completedAt)?.id || steps[0].id;
    draw(true);
  }else{
    preset(selectedRun?.id || (focusDesign?'pair':'series'));
    brief.focus();
  }
  const draft=()=>JSON.stringify([title.value,brief.value,request.value,q('[data-wf-device]').value,source.value,steps]);
  const initial=draft();
  async function dismiss(){
    if(draft()===initial || await confirmChange('Discard unsaved changes?',
        '<p>Your edits will be lost if you leave this workflow.</p>','Discard changes'))close();
  }
  dialog.oncancel=e=>{e.preventDefault();dismiss();};
  dialog.onclick=e=>{if(e.target===dialog)dismiss();};
  q('[data-dismiss]').onclick=dismiss;
}
