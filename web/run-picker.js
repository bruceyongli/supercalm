import { escapeHtml as esc } from './common.js';
import { modelPicker } from './model-select.js';
import { agentLabels, designerById } from './agent-identity.js';

const marks = {
  'chatgpt-desktop':['GPT','#8de2cc'],
  codex:['Cx','#88cbed'], claude:['Cl','#f6b37b'], pi:['π','#69dfb8'], agy:['Ag','#c4a8e6'],
  'hermes-claude-design':['H','#79deca'], opendesign:['O','#94baf8'], impeccable:['I','#d0abff'],
};
export function stamp(id) {
  const [text,color] = marks[id] || ['·','#b8c7db'];
  return `<span class="st-mark" style="--mark:${color}" aria-hidden="true">${text}</span>`;
}
export const labels = { installed:'Installed', missing:'Not installed', unknown:'Not verified', incompatible:'Update required' };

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
    <p class="st-muted" data-note></p>
  </section>`).join('');
  const pickers=new Map(), changed=new Set();
  const chosen = () => all('[data-choice]:checked').map(el=>el.value);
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
  function show(tools, inventory, deviceName) {
    const entries=tools.map(t=>({...t,note:reason(t,inventory)}));
    for(const [id,label] of Object.entries(agentLabels)){
      if(!entries.some(t=>t.id===id))entries.push({id,label,role:designerById(id)?.role,note:'Not added'});
    }
    render('coding',entries.filter(t=>t.role!=='designer'));
    render('design',entries.filter(t=>t.role==='designer'));
    for(const note of all('[data-note]'))note.textContent='Separate branches'+(deviceName?' on '+deviceName:'')+'. No automatic merge.';
  }
  function sync(locked) {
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
  }
  for (const button of all('[data-select-group]')) button.onclick=()=>{
    const group=[...button.closest('[data-group]').querySelectorAll('[data-choice]:enabled')];
    const select=group.some(el=>!el.checked);
    for(const el of group) el.checked=select;
    update();
  };
  root.onchange=e=>{
    const id=e.target.closest('[data-participant]')?.dataset.participant;
    if(e.target.matches('select'))changed.add(id);
    update();
  };
  function request() {
    const tools=chosen();
    const agentSettings=Object.fromEntries(tools.map(id=>[id,pickers.get(id).values()]));
    return {tools,agentSettings};
  }
  return {show,sync,request};
}
