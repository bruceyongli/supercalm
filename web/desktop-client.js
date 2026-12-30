// Resolve private conversation IDs only inside this operator's browser.
// Public session rows contain a local handle, never the private URL or transcript.
import {api} from './common.js';
import {chatGPTAgent} from './agent-identity.js';

const directory=new Map(), labels=new Map(), revisions=new Map();
let expiry,requestNumber=0;
const notify=()=>window.dispatchEvent(new Event('aios:desktop-links'));
export const desktopDevice=id=>/^s_chatgpt_([a-z][\w-]{0,39})_[a-f0-9]{32}$/.exec(id)?.[1];
export const registeredDesktop=device=>directory.get(device)?.registered || false;
export const hasDesktopAgent=()=>[...directory.values()].some(d=>d.registered);
const desktopRows=()=>[...directory.values()].flatMap(d=>d.links).sort((a,b)=>b.seen-a.seen);
export const desktopRow=sid=>desktopRows().find(row=>row.sid===sid);
export function desktopURL(device,chat) {
  const row=directory.get(device)?.links.find(r=>r.id===chat);
  return row?'session?id='+row.sid:'./';
}
// This is a presentation link only. Never use a ChatGPT project label to
// authorize a repository action or move a conversation on the Mac.
export function desktopSessions(projects=[]) {
  const byName=new Map();
  for(const project of projects) {
    if(!project.id)continue;
    for(const {name} of [project,...(project.merged_projects||[])]) {
      if(!name?.trim())continue;
      const key=name.normalize('NFC').trim();
      if(!byName.has(key))byName.set(key,project);
      else if(byName.get(key)?.id!==project.id)byName.set(key,null);
    }
  }
  return desktopRows().map(row=>{
    const group=byName.get(row.project?.normalize('NFC').trim());
    return {
      id:row.sid,tool:chatGPTAgent.id,toolLabel:'ChatGPT',execution_node:row.device,
      title:row.alias || row.title,project:group?.name || row.project || '',last_activity:row.seen,
      ...(group?{project_id:group.id}:{}),
      status:row.parked?'exited':row.liveUntil<=Date.now()?'linked':
        ({working:'working',ready:'waiting'}[row.state] || 'linked'),
      parked:!!row.parked,
    };
  });
}
// Keep the stable ordering of ordinary sessions across SSE updates.
export function withDesktopSessions(sessions,projects) {
  const merged=sessions.slice();
  for(const row of desktopSessions(projects)) {
    const pos=merged.findIndex(s=>s.last_activity<row.last_activity);
    merged.splice(pos<0?merged.length:pos,0,row);
  }
  return merged;
}

// Desktop drafts, quotes and recall history never persist to web storage.
const drafts=new Map();
export const privateDrafts={
  getItem:key=>drafts.get(key),
  setItem:(key,value)=>drafts.set(key,value),
  removeItem:key=>drafts.delete(key),
};
export function keepDesktopDraft(device,id,text) {
  const row=directory.get(device)?.links.find(r=>r.id===id);
  if(text && row && !drafts.has('aios_draft_'+row.sid))drafts.set('aios_draft_'+row.sid,text);
}
function clearPrivateDrafts(sid) {
  for(const key of ['aios_draft_','aios_quote_','aios_hist_'])drafts.delete(key+sid);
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
  const links=data.links.filter(l=>l.seen && /^[a-f0-9]{32}$/.test(l.handle) &&
    /^(?:draft-[a-f0-9]{32}|[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(l.id)).map(l=>{
    const prior=previous?.links.find(r=>r.handle===l.handle);
    return {...l,device,sid:'s_chatgpt_'+device+'_'+l.handle,mac:labels.get(device)||device,
      liveUntil:(data.session || data.unchanged)?.id===l.id?Date.now()+20000:
        action==='directory' || action==='rename'?prior?.liveUntil||0:0};
  });
  // The restore response covers archived chats only. Keep verified links
  // that have not yet been opened on this version.
  if(data.savedSession)for(const prior of previous?.links||[]){
    if(!links.some(l=>l.handle===prior.handle || l.id===prior.id))links.push(prior);
  }
  if(action==='unlink')for(const row of previous?.links||[]){
    if(!links.some(l=>l.sid===row.sid))clearPrivateDrafts(row.sid);
  }
  const registered=data.registered ?? (!!links.length || !!previous?.registered);
  directory.set(device,{links,registered});
  if(action!=='directory')revisions.set(device,order);
  refresh();
}

export function temporaryDesktopError(error) {
  return error.status===429 || error.status>=500 || error.name==='TimeoutError' || error.desktopNetwork===true;
}

export async function desktopRequest(device,action,fields={},signal) {
  const seq=revisions.get(device),order=++requestNumber;
  const body=JSON.stringify({requestId:crypto.randomUUID(),...fields,action,device});
  const headers={'content-type':'application/json','x-aios-desktop':'1'};
  const timeout=AbortSignal.timeout(action==='setup'?185000:action==='directory'?12000:65000);
  const opts={method:'POST',headers,body,signal:signal?AbortSignal.any([signal,timeout]):timeout};
  const path='api/desktop/chatgpt';
  if(action==='file' || action==='projectFile') {
    const response=await fetch(path,opts);
    if(!response.ok) throw Error((await response.json()).error || 'Check Downloads on the Mac.');
    const name=decodeURIComponent(response.headers.get('x-desktop-name')||'');
    if(!name || response.headers.get('content-type')!=='application/octet-stream') throw Error('Unconfirmed file.');
    const blob=await response.blob();
    if(signal?.aborted)return;
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob); a.download=name; a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    return {saved:response.headers.get('x-desktop-saved')==='1'};
  }
  let data;
  try {data=await api(path,opts);}
  catch(error) {
    // Restrict network retries to a failure from fetch, never rendering errors.
    if(error instanceof TypeError && !opts.signal.aborted)error.desktopNetwork=true;
    // Only retry the read-only index. The controller may briefly limit
    // simultaneous operator checks. Never replay a Mac action.
    if(action!=='directory' || error.status!==429 || opts.signal.aborted)throw error;
    await new Promise(resolve=>setTimeout(resolve,350));
    opts.signal.throwIfAborted();
    data=await api(path,opts);
  }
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
  for(const id of directory.keys())if(!devices.some(d=>d.id===id))directory.delete(id);
  refresh();
  // One operator check at a time. No desktop application is launched.
  for(const {id,online} of devices){
    if(ctrl.signal.aborted)break;
    const seq=revisions.get(id);
    try {await desktopRequest(id,'directory',online?{}:{savedOnly:true},ctrl.signal);}
    catch(error) {
      // A busy response says nothing about membership. Keep the last
      // verified links for this device, but clear them on access failure.
      if(temporaryDesktopError(error) && !ctrl.signal.aborted && online && error.status!==429){
        try {await desktopRequest(id,'directory',{savedOnly:true},ctrl.signal);continue;}
        catch(fallback){error=fallback;}
      }
      if(error.status!==429 && !ctrl.signal.aborted && seq===revisions.get(id) && directory.delete(id))refresh();
    }
  }
}
