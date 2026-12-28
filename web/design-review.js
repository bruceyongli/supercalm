import { api, escapeHtml as esc } from './common.js';
import { getLaunchOptions, openLaunch } from './shell.js';
import { navigate } from './navigation.js';
import { cleanPrototype } from './design-canvas.js';
import { designBrief, comparisonImage } from './design-transfer.js';
import { studioDialog, option } from './workflow-editor.js';
import { designAuthor } from './design-identity.js';

export function workflowURL(f){
  return 'studio?'+new URLSearchParams({project:f.projectId,flow:f.id,step:f.step});
}

// Handoffs always carry the reviewed immutable version and require a separate
// launch in the normal session dialog. Opening a workflow never signs it off.
export function designReview(root, {data,signal,mode,submit,engine,dirty}) {
  const {design:d,projectId,flows=[]}=data;
  const audit=d.audit;
  const evidence=audit?`<details class="dd-audit" ${audit.issues?'open':''}>
    <summary>Browser checks · ${audit.issues?audit.issues+' to review':audit.final.map(r=>r.width).join(' / ')+' px'}</summary>
    <p>${esc(designAuthor(d.engine,d.skill))} ${esc(d.skillVersion)} · ${esc([d.model,d.effort].filter(Boolean).join(' · '))}</p>
    ${audit.final.map(row=>`<p>${row.width}px · ${row.screens} screens · ${row.buttons} working controls
      ${row.issues.length?' · '+esc(row.issues.join('\n')):''}</p>`).join('')}
    <small>${audit.verified?audit.selected===2?'Revised after visual review.':'Kept the first draft after comparing checks.':'Only the first draft was verified.'} Visual approval is yours.</small>
  </details>`:'';
  const fromDesign='studio?'+new URLSearchParams({project:projectId,fromDesign:d.id});
  const links=`<div class="dd-links">
    ${flows.map(f=>`<div class="dd-flow">
      <a href="${esc(workflowURL(f))}"><b>${esc(f.title)}</b>
        <small>v${f.version} · ${f.feedback?'Changes requested':f.acceptedAt?'Accepted':'Awaiting review'} ↗</small>
        ${f.feedback?`<span>${esc(f.feedback)}</span>`:''}</a>
      ${f.feedback && f.revisionIds?.includes(d.id) && !dirty ? `<button type="button" data-submit-flow="${esc(f.id)}" aria-label="Submit v${d.version} for review · ${esc(f.title)}">Submit v${d.version} for review →</button>` : ''}
    </div>`).join('')}
    <a href="${esc(fromDesign)}" data-map-design>＋ Create workflow from v${d.version}</a>
    <a href="studio?project=${encodeURIComponent(projectId)}&amp;tab=runs">Parallel runs ↗</a>
    ${d.sessions.map(s=>`<a href="session?id=${encodeURIComponent(s.id)}">${esc(s.tool)} · ${esc(s.id)}<small>${esc(s.status)} ↗</small></a>`).join('')}
  </div>`;
  function revisions(dialog) {
    for(const b of dialog.querySelectorAll('[data-submit-flow]'))b.onclick=async()=>{
      const f=flows.find(item=>item.id===b.dataset.submitFlow);
      if(!f || b.disabled || signal.aborted)return;
      b.disabled=true;
      try{
        const result=await api('api/studio/workflows',{method:'POST',headers:{'content-type':'application/json','x-aios-studio':'1'},
          body:JSON.stringify({projectId,id:f.id,step:'design',rev:f.rev,action:'replace',designId:d.id}),signal});
        if(signal.aborted || !dialog.open)return;
        if(result.flow?.id!==f.id || result.flow.designId!==d.id)throw Error('Check the workflow before retrying.');
        navigate(workflowURL({...f,step:'approval'}));
      }catch(e){dialog.querySelector('[role=alert]').textContent=e.message;b.disabled=false;}
    };
  }
  if(mode==='links') {
    const {dialog}=studioDialog(root,'Workflows and handoffs',`${dirty?'<p>These links use the saved version. Save your changes to share them.</p>':''}${links}`);
    revisions(dialog);
    return;
  }
  const {dialog,q,close}=studioDialog(root,'Review v'+d.version,`
    <div class="dd-checks">${esc(d.checks)}</div>${evidence}
    <div class="dd-decision">${d.approvedAt ? `<p>Approved v${d.version}</p>
      <div class="wf-pair"><label>Run on<select data-destination></select></label>
      <label>Coding agent<select data-developer disabled></select></label></div>
      <button type="button" class="st-primary" data-develop disabled>Hand off…</button>` :
      `<p>Approval applies to this version only. Each workflow keeps its own review step.</p>
      <button type="button" class="st-primary" data-approve>Approve v${d.version}</button>`}</div>
    <details data-visual ${d.reviews.length?'open':''}><summary>Compare screenshots ${d.reviews.length?'· '+d.reviews.length:''}</summary>
      <p>Choose matching widths. Only the review text is saved.</p>
      <label>Reference · v${d.version}<input type="file" data-reference accept="image/png,image/jpeg,image/webp"></label>
      <label>Implementation<input type="file" data-build accept="image/png,image/jpeg,image/webp"></label>
      <button type="button" data-review>Compare screenshots</button>
      ${d.reviews.map(r=>`<p>${esc(r.review)}</p>`).join('')}
    </details>${links}`);
  const error=e=>{q('[role=alert]').textContent=e.message;};
  revisions(dialog);
  const act=async(button,fn)=>{
    if (button.disabled || signal.aborted)return;
    button.disabled=true;
    try {await fn();close();}
    catch(e){if(!signal.aborted)error(e);}
    finally{button.disabled=false;}
  };
  q('[data-review]').onclick=e=>act(e.currentTarget,async()=>{
    const image=await comparisonImage(q('[data-reference]').files[0],q('[data-build]').files[0]);
    if(dialog.open && !signal.aborted) await submit({action:'review',image,engine});
  });
  if(!d.approvedAt){
    q('[data-approve]').onclick=e=>act(e.currentTarget,()=>submit({action:'approve',id:d.id}));
    return;
  }
  const device=q('[data-destination]'), agent=q('[data-developer]'), go=q('[data-develop]');
  let token=0;
  getLaunchOptions().then(options=>{
    if(signal.aborted || !dialog.open)return;
    const p=options.projects.flatMap(p=>[p,...(p.merged_projects||[])]).find(p=>p.id===projectId);
    if(!p)throw Error('Project unavailable.');
    const devices=options.executionDevices.filter(d=>d.launchable!==false && d.online);
    if(!devices.length)throw Error('No connected device.');
    const preferred=p.launch_node || p.execution_node || devices.find(d=>d.default)?.id;
    device.innerHTML=devices.map(d=>option(d.id,d.label,preferred===d.id)).join('');
    device.onchange=async()=>{
      const id=device.value, current=++token;
      go.disabled=agent.disabled=true;
      agent.innerHTML=option('','Checking…');
      q('[role=alert]').textContent='';
      try{
        const inventory=await api('api/studio/capabilities?'+new URLSearchParams({project:projectId,device:id}),{signal});
        if(!dialog.open || current!==token)return;
        if(inventory.projectId!==projectId || inventory.device!==id)throw Error('Check the selected project and device.');
        const targets=options.tools.filter(t=>['codex','claude','pi'].includes(t.id) &&
          inventory.agents.some(a=>a.id===t.id && a.supported && a.state==='installed'));
        agent.innerHTML=targets.map(a=>option(a.id,a.label)).join('') || option('','Unavailable');
        go.disabled=agent.disabled=!targets.length;
        if(!targets.length)throw Error('No verified coding tools on this device.');
      }catch(e){if(!signal.aborted && current===token)error(e);}
    };
    void device.onchange();
  }).catch(error);
  go.onclick=()=>{
    if(go.disabled || !agent.value || signal.aborted)return;
    const handoff=designBrief(d,cleanPrototype(d));
    close();
    void openLaunch({projectId,device:device.value,tool:agent.value,designId:d.id,handoff,signal});
  };
}
