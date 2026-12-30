// The controller owns the operator's private transcript. The execution Mac
// owns live controls. Only a verified session response can add content.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { directory, issue } from './access.js';
import { desktopTimeline } from './timeline.js';
import { chatUrl } from './view.js';
import { repairReplyTables } from './transcript.js';

const equal=(a,b)=>a.role===b.role && a.text===b.text;
function incoming(session) {
  const turns=session.messages.map(({role,text,format})=>({role,text,format,files:[]}));
  for(const {message,id,name,downloadable,preview} of session.files)
    turns[message].files.push({id,name,downloadable,preview,slot:randomUUID()});
  return turns;
}
function combine(old,turn) {
  if(!old)return turn;
  const remaining=old.files.slice();
  for(const f of turn.files) {
    const i=remaining.findIndex(p=>p.name===f.name && !!p.preview===!!f.preview);
    if(i>=0)f.slot=remaining.splice(i,1)[0].slot;
  }
  // Some download controls appear only after the text has rendered.
  turn.files.push(...remaining.map(f=>({...f,downloadable:false})));
  turn.format??=old.format;
  return turn;
}

// Match a contiguous window, not a global set of text hashes. Adjacent
// identical turns and duplicate attachment names must retain their positions.
export function mergeWindow(saved,session,older=false) {
  const page=incoming(session), old=saved?.turns || [];
  // Use signed positions relative to the first archived window. Existing
  // snapshots start at zero, and prepending never renumbers a visible turn.
  const base=saved?.turnBase ?? 0;
  if(!page.length)return {turns:old,start:0,length:0,turnBase:base};
  if(!old.length)return {turns:page,start:0,length:page.length,turnBase:base};
  const earlier=older || session.latest;
  // When a run finishes the Mac can fold several progress turns into a
  // single response. Only replace a fully anchored, live assistant suffix.
  if(!earlier && saved?.status==='working' && session.status==='ready'){
    const user=page.findLastIndex(t=>t.role==='user'),last=old.findLastIndex(t=>t.role==='user');
    const start=last-user;
    if(user>=0 && start>=0 && user===page.length-2 && last<old.length-2 &&
      page.slice(0,user+1).every((t,i)=>equal(old[start+i],t)) &&
      old.slice(last+1).some(t=>t.format?.some(n=>n.tag==='tool'||n.tag==='browser'))){
      const turns=old.slice(0,start);
      for(let i=0;i<=user;i++)turns.push(combine(old[start+i],page[i]));
      turns.push(combine({files:old.slice(last+1).flatMap(t=>t.files)},page.at(-1)));
      return {turns,start,length:page.length,turnBase:base};
    }
  }
  let offset=earlier?-page.length:old.length,best=0,replace=false;
  for(let d=1-page.length;d<old.length;d++) {
    const from=Math.max(0,-d), end=Math.min(page.length,old.length-d);
    if(end-from<best || !equal(old[d+from],page[from]))continue;
    let i=from;
    while(i<end && equal(old[d+i],page[i]))i++;
    // A streaming assistant reply changes in place. Require the same
    // preceding turn and the actual live edge before replacing its text.
    const growing=i===end-1 && d+i===old.length-1 && !earlier &&
      old[d+i].role==='assistant' && page[i].role==='assistant' &&
      (saved.status==='working' || page[i].text.startsWith(old[d+i].text));
    // A browser caption and the following explanation can both change
    // between polls. Anchor the live assistant sequence on the same user.
    const changingTools=i<end && !earlier && saved.status==='working' && end+d===old.length &&
      page.slice(from,i).some(t=>t.role==='user') &&
      old.slice(d+i).every((t,j)=>t.role==='assistant' && page[i+j].role==='assistant' &&
        (equal(t,page[i+j]) || i+j===end-1 ||
          [t,page[i+j]].some(m=>m.format?.some(n=>n.tag==='browser'||n.tag==='tool'))));
    if(i!==end && !growing && !changingTools)continue;
    if(i-from>best || i-from===best && !earlier) {
      offset=d;best=i-from;replace=growing || changingTools;
    }
  }
  if(!best && old.length && !earlier && page[0].role==='assistant' &&
      old.at(-1).role==='assistant' && saved.status==='working' &&
      page[0].text.startsWith(old.at(-1).text)) {
    offset=old.length-1;replace=true;
  }
  const turns=old.slice(0,Math.max(0,offset));
  for(const [i,t] of page.entries()){
    const prior=old[i+offset];
    if(prior && replace && !equal(prior,t))turns.push(combine({...prior,format:null},t));
    else turns.push(combine(prior,t));
  }
  turns.push(...old.slice(offset+page.length));
  return {turns,start:Math.max(0,offset),length:page.length,turnBase:base+Math.min(0,offset)};
}

export function desktopArchive(file=join(directory,'history.db')) {
  if(file===join(directory,'history.db'))mkdirSync(directory,{recursive:true,mode:0o700});
  const db=new DatabaseSync(file,{timeout:1500});
  if(file!==':memory:')chmodSync(file,0o600);
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS chats(
      device TEXT NOT NULL, handle TEXT NOT NULL, chat TEXT NOT NULL, link TEXT NOT NULL,
      version TEXT NOT NULL, revision TEXT NOT NULL, snapshot TEXT NOT NULL,
      PRIMARY KEY(device,handle));
    CREATE TABLE IF NOT EXISTS project_folders(
      device TEXT NOT NULL, project TEXT NOT NULL, catalog TEXT NOT NULL,
      PRIMARY KEY(device,project));
    CREATE TABLE IF NOT EXISTS attachments(
      device TEXT NOT NULL, handle TEXT NOT NULL, slot TEXT NOT NULL, name TEXT NOT NULL,
      size INTEGER NOT NULL, content TEXT PRIMARY KEY, UNIQUE(device,handle,slot),
      FOREIGN KEY(device,handle) REFERENCES chats(device,handle) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS chunks(
      content TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL,
      PRIMARY KEY(content,part)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS local_uploads(
      content TEXT PRIMARY KEY REFERENCES attachments(content) ON DELETE CASCADE,
      path TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS clean_attachment AFTER DELETE ON attachments
      BEGIN DELETE FROM chunks WHERE content=old.content; END;
    DELETE FROM chunks WHERE content NOT IN (SELECT content FROM attachments);`);
  // A read may complete after a concurrent unlink. Revoked handles cannot
  // be reused, even if the same ChatGPT conversation is imported again.
  const timeline=desktopTimeline(db);
  const revoked=new Set();
  const get=db.prepare('SELECT * FROM chats WHERE device=? AND handle=?');
  const stamp=db.prepare('SELECT version,revision,chat FROM chats WHERE device=? AND handle=?');
  const remove=db.prepare('DELETE FROM chats WHERE device=? AND handle=?');
  const rows=db.prepare('SELECT handle,link FROM chats WHERE device=?');
  const update=db.prepare('UPDATE chats SET link=?,chat=? WHERE device=? AND handle=?');
  const put=db.prepare(`INSERT INTO chats VALUES(?,?,?,?,?,?,?) ON CONFLICT(device,handle) DO UPDATE SET
    chat=excluded.chat,link=excluded.link,version=excluded.version,revision=excluded.revision,snapshot=excluded.snapshot`);
  const projectLink=db.prepare('SELECT chat,link FROM chats WHERE device=? AND handle=?');
  // Keep only the most recently queried list in memory. Authorization is
  // checked against the current link on every page and download.
  let recentFolder;
  const folder=db.prepare('SELECT catalog FROM project_folders WHERE device=? AND project=?');
  const saveFolder=db.prepare('INSERT OR REPLACE INTO project_folders VALUES(?,?,?)');
  const available=db.prepare('SELECT slot FROM attachments WHERE device=? AND handle=?');
  const uploads=db.prepare(`SELECT path,name,slot FROM attachments JOIN local_uploads USING(content)
    WHERE device=? AND handle=?`);
  const find=db.prepare(`SELECT a.* FROM attachments a JOIN chats c USING(device,handle)
    WHERE device=? AND handle=? AND chat=? AND slot=?`);
  const add=db.prepare('INSERT INTO chunks VALUES(?,?,?)');
  const chunk=db.prepare('SELECT bytes FROM chunks WHERE content=? AND part=?');
  const valid=handle=>typeof handle==='string' && /^[a-f0-9]{32}$/.test(handle);
  const links=device=>rows.all(device).map(r=>JSON.parse(r.link));
  // Upgrade an opened snapshot before matching it to a live window. A text
  // mismatch here would append the same replies again and strand their files.
  const repair=db.prepare('UPDATE chats SET snapshot=?,version=? WHERE device=? AND handle=? AND version=?');
  function readChat(device,handle) {
    const row=get.get(device,handle);
    if(!row)return;
    const snapshot=JSON.parse(row.snapshot);
    let changed=false;
    for(const turn of snapshot.turns)if(repairReplyTables(turn))changed=true;
    if(changed) {
      const version=randomUUID();
      repair.run(JSON.stringify(snapshot),version,row.device,row.handle,row.version);
      row.version=version;
    }
    return {...row,snapshot};
  }
  function display(device,handle,s,version,live) {
    const saved=new Set(available.all(device,handle).map(f=>f.slot));
    const local=new Map(uploads.all(device,handle).map(f=>[f.path,f]));
    const files=[],messages=s.turns.map(({role,text,format,files:group},message)=>{
      const active=message>=s.start && message<s.start+s.length;
      for(const f of group)files.push({...f,message,saved:saved.has(f.slot),
        downloadable:active && !!f.downloadable});
      // Only resolve a path already uploaded to this exact managed session.
      // A transcript string is never permission to open a file on the Mac.
      if(role==='user' && local.size)for(const path of new Set(text.split('\n'))){
        const item=local.get(path.trim());
        if(item)files.push({...item,id:item.slot,message,saved:true,preview:true,local:true});
      }
      return {role,text,format};
    });
    const {id,title,project,observedAt,revision,config}=s;
    return {...(live || {id,title,project,observedAt,revision,config,status:'saved',
      url:id.startsWith('draft-')?null:chatUrl(id),canReply:false,canStop:false}),
      messages,files,archiveVersion:version,turnBase:s.turnBase ?? 0,windowStart:s.start,
      historyComplete:!!s.historyComplete};
  }
  return {
    timeline,
    close:()=>db.close(),
    directory(device,handle) {
      const row=valid(handle) && readChat(device,handle);
      const list=links(device);
      return {device,links:list,registered:list.length>0,
        ...(row?{savedSession:display(device,handle,row.snapshot,row.version)}:{})};
    },
    project({device,handle,id,project},index) {
      const row=valid(handle) && projectLink.get(device,handle);
      if(!row || row.chat!==id || !project || JSON.parse(row.link).project!==project)
        throw issue('Connect this ChatGPT project first.',403);
      if(index){
        if(index.project!==project || !Array.isArray(index.files))throw issue('Project changed.');
        saveFolder.run(device,project,JSON.stringify(index));
        recentFolder={device,project,index};
        return index;
      }
      if(recentFolder?.device===device && recentFolder.project===project)return recentFolder.index;
      const stored=folder.get(device,project);
      if(!stored)return null;
      recentFolder={device,project,index:JSON.parse(stored.catalog)};
      return recentFolder.index;
    },
    current({device,handle,id,archiveVersion,ifRevision}) {
      if(!valid(handle) || !archiveVersion || !ifRevision)return false;
      const row=stamp.get(device,handle);
      return row?.chat===id && row.version===archiveVersion && row.revision===ifRevision;
    },
    record(body,result) {
      const {action,device}=body;
      if(!Array.isArray(result.links))return result;
      if(action==='unlink') {
        recentFolder=null;
        const row=valid(body.handle) && stamp.get(device,body.handle);
        if(valid(body.handle))revoked.add(device+':'+body.handle);
        if(row && row.chat===body.id)remove.run(device,body.handle);
        // Older clients can unlink by chat ID without a handle.
        if(!body.handle)db.prepare('DELETE FROM chats WHERE device=? AND chat=?').run(device,body.id);
      }
      if(action==='unlink')db.prepare(`DELETE FROM project_folders WHERE device=? AND NOT EXISTS
        (SELECT 1 FROM chats WHERE chats.device=project_folders.device
          AND json_extract(chats.link,'$.project')=project_folders.project)`).run(device);
      if(['directory','rename','park','resume','unlink'].includes(action)){
        for(const old of rows.all(device)) {
          const link=result.links.find(l=>l.handle===old.handle && l.seen);
          if(link && JSON.stringify(link)!==old.link)update.run(JSON.stringify(link),link.id,device,old.handle);
        }
      }
      const session=result.session;
      const link=session && result.links.find(l=>l.id===session.id && l.seen && valid(l.handle));
      if(!link)return result;
      const {handle}=link;
      if(revoked.has(device+':'+handle))throw issue('This session was removed.',404);
      const row=readChat(device,handle);
      const {id,title,project,observedAt,revision,status,config}=session;
      // A paired Mac may still be serving the previous decoder during rollout.
      session.messages.forEach(repairReplyTables);
      const prior=row?.snapshot;
      if(prior && prior.id!==id && !prior.id.startsWith('draft-'))throw issue('Session identity changed.');
      const same=prior?.revision===revision && prior?.id===id;
      const snapshot=same?{...prior}:{id,title,project,observedAt,revision,status,config,
        ...mergeWindow(prior,session,action==='older')};
      // Only a verified stationary probe at the saved beginning establishes
      // the boundary. A passive read with no loading indicator proves nothing.
      const sameFirst=prior && (prior.turnBase ?? 0)===(snapshot.turnBase ?? 0);
      const reachedStart=action==='older' && body.probe && body.revision===prior?.revision &&
        session.canProbeEarlier && !session.older && sameFirst && !prior.start && !snapshot.start &&
        snapshot.length>0 && snapshot.length===prior.length &&
        session.messages.every((turn,i)=>equal(turn,prior.turns[i]));
      snapshot.historyComplete=!!(reachedStart || sameFirst && prior.historyComplete && !(session.older && !snapshot.start));
      const changed=!same || snapshot.historyComplete!==!!prior.historyComplete;
      const version=changed?randomUUID():row.version;
      if(changed)put.run(device,handle,id,JSON.stringify(link),version,revision,JSON.stringify(snapshot));
      else if(row.link!==JSON.stringify(link))update.run(JSON.stringify(link),id,device,handle);
      if(changed)timeline.observe(device,handle,snapshot);
      // A scanner needs the exact Mac viewport for overlap and navigation.
      if(body.historyPage)return result;
      return {...result,session:display(device,handle,snapshot,version,session)};
    },
    target({device,handle,id,revision,file}) {
      const row=valid(handle) && get.get(device,handle);
      if(!row || row.chat!==id || row.revision!==revision)return;
      const {turns,start,length}=JSON.parse(row.snapshot);
      const matches=turns.slice(start,start+length).flatMap(t=>t.files).filter(f=>f.id===file && f.downloadable);
      if(matches.length===1)return matches[0];
    },
    file({device,handle,id},slot) {
      const item=valid(handle) && typeof slot==='string' && find.get(device,handle,id,slot);
      if(!item)return;
      return {name:item.name,size:item.size,bytes:(function*(){
        let remaining=item.size;
        for(let n=0;remaining>0;n++){
          const data=chunk.get(item.content,n);
          if(!data?.bytes.length)throw issue('Saved file is unavailable.',404);
          remaining-=data.bytes.length;
          yield data.bytes;
        }
      })()};
    },
    async saveFile({device,handle,id},target,name,size,stream) {
      if(target.name!==name)throw issue('The file changed. Refresh first.');
      const content=randomUUID();
      let count=0,total=0;
      try {
        for await(const bytes of stream) {
          total+=bytes.length;
          if(total>size || total>128*1024**2)throw issue('Invalid file size.');
          if(bytes.length)add.run(content,count++,bytes);
        }
        if(!total || total!==size || stamp.get(device,handle)?.chat!==id)throw issue('Incomplete download.');
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare('INSERT INTO attachments VALUES(?,?,?,?,?,?)').run(device,handle,target.slot,name,size,content);
          if(target.localPath)db.prepare('INSERT INTO local_uploads VALUES(?,?)').run(content,target.localPath);
          db.prepare('UPDATE chats SET version=? WHERE device=? AND handle=?').run(randomUUID(),device,handle);
          db.exec('COMMIT');
        } catch(error){ db.exec('ROLLBACK');throw error; }
      } catch(error) {
        db.prepare('DELETE FROM chunks WHERE content=?').run(content);
        throw error;
      }
    }
  };
}
