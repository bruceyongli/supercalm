import { api } from './common.js';

export function designModelLabel(models,key,effort){
  const model=models.find(m=>m.id===key);
  const label=model?.modelLabel || (key==='astra'?'GPT-6.3 Astra':key==='spark'?'Spark':key);
  return [label,effort ?? (key==='astra'?'medium':'')].filter(Boolean).join(' · ');
}

export function providerNotice(entry) {
  return entry ? 'Brief, context and images go to '+entry.providerLabel+'.' : 'The saved model is unavailable. Choose another model.';
}

// The preview is read-only. Only the inclusion switch and
// session-specific notes are submitted. Never copy notes between projects.
export function contextPanel(root){
  root.innerHTML=`<details class="design-context">
    <summary>Project context <span data-context-summary></span></summary>
    <label class="context-choice"><input type="checkbox" data-include-project checked>Include project background</label>
    <div data-project-preview tabindex="0"></div>
    <label class="context-notes">Additional context
      <textarea data-context rows="3" maxlength="4000" placeholder="Current workflow, audience, constraints…"></textarea>
    </label>
  </details>`;
  const q=s=>root.querySelector(s),include=q('[data-include-project]'),notes=q('[data-context]');
  const preview=q('[data-project-preview]'),summary=q('[data-context-summary]');
  let projectId,source='';
  function status(){
    summary.textContent=[include.checked?source:'Off',notes.value.trim()?'Session notes':''].filter(Boolean).join(' + ');
    preview.hidden=!include.checked;
  }
  function show(info){
    source=info.product?(info.guidance?'Product and project':'Product overview'):info.guidance?'Project notes':'Project name only';
    preview.textContent=[info.name,info.product,info.guidance].filter(Boolean).join('\n\n');
    status();
  }
  function reset(settings){
    include.checked=settings?.includeProject!==false;
    notes.value=settings?.context || '';
    status();
  }
  function setProject(id,info,settings){
    if(id===projectId){
      if(info)show(info);
      return;
    }
    projectId=id;
    q('details').open=false;
    reset(settings);
    if(info)return show(info);
    source=id?'Loading…':'Choose a project';
    preview.textContent=source;
    status();
    if(!id)return;
    api('api/studio/design-context?'+new URLSearchParams({project:id})).then(info=>{
      if(root.isConnected && projectId===id)show(info);
    }).catch(()=>{
      if(projectId!==id)return;
      source='Preview unavailable';
      preview.textContent='The server will use the current project background. Uncheck to exclude it.';
      status();
    });
  }
  include.onchange=notes.oninput=status;
  return {setProject,reset,values:()=>({includeProject:include.checked,context:notes.value.trim()}),
    lock:value=>{include.disabled=notes.disabled=value;},
    open:()=>{q('details').open=true;notes.focus();}};
}
