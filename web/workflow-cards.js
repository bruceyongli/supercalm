import { escapeHtml as esc } from './common.js';
import { workflowMap, icon, owner, attention, status, stamp } from './workflow-graph.js';

const pending = f => f.steps.filter(s=>attention.includes(s.state));
const needsInput = s => s.state!=='ready';
export const matchesFilters = (f,project,device) =>
  (!project || project===f.projectId) && (!device || (device==='@none' ? !f.devices.length : f.devices.includes(device)));

export function workflowCards(root,{signal,select,open,deviceName}) {
  const list=root.querySelector('.wf-cards'), cards=new Map();
  let rows=[], current, step;
  const context=f=>[f.projectName,f.devices.map(deviceName).join(', ') || 'Unassigned'].join(' · ');
  const buttons=['minus','fit','plus'].map((key,i)=>{
    const label=['Zoom out','Fit or reset','Zoom in'][i];
    return `<button data-scale="${key}" title="${label}" aria-label="${label}">${icon(key)}</button>`;
  }).join('');
  function mount(id) {
    const el=document.createElement('article'), ctrl=new AbortController();
    el.className='wf-card';
    el.dataset.card=id;
    el.innerHTML=`<div class="wf-card-head">
      <button data-select><b></b><span></span></button>
      <div class="wf-count"><span></span><progress aria-label="Steps complete"></progress></div>
      <button data-pending></button>
    </div>
    <div class="wf-stage"><div class="wf-scroll"><div class="wf-plane"><div class="wf-drawing"></div></div></div></div>
    <div class="wf-foot"><div class="wf-zoom">${buttons}</div><small></small>
      <button data-edit-flow title="Edit workflow">Edit</button><button data-activity>Activity ${icon('arrow')}</button>
    </div>`;
    const q=s=>el.querySelector(s);
    const map=workflowMap(q('.wf-scroll'),key=>select(id,key,'step',false),key=>open(id,key),ctrl.signal);
    q('[data-select]').onclick=()=>select(id);
    q('[data-pending]').onclick=()=>select(id);
    q('[data-activity]').onclick=()=>select(id,null,'history');
    for(const b of el.querySelectorAll('[data-scale]'))b.onclick=()=>{
      const percent=map.scale(b.dataset.scale);
      q('[data-scale=fit]').title='Fit or reset · '+percent+'%';
    };
    const entry={el,map,dispose:()=>{ctrl.abort();el.remove();},update(f){
      const complete=f.steps.filter(s=>s.state==='done').length;
      const tasks=pending(f), count=tasks.filter(needsInput).length;
      q('[data-select] b').textContent=f.title;
      q('[data-select] span').textContent=context(f);
      q('[data-select]').title=f.title+' · '+context(f);
      q('.wf-count span').textContent=complete+' / '+f.steps.length+' complete';
      q('progress').max=f.steps.length;
      q('progress').value=complete;
      const button=q('[data-pending]');
      button.hidden=!tasks.length;
      button.classList.toggle('wf-attention',!!count);
      button.textContent=count?'Needs you · '+count:tasks.length+' ready';
      const last=Math.max(f.updatedAt,...f.steps.map(s=>s.lastActivity || 0));
      q('.wf-foot small').textContent='Updated '+stamp(last);
      entry.flow=f;
    }};
    cards.set(id,entry);
    return entry;
  }
  function highlight(id,key,follow=false){
    const previous=current;
    current=id;step=key;
    for(const name of new Set([previous,id])){
      const c=cards.get(name);
      if(!c)continue;
      c.el.classList.toggle('wf-selected',name===id);
      c.map.paint(c.flow,name===id?key:null,follow && name===id);
    }
    if(!follow || !id)return;
    const card=cards.get(id);
    if(!card)return;
    const area=list.getBoundingClientRect(), box=card.el.getBoundingClientRect();
    if(box.top<area.top || box.bottom>area.bottom){
      list.scrollTop+=box.top-area.top-Math.max(0,(area.height-box.height)/2);
    }
    // Even tall graphs on a phone must bring the actual step into view.
    const node=card.el.querySelector('[aria-pressed=true]')?.getBoundingClientRect();
    if(node && (node.top<area.top || node.bottom>area.bottom))list.scrollTop+=node.top-area.top-(area.height-node.height)/2;
  }
  function show(items,filtered=false) {
    rows=items;
    const keep=new Set(rows.map(f=>f.id));
    for(const [id,c] of cards)if(!keep.has(id)){c.dispose();cards.delete(id);}
    list.querySelector('.wf-empty')?.remove();
    if(!rows.length){
      list.innerHTML=filtered?'<div class="wf-empty"><h2>No matching workflows</h2><button data-clear>Clear filters</button></div>':
        '<div class="wf-empty"><h2>No workflows yet</h2><p>Connect agent work and review steps in a workflow.</p><button data-create>New workflow</button></div>';
      return;
    }
    for(const [i,f] of rows.entries()){
      const c=cards.get(f.id) || mount(f.id);
      if(list.children[i]!==c.el)list.insertBefore(c.el,list.children[i] || null);
      if(c.flow===f)continue;
      c.update(f);
      c.map.paint(f,f.id===current?step:null);
    }
  }
  function inbox() {
    const next=[],urgent=[];
    for(const f of rows)for(const s of pending(f)){
      const item=`<button data-flow="${esc(f.id)}" data-jump="${esc(s.id)}" data-state="${esc(s.state)}">
        <small class="wf-state">${esc(status(s))}</small><b>${esc(s.name)} ${icon('arrow')}</b>
        <span>${esc(f.title)}</span><small>${esc([f.projectName,s.device?deviceName(s.device):f.devices.map(deviceName).join(', '),owner(s,f.design)].filter(Boolean).join(' · '))}</small>
      </button>`;
      (needsInput(s)?urgent:next).push(item);
    }
    return {count:urgent.length,html:`<div class="wf-events wf-inbox">${urgent.join('') || '<p>No pending reviews or replies.</p>'}
      ${next.length?`<h3>Ready to start · ${next.length}</h3>${next.join('')}`:''}</div>`};
  }
  signal.addEventListener('abort',()=>{for(const c of cards.values())c.dispose();cards.clear();},{once:true});
  return {show,highlight,inbox,context};
}
