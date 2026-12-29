// Keep the complete roster visible even when the device is offline or a CLI
// is missing. Selection is explicit so choosing Design never starts a CLI.
import { escapeHtml as esc } from './common.js';
import { contextPanel, providerNotice } from './design-settings.js';
import { modelPicker } from './model-select.js';
import { designerById, designers } from './design-identity.js';

const marks = {
  codex:['Cx','#88cbed'], claude:['Cl','#f6b37b'], pi:['π','#69dfb8'], agy:['Ag','#c4a8e6'],
  'hermes-claude-design':['H','#79deca'], opendesign:['O','#94baf8'], impeccable:['I','#d0abff'],
};
export function stamp(id) {
  const [text,color] = marks[id] || ['·','#b8c7db'];
  return `<span class="st-mark" style="--mark:${color}" aria-hidden="true">${text}</span>`;
}
export const labels = { installed:'Installed', connected:'Connected', missing:'Not installed', unknown:'Not verified', incompatible:'Update required' };

function reason(tool, inventory) {
  if (!inventory) return 'Not verified';
  const entry = inventory.agents.find(a=>a.id===tool.id);
  if (!entry) return 'Not verified';
  if (!entry.parallel) return 'No parallel support';
  if (!inventory.parallel || !entry.supported) return 'Unavailable here';
  return entry.state === 'installed' ? '' : labels[entry.state] || labels.unknown;
}

export function runPicker(root, update) {
  const q = s=>root.querySelector(s);
  const all = s=>[...root.querySelectorAll(s)];
  root.innerHTML = ['coding','design'].map(group=>`<section data-group="${group}" aria-labelledby="st-${group}">
    <div class="st-group-head"><h3 id="st-${group}">${group==='coding'?'Coding':'Design'}</h3><button type="button" data-select-group>Select all</button></div>
    <div class="st-choices"></div>
    ${group==='design'?'<label class="st-match" hidden><input type="checkbox" data-match checked> Use the same model and effort</label><div data-run-context hidden></div>':''}
    <p class="st-muted" data-note></p>
  </section>`).join('');
  const match=q('[data-match]'), background=contextPanel(q('[data-run-context]'));
  const pickers=new Map(), changed=new Set();
  const chosen = () => all('[data-choice]:checked').map(el=>el.value);
  const selectedCanvases=()=>chosen().filter(designerById);
  function render(group, entries) {
    const selected=chosen();
    const panel=q('[data-group="'+group+'"]');
    panel.querySelector('.st-choices').innerHTML=entries.map(({id,label,note})=>
      `<div data-participant="${esc(id)}">
        <label class="st-choice">${stamp(id)}<span>${esc(label)}</span>${note?'<small>'+esc(note)+'</small>':''}
          <input type="checkbox" data-choice value="${esc(id)}" ${note?'disabled data-unavailable':selected.includes(id)?'checked':''}></label>
        <div class="st-options" hidden>
          <label>Model<select data-run-model aria-label="Model for ${esc(label)}"></select></label>
          <label>Effort<select data-run-effort aria-label="Effort for ${esc(label)}"></select></label>
        </div>
      </div>`
    ).join('');
    for(const tool of entries){
      const id=tool.id;
      if(tool.note)continue;
      const row=q('[data-participant="'+CSS.escape(id)+'"]');
      const model=row.querySelector('[data-run-model]'), effort=row.querySelector('[data-run-effort]');
      const picker=modelPicker(model,effort);
      const saved=changed.has(id) && pickers.get(id)?.values();
      picker.set(saved?{...tool,model:saved.model,defaultEffort:saved.effort}:tool);
      pickers.set(id,picker);
      model.onchange=()=>picker.levels(effort.value);
    }
  }
  function showCoding(tools, inventory, deviceName) {
    render('coding',tools.map(t=>({...t,note:reason(t,inventory)})));
    q('[data-group=coding] [data-note]').textContent = 'Separate branches'+(deviceName?' on '+deviceName:'')+'. No automatic merge.';
  }
  function showDesign(added,inventory) {
    const entries=designers.map(d=>{
      const agent=added.find(a=>a.id===d.id);
      const status=inventory?.agents.find(a=>a.id===d.id);
      return agent?{...agent,note:status && status.state!=='installed'?labels[status.state] || labels.unknown:''}:{...d,note:'Not added'};
    });
    render('design',entries);
    if(![...changed].some(designerById) && !selectedCanvases().length)match.checked=added.every(a=>a.model===added[0].model && a.defaultEffort===added[0].defaultEffort);
    if(match.checked)align();
  }
  function align(source=selectedCanvases()[0]){
    if(!source)return;
    const {model,effort}=pickers.get(source).values();
    for(const id of selectedCanvases()){
      if(id===source)continue;
      const row=q('[data-participant="'+CSS.escape(id)+'"]');
      row.querySelector('[data-run-model]').value=model;
      pickers.get(id).levels(effort);
      changed.add(id);
    }
  }
  function sync(locked,projectId) {
    for (const el of all('[data-choice]')) {
      el.disabled=locked || el.hasAttribute('data-unavailable');
      const options=el.closest('[data-participant]').querySelector('.st-options');
      options.hidden=!el.checked;
      for(const field of options.querySelectorAll('select'))field.disabled=locked || !el.checked;
    }
    for (const panel of all('[data-group]')) {
      const eligible=[...panel.querySelectorAll('[data-choice]:not([data-unavailable])')];
      const button=panel.querySelector('[data-select-group]');
      button.disabled=locked || !eligible.length;
      button.textContent=eligible.length && eligible.every(el=>el.checked)?'Clear':'Select all';
    }
    const ids=selectedCanvases();
    match.parentElement.hidden=ids.length<2;
    match.disabled=locked;
    q('[data-run-context]').hidden=!ids.length;
    if(ids.length && projectId)background.setProject(projectId);
    background.lock(locked);
    const notices=new Set(ids.map(id=>providerNotice(pickers.get(id).current())));
    q('[data-group=design] [data-note]').textContent=!q('[data-group=design] [data-choice]:not([data-unavailable])')?
      'Use Add agent to connect a designer.':['Separate canvases run in sequence.',...notices].join(' ');
  }
  for (const button of all('[data-select-group]')) button.onclick=()=>{
    const group=[...button.closest('[data-group]').querySelectorAll('[data-choice]:enabled')];
    const select=group.some(el=>!el.checked);
    const previous=selectedCanvases()[0];
    for(const el of group) el.checked=select;
    if(select && match.checked)align(previous);
    update();
  };
  root.onchange=e=>{
    const id=e.target.closest('[data-participant]')?.dataset.participant;
    if(e.target.matches('select'))changed.add(id);
    if(match.checked && (e.target===match || designerById(id))){
      if(e.target.matches('[data-choice]'))align(selectedCanvases().find(other=>other!==id));
      else align(id);
    }
    update();
  };
  function request() {
    const tools=chosen();
    const agentSettings=Object.fromEntries(tools.map(id=>[id,pickers.get(id).values()]));
    return {tools,agentSettings,...(tools.some(designerById) && background.values())};
  }
  return {showCoding,showDesign,sync,request,reset:()=>background.reset()};
}
