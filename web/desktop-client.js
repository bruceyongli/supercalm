// Private browser state for desktop agents. Never merge these records into
// the coding-session store, terminal recovery, worker snapshots or localStorage.
import {api,escapeHtml as esc,fmtAgo} from './common.js';

const directory=new Map(), labels=new Map(), revisions=new Map();
let pendingDraft,expiry,requestNumber=0;
export function keepDesktopDraft(device,id,text) {
  pendingDraft=text?{device,id,text}:null;
}
export function takeDesktopDraft(device,id) {
  const draft=pendingDraft;
  pendingDraft=null;
  return draft && draft.device===device && draft.id===id?draft.text:'';
}
const notify=()=>window.dispatchEvent(new Event('aios:desktop-links'));
export const desktopURL=(device,chat)=>'studio?'+new URLSearchParams({tab:'desktop',device,...(chat?{chat}:{})});
export const registeredDesktop=device=>directory.get(device)?.registered || false;
export const hasDesktopAgent=()=>[...directory.values()].some(d=>d.registered);
export const desktopRows=()=>[...directory.values()].flatMap(d=>d.links)
  .sort((a,b)=>b.seen-a.seen);
export function desktopState(row){
  return row.liveUntil>Date.now() ? ({working:'Generating',ready:'Ready'}[row.state] || 'Linked') : 'Linked';
}
function refresh() {
  clearTimeout(expiry);
  const now=Date.now();
  const deadlines=desktopRows().map(l=>l.liveUntil).filter(t=>t>now);
  if(deadlines.length)expiry=setTimeout(refresh,Math.min(...deadlines)-now+1);
  notify();
}
function update(data,action,order) {
  if(!Array.isArray(data.links))return;
  const {device}=data;
  const previous=directory.get(device);
  const links=data.links.filter(l=>l.seen && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(l.id)).map(l=>({
    id:l.id,title:l.title,project:l.project,seen:l.seen,state:l.state,
    device,mac:labels.get(device)||device,liveUntil:data.session?.id===l.id?Date.now()+20000:0,
  }));
  const registered=data.registered ?? (!!links.length || !!previous?.registered);
  directory.set(device,{links,registered});
  if(action!=='directory')revisions.set(device,order);
  refresh();
}

export async function desktopRequest(device,action,fields={},signal) {
  const seq=revisions.get(device),order=++requestNumber;
  const body=JSON.stringify({requestId:crypto.randomUUID(),...fields,action,device});
  const headers={'content-type':'application/json','x-aios-desktop':'1'};
  const timeout=AbortSignal.timeout(action==='setup'?185000:action==='directory'?12000:65000);
  const opts={method:'POST',headers,body,signal:signal?AbortSignal.any([signal,timeout]):timeout};
  const path='api/desktop/chatgpt';
  if(action==='file') {
    const response=await fetch(path,opts);
    if(!response.ok) throw Error((await response.json()).error || 'Check Downloads on the Mac.');
    const name=decodeURIComponent(response.headers.get('x-desktop-name')||'');
    if(!name || response.headers.get('content-type')!=='application/octet-stream') throw Error('Unconfirmed file.');
    const blob=await response.blob();
    if(signal?.aborted)return;
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob); a.download=name; a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    return;
  }
  const data=await api(path,opts);
  if(data.device!==device || signal?.aborted)throw Error('Desktop changed.');
  // An old directory response or in-flight read cannot undo a later import or unlink.
  const latest=revisions.get(device);
  if(action==='directory'?seq===latest:order>(latest||0))update(data,action,order);
  return data;
}

export function rememberDevices(devices) {
  for(const d of devices)labels.set(d.id,d.label || d.id);
}
let pending;
export async function loadDesktopLinks(devices) {
  pending?.abort();
  const ctrl=pending=new AbortController();
  rememberDevices(devices);
  for(const id of directory.keys())if(!devices.some(d=>d.id===id && d.online))directory.delete(id);
  refresh();
  // One operator check at a time. No desktop application is launched.
  for(const {id,online} of devices){
    if(!online || ctrl.signal.aborted)continue;
    const seq=revisions.get(id);
    try {await desktopRequest(id,'directory',{},ctrl.signal);}
    catch {if(!ctrl.signal.aborted && seq===revisions.get(id) && directory.delete(id))refresh();}
  }
}

export function renderDesktopLinks(host,{rail=false,hidden=false}={}) {
  if(!host)return;
  const rows=desktopRows();
  host.hidden=hidden || !rows.length;
  if(host.hidden){host.replaceChildren();return;}
  const params=new URLSearchParams(location.search);
  const active=row=>params.get('tab')==='desktop' && params.get('device')===row.device && params.get('chat')===row.id;
  const html=(rail?'<h3>ChatGPT</h3>':'')+rows.map(row=>`<a data-desktop-link href="${esc(desktopURL(row.device,row.id))}"
    ${active(row)?'aria-current="page"':''}>
    <span><b>${esc(row.title)}</b><small>${esc([rail?'':'ChatGPT',row.project,row.mac].filter(Boolean).join(' · '))}</small></span>
    <span class="dc-link-state">${desktopState(row)}<small>${esc(fmtAgo(row.seen))}</small></span></a>`).join('');
  if(host._content!==html || !host.children.length){host._content=html;host.innerHTML=html;}
}
