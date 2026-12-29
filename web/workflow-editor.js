import { escapeHtml as esc } from './common.js';
import { tools } from './workflow-graph.js';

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
      try {await fn();close();}
      catch(e){q('[role=alert]').textContent=e.message;}
      finally{go.disabled=false;}
    };
  }
  return {dialog,q,submit,close};
}

const agent=(tool,name,task,needs=[])=>({kind:'agent',tool,name,task,needs});
const human=(name,task,needs)=>({kind:'human',name,task,needs});
export function editWorkflow(root,{catalog,sessions,versions,runs,focusDesign,focusRun,save,projectName,devices,preferred}) {
  const id=crypto.randomUUID();
  const pickDesign=versions.find(v=>v.id===focusDesign);
  const selectedRun=runs.find(r=>r.id===focusRun);
  const {dialog,q,submit}=studioDialog(root,'New workflow',`
    <div class="wf-pair"><label>Project<input readonly value="${esc(projectName)}"></label>
      <label>Preferred device<select data-wf-device>${option('','Choose at launch')}${devices.map(d=>option(d.id,d.label,d.id===preferred)).join('')}</select></label></div>
    <div class="wf-pair">
      <label>Name<input required maxlength="100" data-wf-name placeholder="What are we delivering?"></label>
      <label>Start from<select data-wf-template>
        ${option('pair','Parallel approaches')}
        ${option('series','Work & review')}
        ${option('blank','Custom steps')}
        ${runs.map(r=>option(r.id,'Run · '+r.title,r.id===focusRun)).join('')}
      </select></label>
    </div>
    <label data-wf-source>Design input<select data-wf-design>${option('','No design required',!pickDesign)}${versions.map(v=>option(v.id,'v'+v.version+' · '+v.title,v.id===focusDesign)).join('')}</select></label>
    <p data-wf-origin></p>
    <div data-wf-steps></div>
    <div class="wf-ed-add"><button type="button" data-add>＋ Add agent</button><button type="button" data-approval>＋ Human approval</button></div>
    <p>Saving the workflow does not launch sessions. Each agent waits for all selected inputs.</p>`,'Create workflow');
  dialog.classList.add('wf-builder');
  const title=q('[data-wf-name]'), source=q('[data-wf-design]'), list=q('[data-wf-steps]'), template=q('[data-wf-template]');
  let steps=[];
  title.value=selectedRun?.title || pickDesign?.title.split(/[。.!?]/)[0] || '';
  function preset() {
    const run=runs.find(r=>r.id===template.value);
    q('[data-wf-source]').hidden=!!run;
    if(run) {
      source.value='';
      title.value=run.title;
      steps=run.lanes.map((l,i)=>({...agent(l.tool,(tools[l.tool]||l.tool)+' · '+(i+1),run.title),sid:l.sessionId || ''}));
      steps.push(human('Select result','Compare the handoffs and record the chosen result.',steps.map((_,i)=>'n'+i)));
    } else {
      const task=source.value?'Implement the approved design and verify it at desktop and phone widths.':'';
      steps=[agent('codex','Approach A',task)];
      if(template.value==='pair') steps.push(agent('claude','Approach B',task));
      if(template.value!=='blank'){
        if(steps.length===1)steps[0].name='Implementation';
        steps.push(human('Review result','Check the evidence against the acceptance criteria.',steps.map((_,i)=>'n'+i)));
      }
    }
    render();
  }
  function render(open=0) {
    q('[data-wf-origin]').textContent=source.value?'Design → Your approval → Agent steps':'';
    list.innerHTML=steps.map((s,i)=>{
      const human=s.kind==='human';
      const config=catalog.find(t=>t.id===s.tool);
      const models=config?.models || [];
      const efforts=models.find(m=>m.id===s.model)?.efforts || config?.efforts || [];
      return `<details data-row="${i}" ${open===i?'open':''}><summary><span>${i+1}</span><b>${esc(s.name || 'Untitled step')}</b><small>${human?'Human approval':esc(tools[s.tool])}</small></summary>
        <div class="wf-row-fields"><div class="wf-pair"><label>Step<input required data-prop="name" maxlength="50" value="${esc(s.name)}"></label>
        ${human?'':`<label>Agent<select data-prop="tool">${Object.entries(tools).filter(([k])=>k===s.tool || catalog.some(t=>t.id===k)).map(([k,label])=>option(k,label,s.tool===k)).join('')}</select></label>`}</div>
        <label>${human?'What must be confirmed?':'Task'}<textarea required rows="2" maxlength="3000" data-prop="task">${esc(s.task)}</textarea></label>
        <label>Acceptance criteria<input data-prop="checks" maxlength="1200" value="${esc(s.checks)}" placeholder="What counts as a pass?"></label>
        ${i?`<div class="wf-needs"><small>Start after</small>${steps.slice(0,i).map((p,k)=>`<label><input type="checkbox" data-need="n${k}" ${s.needs.includes('n'+k)?'checked':''}><span>${esc(p.name || 'Step '+(k+1))}</span></label>`).join('')}<small>${s.needs.length?'All checked inputs required':source.value?'After design approval':'No dependencies · parallel'}</small></div>`:''}
        ${human?'':`<div class="wf-pair">
          <label>Model<select data-prop="model">${option('','Choose at launch')}${models.map(m=>option(m.id,m.label||m.id,m.id===s.model)).join('')}</select></label>
          <label>Effort<select data-prop="effort">${option('','Choose at launch')}${efforts.map(e=>option(e,e,e===s.effort)).join('')}</select></label>
        </div>
        ${!source.value&&!s.needs.length?`<label>Existing session (optional)<select data-prop="sid">${sessionOptions(sessions,s.tool,s.sid)}</select></label>`:''}`}
        <div class="wf-ed-add">${human?'':'<button type="button" data-copy>Duplicate in parallel</button>'}
        <button type="button" data-remove ${steps.length<2?'disabled':''}>Remove</button></div>
      </div></details>`;
    }).join('');
    for (const el of list.querySelectorAll('[required]')) el.oninvalid=()=>{el.closest('details').open=true;};
    for (const add of dialog.querySelectorAll('[data-add],[data-approval],[data-copy]'))add.disabled=steps.length>=20;
  }
  list.oninput=e=>{
    const row=e.target.closest('[data-row]'), prop=e.target.dataset.prop;
    if (!row || !prop) return;
    const i=Number(row.dataset.row);
    steps[i][prop]=e.target.value;
    if(prop==='name')row.querySelector('b').textContent=e.target.value;
  };
  list.onchange=e=>{
    const row=e.target.closest('[data-row]');
    if(!row)return;
    const i=Number(row.dataset.row), s=steps[i], key=e.target.dataset.prop;
    if(key)s[key]=e.target.value;
    if(key==='tool'){s.model='';s.sid='';s.effort='';}
    if(key==='model')s.effort='';
    if(e.target.dataset.need){
      s.needs=[...row.querySelectorAll('[data-need]:checked')].map(x=>x.dataset.need);
      if(s.needs.length)s.sid='';
    }
    if(e.target.dataset.need || ['tool','model','name'].includes(key)) {
      if(key==='name'){
        for(const el of list.querySelectorAll('[data-need="n'+i+'"]'))el.nextElementSibling.textContent=s.name;
      }else render(i);
    }
  };
  // Dependencies follow the original step objects across insertions/removals.
  function edit(index,remove,step) {
    const refs=new Map(steps.map(s=>[s,s.needs.map(k=>steps[Number(k.slice(1))])]));
    if(step) refs.set(step,step.needs.map(k=>steps[Number(k.slice(1))]));
    steps.splice(index,remove,...(step?[step]:[]));
    for (const s of steps) s.needs=refs.get(s).filter(p=>steps.includes(p)).map(p=>'n'+steps.indexOf(p));
    render(Math.min(index,steps.length-1));
    list.querySelector('[open]')?.scrollIntoView({block:'nearest'});
  }
  list.onclick=e=>{
    const row=e.target.closest('[data-row]');
    if(!row)return;
    const i=Number(row.dataset.row),s=steps[i];
    if(e.target.closest('[data-remove]'))edit(i,1);
    if(e.target.closest('[data-copy]')){
      const copy={...s,sid:'',name:(s.name.slice(0,44)+' copy')};
      edit(i+1,0,copy);
      for(const next of steps.slice(i+2))if(next.needs.includes('n'+i))next.needs.push('n'+(i+1));
      render(i+1);
    }
  };
  const prev=()=>['n'+(steps.length-1)];
  q('[data-add]').onclick=()=>edit(steps.length,0,agent('codex','', '',prev()));
  q('[data-approval]').onclick=()=>edit(steps.length,0,human('Approval','',prev()));
  source.onchange=()=>{
    if(source.value)for(const s of steps){
      s.sid='';
      if(!s.task && s.kind==='agent' && template.value!=='blank')s.task='Implement the approved design and verify it at desktop and phone widths.';
    }
    render();
  };
  template.onchange=preset;
  preset();
  submit(()=>save({action:'create',id,title:title.value,device:q('[data-wf-device]').value,designId:source.value || null,
    steps:steps.map(s=>({...s,needs:source.value&&!s.needs.length?['approval']:s.needs}))}));
}
