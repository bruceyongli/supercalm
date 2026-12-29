import { escapeHtml as esc } from './common.js';
import { sessionIndicator } from './session-indicator.js';
import { designAuthor, designers } from './design-identity.js';

export const tools = {codex:'Codex',claude:'Claude Code',pi:'Pi',agy:'Antigravity',...Object.fromEntries(designers.map(d=>[d.id,d.label]))};
export const states = {
  done:'Delivered', running:'Working', question:'Needs you', blocked:'Blocked', waiting:'Awaiting handoff',
  stopped:'Stopped', ready:'Ready to start', decision:'Needs approval', locked:'Waiting', rework:'Changes needed'
};
export const attention = ['question','decision','blocked','rework','stopped','waiting','ready'];
export function owner(s,d) {
  if (s.kind==='human') return 'You';
  if (s.kind==='design') return designAuthor(d?.engine,d?.skill);
  return [tools[s.tool] || s.tool,s.session?.effort || s.effort].filter(Boolean).join(' · ');
}
export function status(s) {
  if (s.state==='done' && s.kind==='human') return 'Approved';
  if (s.state==='running' && s.session) return sessionIndicator(s.session).label;
  return states[s.state];
}
const icons={
  design:'M5 4h14v16H5z M5 9h14 M10 9v11',
  agent:'m8 6-6 6 6 6m8-12 6 6-6 6m-3-14-2 16',
  human:'M15.5 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M5 20v-1a7 5 0 0 1 14 0v1',
  done:'m5 12 4.5 4.5L19 7',
  question:'M12 5v9m0 4v.5',
  locked:'M6 10h12v10H6z M8 10V7a4 4 0 0 1 8 0v3',
  rework:'M10 5 4 11l6 6M4 11h10a6 6 0 0 1 6 6v2',
  ready:'m7 4 12 8-12 8Z',
  running:'m4 12 4 0 3-7 3 14 3-7h3',
  plus:'M5 12h14M12 5v14',minus:'M5 12h14',
  fit:'M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5',
  expand:'M9 4H4v5M15 4h5v5M4 15v5h5m6 0h5v-5M4 4l6 6m10-6-6 6M4 20l6-6m10 6-6-6',
  arrow:'M5 12h14m-6-6 6 6-6 6',
  close:'M6 6l12 12M6 18 18 6',
  session:'M5 19V5h9m-4 14h9v-6M13 4h7v7M20 4 10 14',
  check:'M9 5H5v15h14V5h-4M9 3h6v4H9zM8 13l3 3 5-5'
};
export const icon = key=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[key]}"/></svg>`;
export const stamp = at=>new Date(at).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});

// The server requires topological order. Same-depth steps share a column;
// narrow viewports transpose the ranks and keep text at its normal size.
export function layout(steps,w,h) {
  const ranks=new Map(), cols=[], positions=new Map();
  for (const s of steps) {
    const rank=s.needs.length ? 1+Math.max(...s.needs.map(id=>ranks.get(id))) : 0;
    ranks.set(s.id,rank);
    (cols[rank] ||= []).push(s);
  }
  const portrait=w<620;
  const count=cols.length, lanes=Math.max(1,...cols.map(c=>c.length));
  // Give the first and last column their own half slot. With fixed gutters a
  // five-column workflow scrolled even when all five labels fit on screen.
  const dx=portrait?142:124;
  const width=Math.max(w,dx*(portrait?lanes:count));
  const height=Math.max(h,portrait ? count*91+10 : lanes*174+96);
  const gap=portrait?Math.min(115,(height-10)/count):Math.min(240,width/count);
  const span=portrait?Math.min(width/lanes,196):Math.min(200,(height-96)/lanes);
  for (const [i,col] of cols.entries()) for (const [j,s] of col.entries()) {
    const a=(i-(count-1)/2)*gap, b=(j-(col.length-1)/2)*span;
    positions.set(s.id,{x:width/2+(portrait?b:a),y:height/2+(portrait?a:b),rank:i});
  }
  return {width,height,positions,portrait,lanes,span,gap};
}
function linkPath(from,to,L,back) {
  const {x,y}=from,{x:X,y:Y}=to;
  const jump=to.rank-from.rank>1;
  if (L.portrait) {
    const j=back?-1:1;
    const start=y+31*j,end=Y-33*j;
    if (back && from.rank-to.rank===1) {
      return `M${x-18} ${start} C${x-18} ${(start+end)/2} ${X-18} ${(start+end)/2} ${X-18} ${end}`;
    }
    if (back || jump) {
      const via=back?L.width-8:8;
      return `M${x} ${start} Q${x} ${start+10*j} ${via} ${start+10*j} V${end-10*j} Q${X} ${end-10*j} ${X} ${end}`;
    }
    return `M${x} ${start} C${x} ${(start+end)/2} ${X} ${(start+end)/2} ${X} ${end}`;
  }
  if (back && from.rank-to.rank===1) {
    return `M${x-18} ${y-12} C${x-76} ${y-17} ${X+86} ${Y-26} ${X+20} ${Y-12}`;
  }
  if (back || jump) {
    const via=back?L.height-64:54, side=back?-1:1;
    return `M${x} ${y} h${side*33} C${x+side*75} ${y} ${x+side*44} ${via} ${x+side*76} ${via} H${X-side*76} C${X-side*44} ${via} ${X-side*75} ${Y} ${X-side*31} ${Y} H${X-side*23}`;
  }
  return `M${x} ${y} C${x+(X-x)*.56} ${y} ${x+(X-x)*.44} ${Y} ${X-24} ${Y}`;
}

export function mapMarkup(flow,selected,L) {
  const {width,height,positions}=L;
  const byId=id=>flow.steps.find(s=>s.id===id);
  const edges=[];
  function edge(from,to,back) {
    const a=positions.get(from.id), b=positions.get(to.id);
    const kind=back?'back':from.state==='done'?'passed':from.state==='running'?'live':'pending';
    const focus=from.id===selected || to.id===selected;
    edges.push(`<path data-from="${from.id}" data-to="${to.id}" d="${linkPath(a,b,L,back)}" class="wf-line ${kind} ${focus?'focus':''}" marker-end="url(#wf-${kind})"><title>${esc(from.name)} → ${esc(to.name)}</title></path>`);
  }
  for (const s of flow.steps) for (const id of s.needs) edge(byId(id),s,false);
  const shown=new Set();
  for (const e of flow.history.filter(e=>e.type==='return').reverse()) {
    if (!shown.has(e.target) && byId(e.target)?.feedback===e.reason) { edge(byId(e.step),byId(e.target),true); shown.add(e.target); }
  }
  const markers=['back','passed','live','pending'].map(k=>`<marker id="wf-${k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path class="${k}" d="M0 0 10 5 0 10Z"/></marker>`).join('');
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true"><defs>${markers}</defs>${edges.join('')}</svg>`+
    flow.steps.map(s=>{
      const {x,y}=positions.get(s.id);
      const symbol=['stopped','blocked','question'].includes(s.state)?'question':
        s.state==='locked'?s.kind:s.state==='decision'?'human':s.state==='waiting'?'check':s.state;
      const compact=L.portrait && L.span<180;
      const info=owner(s,flow.design);
      const shortOwner=compact && s.tool==='claude'?info.replace('Claude Code','Claude'):info;
      const wait=s.state==='locked' && s.waiting.map(k=>byId(k).name).join(' + ');
      const detail=wait?'Waiting for '+wait:s.feedback || s.output || s.task || '';
      const text=wait && s.waiting.length>1 ? 'Needs '+s.waiting.length+' inputs' :
        wait && s.waiting[0]==='approval'?'After approval':
        wait && wait.length<=(compact?8:13)?'After '+wait:
        s.id==='design' && s.state==='done' ? s.output : status(s);
      const title=[s.name,info,s.session?.model || s.model,status(s),s.session?.id].filter(Boolean).join(' · ')+(detail?'\n'+detail.slice(0,360):'');
      return `<button class="wf-stop" data-node="${s.id}" data-state="${s.state}" aria-pressed="${s.id===selected}" style="left:${x}px;top:${y}px;width:${Math.min(178,(L.portrait?L.span:L.gap)-6)}px" title="${esc(title)}">
        <span class="wf-top"><small>${esc(shortOwner)}</small><b>${esc(s.name)}</b></span>
        <span class="wf-core">${icon(symbol)}</span>
        <span class="wf-bottom">${esc(text)}</span></button>`;
    }).join('');
}

// Keep focus/selection stable across status refreshes. Zoom never changes the
// topology, and panning only starts on the grid, away from the node controls.
export function workflowMap(view,select,enter,signal) {
  const surface=view.querySelector('.wf-plane'), drawing=surface.firstElementChild;
  let flow,chosen,zoom=1,drag,last='';
  function render(force=false) {
    if (!flow || !view.clientWidth) return;
    const L=layout(flow.steps,view.clientWidth,view.clientHeight);
    const key=JSON.stringify([L.width,L.height,L.portrait,flow.rev,flow.steps.map(s=>[s.state,s.name,status(s),s.session?.effort,s.session?.model,s.session?.id])]);
    surface.style.width=L.width*zoom+'px';
    surface.style.height=L.height*zoom+'px';
    drawing.classList.toggle('wf-portrait',L.portrait);
    drawing.style.cssText=`width:${L.width}px;height:${L.height}px;left:${Math.max(0,(view.clientWidth-L.width*zoom)/2)}px;top:${Math.max(0,(view.clientHeight-L.height*zoom)/2)}px;transform:scale(${zoom})`;
    if (!force && last===key) {
      for (const b of drawing.querySelectorAll('[data-node]'))b.setAttribute('aria-pressed',String(b.dataset.node===chosen));
      for (const edge of drawing.querySelectorAll('.wf-line'))edge.classList.toggle('focus',[edge.dataset.from,edge.dataset.to].includes(chosen));
      return;
    }
    const focus=drawing.contains(document.activeElement) && document.activeElement.dataset.node;
    last=key;
    drawing.innerHTML=mapMarkup(flow,chosen,L);
    if (focus) drawing.querySelector('[data-node="'+focus+'"]')?.focus({preventScroll:true});
  }
  function center(id) {
    const b=drawing.querySelector('[data-node="'+id+'"]');
    if (!b) return;
    view.scrollLeft=(b.offsetLeft*zoom-view.clientWidth/2);
    view.scrollTop=(b.offsetTop*zoom-view.clientHeight/2);
  }
  const resize=new ResizeObserver(()=>render());
  resize.observe(view);
  signal.addEventListener('abort',()=>resize.disconnect(),{once:true});
  view.onclick=e=>{ const b=e.target.closest('[data-node]'); if (b) select(b.dataset.node); };
  view.ondblclick=e=>{ const b=e.target.closest('[data-node]'); if (b) enter(b.dataset.node); };
  view.onpointerdown=e=>{
    if (e.pointerType==='touch' || e.button || e.target.closest('button')) return;
    drag={x:e.clientX+view.scrollLeft,y:e.clientY+view.scrollTop};
    view.setPointerCapture(e.pointerId);
  };
  view.onpointermove=e=>{if(drag){view.scrollLeft=drag.x-e.clientX;view.scrollTop=drag.y-e.clientY;}};
  view.onlostpointercapture=()=>{drag=null;};
  return {
    paint(next,id,follow=false) {
      const changed=next.id!==flow?.id;
      if (changed) zoom=1;
      flow=next;
      chosen=id;
      render(changed);
      if (follow || changed) center(id);
    },
    scale(key) {
      const L=layout(flow.steps,view.clientWidth,view.clientHeight);
      const auto=Math.min(1,view.clientWidth/L.width,view.clientHeight/L.height);
      zoom=key==='fit' ? (zoom===auto ? 1 : auto) : Math.max(.45,Math.min(2,zoom*(key==='plus'?1.2:1/1.2)));
      render(); center(chosen);
      return Math.round(zoom*100);
    }
  };
}
