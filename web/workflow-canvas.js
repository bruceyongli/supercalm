import { escapeHtml as esc } from './common.js';
import { icon, tools } from './workflow-graph.js';
import { isSource } from './workflow-plan.js';

const width=164,height=88;
const clamp=n=>Math.min(12000,Math.max(8,Math.round(n)));
const port=(p,output,vertical)=>vertical ?
  {x:p.x+width/2,y:p.y+(output?height:0)} : {x:p.x+(output?width:0),y:p.y+height/2};

function wire(a,b,vertical){
  if(vertical){
    const r=Math.max(24,Math.abs(b.y-a.y)*.5);
    return 'M'+a.x+' '+a.y+' C'+a.x+' '+(a.y+r)+' '+b.x+' '+(b.y-r)+' '+b.x+' '+b.y;
  }
  const r=Math.max(28,Math.abs(b.x-a.x)*.5);
  return 'M'+a.x+' '+a.y+' C'+(a.x+r)+' '+a.y+' '+(b.x-r)+' '+b.y+' '+b.x+' '+b.y;
}

const overlaps=(a,b)=>Math.abs(a.x-b.x)<width+18 && Math.abs(a.y-b.y)<height+18;

// Prefer a short stack of branches to shrinking three parallel agents across a phone.
export function arrangeWorkflow(nodes,compact){
  const ranks=new Map(),columns=[],points=new Map();
  for(const s of nodes){
    const rank=s.needs.length?1+Math.max(...s.needs.map(id=>ranks.get(id))):0;
    ranks.set(s.id,rank);
    (columns[rank] ||= []).push(s);
  }
  const lanes=Math.max(...columns.map(c=>c.length));
  const vertical=compact && (lanes<=2 || columns.length>=lanes);
  const margin=compact?18:32;
  const free=p=>![...points.values()].some(other=>overlaps(p,other));
  // Reserve manual positions before placing new steps. Older saved graphs can
  // contain overlapping coordinates. Give each obscured step a free slot.
  for(const s of nodes)if(s.point && free(s.point))points.set(s.id,s.point);
  for(const [i,col] of columns.entries())for(const [j,s] of col.entries()){
    if(points.has(s.id))continue;
    const v=(lanes-col.length)/2+j;
    const p={x:margin+(vertical?v*184:i*(compact?208:222)),y:28+(vertical?i*135:v*128)};
    while(!free(p))p.y+=128;
    points.set(s.id,p);
  }
  return {points,vertical,margin};
}

export function workflowCanvas(dialog,{select,connect,move,describe,notice}){
  const view=dialog.querySelector('[data-work-view]'), plane=view.firstElementChild, surface=plane.firstElementChild;
  let nodes=[],active,positions,zoom=1,custom=false,compact,vertical,margin,drag,link;
  const target=id=>surface.querySelector('[data-block="'+id+'"]');
  const coords=e=>{
    const box=surface.getBoundingClientRect();
    return {x:(e.clientX-box.left)/zoom,y:(e.clientY-box.top)/zoom};
  };
  function edges(to){
    const stroke=(a,b,cls)=>'<path class="'+cls+'" d="'+wire(a,b,vertical)+'"/>';
    surface.querySelector('svg.wb-lines').innerHTML=nodes.map(s=>s.needs.map(id=>
      stroke(port(positions.get(id),true,vertical),port(positions.get(s.id),false,vertical),
        s.id===active || id===active?'chosen':'')).join('')).join('')+
      (to?stroke(port(positions.get(drag.id),true,vertical),to,'draft'):'');
  }
  function size(){
    const w=Math.max(...[...positions.values()].map(p=>p.x+width+margin));
    const h=Math.max(...[...positions.values()].map(p=>p.y+height+28));
    if(!custom)zoom=Math.max(compact ? .81 : .64,Math.min(1,view.clientWidth/w,view.clientHeight/h));
    const left=Math.max(0,(view.clientWidth-w*zoom)/2),top=Math.max(0,(view.clientHeight-h*zoom)/2);
    plane.style.cssText='width:'+Math.ceil(w*zoom)+'px;height:'+Math.ceil(h*zoom)+'px';
    surface.style.cssText='width:'+w+'px;height:'+h+'px;left:'+left+'px;top:'+top+'px;transform:scale('+zoom+')';
    dialog.querySelector('[data-zoom=fit]').textContent=Math.round(zoom*100)+'%';
  }
  function draw(next,selected,follow=false){
    nodes=next;active=selected;link=drag=null;
    compact=view.clientWidth<540;
    ({points:positions,vertical,margin}=arrangeWorkflow(nodes,compact));
    surface.classList.toggle('wb-vertical',vertical);
    surface.innerHTML='<svg class="wb-lines" aria-hidden="true"></svg>'+nodes.map(s=>{
      const p=positions.get(s.id), label=s.kind==='human'?'You':s.kind==='design'?'Canvas':tools[s.tool] || s.tool;
      const info=describe(s);
      return `<div data-block="${s.id}" class="wb-block wb-${s.kind}${s.reopen?' wb-reopen':''}${s.missing?' wb-missing':''}" style="left:${p.x}px;top:${p.y}px">
        ${isSource(s)?'':'<i data-in></i>'}
        <button type="button" data-pick aria-pressed="${active===s.id}" title="${esc(label+' · '+s.name+' · '+info)}">
          <small${label.length>16?' class="wb-long"':''}>${icon(s.completedAt?'done':s.kind)}${esc(label)}</small><b>${esc(s.name)}</b><span>${esc(info)}</span>
        </button>
        ${s.id==='design'?'':`<button type="button" data-port title="Drag or click to connect" aria-label="Connect from ${esc(s.name)}">+</button>`}
      </div>`;
    }).join('');
    size();edges();
    if(follow)target(active)?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function startLink(id){
    link=link===id?null:id;
    for(const el of surface.querySelectorAll('[data-block]'))el.classList.toggle('wb-linking',el.dataset.block===link);
    notice(link?'Choose a destination. Select an existing connection to remove it.':'');
  }
  function finishLink(from,to){
    startLink(null);
    if(to && to!==from)connect(from,to);
  }
  surface.onpointerdown=e=>{
    const block=e.target.closest('[data-block]');
    if(!block || e.button || !e.isPrimary)return;
    const id=block.dataset.block;
    if(!e.target.closest('[data-port]') && (link || isSource({id})))return;
    drag={id,block,start:coords(e),origin:positions.get(id),port:!!e.target.closest('[data-port]'),pointer:e.pointerId};
  };
  surface.onpointermove=e=>{
    if(!drag || e.pointerId!==drag.pointer)return;
    const pt=coords(e), dx=pt.x-drag.start.x,dy=pt.y-drag.start.y;
    if(!drag.moved && Math.hypot(dx,dy)<4)return;
    if(!drag.moved){
      drag.moved=true;surface.setPointerCapture(e.pointerId);
      drag.block.classList.add('wb-moving');
    }
    if(drag.port){edges(pt);return;}
    const p={x:clamp(drag.origin.x+dx),y:clamp(drag.origin.y+dy)};
    positions.set(drag.id,p);
    drag.block.style.left=p.x+'px';drag.block.style.top=p.y+'px';edges();
  };
  surface.onpointerup=e=>{
    if(!drag || e.pointerId!==drag.pointer)return;
    const d=drag;drag=null;
    if(!d.moved)return;
    d.block.classList.remove('wb-moving');
    if(d.port){
      const other=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-block]');
      edges();finishLink(d.id,other?.dataset.block);
    }else if(nodes.some(s=>s.id!==d.id && overlaps(positions.get(s.id),positions.get(d.id)))){
      draw(nodes,active);
      notice('That space is occupied. Drop the step in an empty space.');
    }else move(d.id,positions);
  };
  surface.onpointercancel=()=>{if(drag)draw(nodes,active);};
  surface.onpointerleave=()=>{if(!drag?.moved)drag=null;};
  surface.onclick=e=>{
    const el=e.target.closest('[data-block]');
    if(!el){if(link)startLink(null);return;}
    const id=el.dataset.block;
    if(link && link!==id)finishLink(link,id);
    else if(e.target.closest('[data-port]'))startLink(id);
    else select(id);
  };
  for(const btn of dialog.querySelectorAll('[data-zoom]'))btn.onclick=()=>{
    const op=btn.dataset.zoom;
    custom=true;
    zoom=op==='fit'?Math.min(1,view.clientWidth/surface.offsetWidth,view.clientHeight/surface.offsetHeight):
      Math.max(.4,Math.min(1.5,zoom*(op==='in'?1.2:1/1.2)));
    size();
    target(active)?.scrollIntoView({block:'nearest',inline:'nearest'});
  };
  const observer=new ResizeObserver(()=>{
    if(!nodes.length || drag)return;
    if(compact!==(view.clientWidth<540))draw(nodes,active);
    else size();
  });
  observer.observe(view);
  dialog.addEventListener('close',()=>observer.disconnect(),{once:true});
  return {draw,rename(id,name){const el=target(id);if(el)el.querySelector('b').textContent=name;}};
}
