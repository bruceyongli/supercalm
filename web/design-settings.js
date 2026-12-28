import { api } from './common.js';
import { groupedModelOptions } from './model-select.js';

export function designModelLabel(models,key,effort){
  const model=models.find(m=>m.id===key);
  const label=model?.modelLabel || (key==='astra'?'GPT-6.3 Astra':key==='spark'?'Spark':key);
  return [label,effort ?? (key==='astra'?'medium':'')].filter(Boolean).join(' · ');
}

export function modelPicker(model,effort){
  let models=[];
  const current=()=>models.find(m=>m.id===model.value);
  function levels(preferred){
    const entry=current();
    const choices=entry?.efforts || [];
    const selected=choices.includes(preferred)?preferred:entry?.defaultEffort;
    effort.replaceChildren(...choices.map(value=>new Option(value,value,false,value===selected)));
    effort.closest('label').hidden=!choices.length;
    if(!choices.length)effort.removeAttribute('data-set');
    else if(effort.closest('#s-settings'))effort.dataset.set='effort';
    model.title=entry?.modelLabel || '';
  }
  function set(catalog,selection){
    models=catalog || [];
    const selected=selection?.model || 'spark';
    model.innerHTML=groupedModelOptions(models,{selected,custom:false});
    if(!models.some(m=>m.id===selected)){
      model.prepend(new Option('Choose an available model…','',true,true));
      model.options[0].disabled=true;
    }
    levels(selection?.effort);
  }
  function notice(){
    const entry=current();
    return entry ? 'Brief, context and images go to '+entry.providerLabel+'.' : 'The saved model is unavailable. Choose another model.';
  }
  return {set,levels,current,notice,values:()=>({model:model.value,effort:effort.value || null})};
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
  q('details').ontoggle=()=>{
    if(!q('details').open || !root.closest('#s-settings'))return;
    root.scrollIntoView({block:'nearest'});
  };
  return {setProject,reset,values:()=>({includeProject:include.checked,context:notes.value.trim()}),
    lock:value=>{include.disabled=notes.disabled=value;},
    open:()=>{q('details').open=true;notes.focus();}};
}
