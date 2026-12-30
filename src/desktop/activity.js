import {spawn} from 'node:child_process';

// One ChatGPT window owns the Mac. Only its verified, managed, generating
// conversation can hold an assertion. Do not rely on a browser staying open.
export function watchDesktopWork(submit,{launch=spawn,now=()=>performance.now(),later=setTimeout}={}) {
  let owner, timer, child, renewAt=0;
  function release() {
    clearTimeout(timer);
    owner=null;
    child?.kill();
    child=null;
  }
  function hold() {
    if(child && now()<renewAt)return;
    // No -u (user activity), clicks or changes to system preferences. The
    // OS enforces a deadline even if our event loop stalls or the worker dies.
    const next=launch('/usr/bin/caffeinate',['-di','-t','60','-w',String(process.pid)],{stdio:'ignore'});
    const ended=()=>{if(child===next)child=null;};
    next.once('error',ended);
    next.once('exit',ended);
    next.unref();
    child?.kill();
    child=next;
    renewAt=now()+35000;
  }
  function observe(body,result) {
    const session=result.session || result.unchanged;
    if(!session){
      if(result.health?.locked || result.health?.running===false || result.health?.trusted===false ||
         (owner && body.id===owner.id && (result.away || ['park','unlink'].includes(body.action))))release();
      return;
    }
    const link=result.links?.find(l=>l.id===session.id && l.seen && l.handle && !l.parked);
    if(!link || session.status!=='working')return release();
    clearTimeout(timer);
    const request=owner={action:'read',id:link.id,handle:link.handle,ifRevision:session.revision || body.ifRevision};
    hold();
    // Normal Story reads reset this timer. Without a foreground observer,
    // check the same handle read-only. Never reopen or wake a different chat.
    timer=later(async()=>{
      if(owner!==request)return;
      try {
        const result=await submit(request);
        if(owner===request)observe(request,result);
      } catch {if(owner===request)release();}
    },12000);
    timer.unref();
  }
  return async body=>{
    let result;
    try {result=await submit(body);}
    catch(error){
      if(error.status===423 || (owner && owner.id===body?.id && body.action==='read' && error.status!==429))release();
      throw error;
    }
    // A power assertion failure must never turn a delivered message into
    // a failed request or a retry.
    try {observe(body,result);} catch {release();}
    return result;
  };
}
