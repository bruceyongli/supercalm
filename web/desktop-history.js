// Only an explicit scan scrolls the Mac. The controller saves each verified
// page before returning it. Keep duplicate files attached to their turns.
const issue=message=>Object.assign(new Error(message),{code:'desktop-chatgpt'});

function pageOf(session) {
  return session.messages.map(({role,text,format},i)=>({
    role,text,...(format?{format}:{}),files:session.files.filter(f=>f.message===i).map(({name,downloadable,preview})=>({name,downloadable,preview})),
  }));
}

function overlap(earlier,later) {
  const same=(a,b)=>a.role===b.role && a.text===b.text;
  for (let size=Math.min(earlier.length,later.length);size>0;size--) {
    if(earlier.slice(-size).every((entry,i)=>same(entry,later[i])))return size;
  }
  return 0;
}

function mergeFiles(a,b) {
  // A just-mounted image may still be waiting for its preview control.
  // Preserve duplicate occurrences within a single message.
  const remaining=b.files.slice();
  for(const f of a.files) {
    const i=remaining.findIndex(other=>other.name===f.name && !!other.preview===!!f.preview);
    if(i>=0) f.downloadable = remaining.splice(i,1)[0].downloadable || f.downloadable;
  }
  a.files.push(...remaining);
}

export const historyPageLimit=40;
export async function history({id,maxPages=historyPageLimit},request,{cancelled=()=>false,locate}={}) {
  if(!Number.isInteger(maxPages) || maxPages<1 || maxPages>historyPageLimit) throw issue('Choose 1–'+historyPageLimit+' history pages.');
  let session,header;
  async function visit(action) {
    const probe=action==='older' && !session.older && session.canProbeEarlier && !!header;
    const result=await request({action,id,requestId:crypto.randomUUID(),revision:session?.revision,header,...(probe?{probe:true}:{})});
    if(action==='read' && result.away && header && !cancelled()) return visit('recheck');
    if(result.session?.id!==id || !result.session.url || result.session.status!=='ready' || result.session.hasDraft ||
        header && result.session.header!==header)
      throw issue('Open the conversation on the Mac and wait for an idle composer.');
    session=result.session;
  }
  await visit('read');
  header=session.header;
  if(session.latest)throw issue('Jump to latest first. History starts at the newest messages.');
  const {title,url,project}=session;
  let messages=pageOf(session),pages=1,gaps=0,reason;
  const located=()=>locate && session.messages.some(m=>m.role===locate.role && m.text===locate.text);
  if(located())return {located:true};
  try {
    while(session.older || session.canProbeEarlier && header) {
      if(cancelled()) {reason='Scan stopped';break;}
      if(pages>=maxPages) {reason='page limit';break;}
      if(new TextEncoder().encode(JSON.stringify(messages)).length>16*1024*1024) {reason='size limit';break;}
      try { await visit('older'); }
      catch(error) {
        if(error.code!=='desktop-chatgpt' || !header || cancelled())throw error;
        // A virtualized page may have finished loading after the scroll. Only
        // move again if the messages did not move and new controls appeared.
        const before=session.messages;
        const revision=session.revision;
        await visit('read');
        if(JSON.stringify(before)===JSON.stringify(session.messages)) {
          if(revision===session.revision && error.reason!=='changed')throw error;
          pageOf(session).forEach((m,i)=>mergeFiles(messages[i],m));
          await visit('older');
        } else if(!session.latest || !overlap(pageOf(session),messages))throw error;
      }
      if(located())return {located:true};
      const earlier=pageOf(session),count=overlap(earlier,messages);
      for(let i=0;i<count;i++)mergeFiles(messages[i],earlier[earlier.length-count+i]);
      if(count===earlier.length) {
        if(session.older)reason='no earlier messages exposed';
        break;
      }
      pages++;
      if(!count)gaps++;
      messages=[...earlier.slice(0,earlier.length-count),...messages];
    }
  } catch(error) {
    // Keep the verified pages and surface an incomplete scan. Never guess a
    // replacement chat or click through a newly changed window.
    reason=error.code==='desktop-chatgpt'?error.message:'ChatGPT became unavailable';
  }
  let atLatest=!session.latest;
  if(!atLatest || reason && (session.older || session.canProbeEarlier)) {
    try {
      await visit('read');
      if(session.latest) {
        try { await visit('latest'); }
        catch { await visit('read'); }
      }
      atLatest=!session.latest;
    } catch { atLatest=false; }
  }
  return {id,title,url,project,pages,atLatest,gaps,reason,messages,
    fileCount:messages.reduce((count,m)=>count+m.files.length,0)};
}
