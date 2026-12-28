// Keep the complete roster visible even when the device is offline or a CLI
// is missing. Selection is explicit so choosing Design never starts a CLI.
import { escapeHtml as esc } from './common.js';
import { contextPanel, modelPicker } from './design-settings.js';
import { designerById, designers } from './design-identity.js';

const marks = {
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
  root.innerHTML = `<section data-group="coding" aria-labelledby="st-code">
      <div class="st-group-head"><h3 id="st-code">Coding</h3><button type="button" data-select-group>Select all</button></div>
      <div class="st-choices"></div><p class="st-muted" data-code-note></p>
    </section>
    <section data-group="design" aria-labelledby="st-design">
      <div class="st-group-head"><h3 id="st-design">Design</h3><button type="button" data-select-group>Select all</button></div>
      <div class="st-choices"></div>
      <label class="st-shared-model">Design model<select data-run-model></select></label>
      <label class="st-shared-model">Effort<select data-run-effort></select></label>
      <div data-run-context></div>
      <p class="st-muted" data-design-note></p>
    </section>`;
  const model=q('[data-run-model]'), effort=q('[data-run-effort]');
  const picker=modelPicker(model,effort),background=contextPanel(q('[data-run-context]'));
  let customized=false;
  const chosen = () => all('[data-choice]:checked').map(el=>el.value);
  function render(group, entries, selected) {
    const panel=q('[data-group="'+group+'"]');
    panel.querySelector('.st-choices').innerHTML=entries.map(({id,label,note})=>
      `<label>${stamp(id)}<span>${esc(label)}</span>${note?'<small>'+esc(note)+'</small>':''}
        <input type="checkbox" data-choice value="${esc(id)}" ${note?'disabled data-unavailable':selected.includes(id)?'checked':''}></label>`
    ).join('');
  }
  function showCoding(tools, inventory, deviceName) {
    render('coding',tools.map(t=>({...t,note:reason(t,inventory)})),chosen());
    q('[data-code-note]').textContent = 'Separate branches'+(deviceName?' on '+deviceName:'')+'. No automatic merge.';
  }
  function showDesign(added,models) {
    const entries=designers.map(d=>({...d,note:added.some(a=>a.id===d.id)?'':'Not added'}));
    render('design',entries,chosen());
    const defaults=added.every(a=>a.model===added[0].model && a.effort===added[0].effort)?added[0]:null;
    picker.set(models,customized?picker.values():defaults);
  }
  function sync(locked,projectId) {
    for (const el of all('[data-choice]')) el.disabled=locked || el.hasAttribute('data-unavailable');
    for (const panel of all('[data-group]')) {
      const eligible=[...panel.querySelectorAll('[data-choice]:not([data-unavailable])')];
      const button=panel.querySelector('[data-select-group]');
      button.disabled=locked || !eligible.length;
      button.textContent=eligible.length && eligible.every(el=>el.checked)?'Clear':'Select all';
    }
    const available=q('[data-group="design"] [data-choice]:not([data-unavailable])');
    model.disabled=effort.disabled=locked || !available;
    q('[data-run-context]').hidden=!available;
    if(available && projectId)background.setProject(projectId);
    background.lock(locked);
    q('[data-design-note]').textContent=!available?'Use Add agent to connect a designer.':
      'Separate canvases run in sequence. '+picker.notice();
  }
  for (const button of all('[data-select-group]')) button.onclick=()=>{
    const group=[...button.closest('[data-group]').querySelectorAll('[data-choice]:enabled')];
    const select=group.some(el=>!el.checked);
    for(const el of group) el.checked=select;
    update();
  };
  root.onchange=e=>{
    if(e.target===model || e.target===effort)customized=true;
    if(e.target===model)picker.levels(effort.value);
    update();
  };
  function request() {
    const tools=chosen();
    return {tools,...(tools.some(designerById) && {designModel:model.value,designEffort:effort.value || null,...background.values()})};
  }
  return {showCoding,showDesign,sync,request,reset:()=>background.reset()};
}
