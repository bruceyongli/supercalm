// Exercise the real controller endpoint, SQLite restart and offline downloads
// with a simulated execution Mac. No native controls or account are involved.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { registerDesktop } from '../src/desktop/routes.js';
import { desktopArchive, mergeWindow } from '../src/desktop/archive.js';

const folder=await mkdtemp(join(tmpdir(),'desktop-archive-'));
const path=join(folder,'history.db');
const device='mac',id=randomUUID(),handle='d'.repeat(32);
const eventId=randomUUID();
const link={id,handle,seen:123,title:'Report',project:'Writing'};
const user=text=>({role:'user',text});
const assistant=text=>({role:'assistant',text,format:[{tag:'strong',children:[text]}]});
const files=[0,1].map((i)=>({message:1,id:'file-'+i,name:'Report.html',downloadable:true}));
{
  const action=text=>({role:'assistant',text,format:[{tag:'browser',children:[text]}]});
  const page=messages=>({messages,files:[]});
  const first=mergeWindow(null,page([user('Check'),action('Inspecting'),assistant('Part')]));
  const next=[user('Check'),action('Testing'),assistant('Complete'),assistant('Result')];
  const merged=mergeWindow({...first,status:'working'},page(next));
  assert.deepEqual(merged.turns,mergeWindow(null,page(next)).turns);
  const done=mergeWindow({...merged,status:'working'},{...page([user('Check'),assistant('Done')]),status:'ready'});
  assert.deepEqual(done.turns.map(t=>t.text),['Check','Done']);
}
const turns=[user('Latest task'),assistant('Part')];
let session={id,title:link.title,project:link.project,revision:'a',messages:turns,status:'working',
  observedAt:123,config:{model:'Example'},files,canStop:true,hasDraft:true,draft:'DO NOT SAVE'};
let handler,store,allowed=true,remote=true,downloads=0,requests=0;
function boot() {
  store=desktopArchive(path);
  registerDesktop({node:'local',archive:store,route:(m,p,h)=>{handler=h;},
    json:(res,status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));},
    readBody:async req=>{let text='';for await(const part of req)text+=part;return text;},
    authorize:async()=>{if(!allowed)throw Error();},resolveDevice:id=>({id}),
    forward:async(node,path,{body})=>{
      requests++;
      if(!remote)throw Error('offline');
      if(body.action==='syncTimeline')return Response.json({device,history:{catalog:{title:'Report',created:1,updated:2},
        pages:1,events:[{key:eventId,kind:'progress',at:2,text:'Checking layout'}]}});
      if(body.action==='file'){
        downloads++;
        return new Response(body.file,{headers:{'content-type':'application/octet-stream',
          'content-length':String(body.file.length),'x-desktop-name':'Report.html'}});
      }
      const base={device,links:body.action==='unlink'?[]:[link]};
      if(body.action==='unlink' || body.action==='directory')return Response.json(base);
      if(body.ifRevision===session.revision)return Response.json({...base,unchanged:{id,status:session.status}});
      return Response.json({...base,session});
    }});
}
boot();
const server=createServer((req,res)=>handler(req,res));
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const call=(action,extra={})=>fetch('http://127.0.0.1:'+server.address().port+'/api/desktop/chatgpt',
  {method:'POST',body:JSON.stringify({action,device,id,handle,...extra})});
const read=async(fields={})=>(await call('read',fields)).json();
const open=async(fields={})=>(await call('directory',{savedHandle:handle,...fields})).json();
try {
  assert.equal((await open()).savedSession,undefined);
  const first=(await read()).session;
  assert.equal(first.messages.length,2);
  assert.equal(first.turnBase,0);
  assert.equal((await call('syncTimeline',{id:randomUUID()})).status,403);
  for(let i=0;i<2;i++)assert((await (await call('syncTimeline')).json()).synced);
  assert.equal((await call('timeline',{handle:'c'.repeat(32)})).status,403);
  const next={ifRevision:'a',archiveVersion:first.archiveVersion};
  assert((await read(next)).unchanged);
  assert(!(await read({...next,archiveVersion:'stale'})).unchanged);
  session={...session,revision:'b',status:'ready',canStop:false,messages:[turns[0],assistant('Part two')]};
  const latest=(await read()).session;
  assert.deepEqual(latest.messages.map(m=>m.text),['Latest task','Part two']);
  const slots=latest.files.map(f=>f.slot);
  const ref={device,id,handle,revision:'b',file:'file-0'};
  await assert.rejects(store.saveFile(ref,store.target(ref),'Report.html',100,[Buffer.from('partial')]),/Incomplete/);
  assert.equal(store.file(ref,slots[0]),undefined);
  assert.notEqual(...slots);
  for(const f of files) {
    const download=await call('file',{revision:'b',file:f.id});
    assert.equal(download.headers.get('x-desktop-saved'),'1');
    assert.equal(await download.text(),f.id);
  }
  assert.equal(await (await call('file',{revision:'b',file:'file-1'})).text(),'file-1');
  assert.equal(downloads,2);
  const tail=session;
  session={...session,revision:'c',latest:true,files:[],messages:[user('Same'),user('Same'),assistant('Older'),turns[0]]};
  assert.equal((await (await call('older',{historyPage:true})).json()).session.messages.length,4);
  session.canProbeEarlier=true;
  const older=(await read()).session;
  assert.equal(older.turnBase,-3);
  assert.equal(older.windowStart,0);
  assert.equal(older.historyComplete,false,'a missing loading row is not a history boundary');
  const boundary=(await (await call('older',{probe:true,revision:'c'})).json()).session;
  assert.equal(boundary.historyComplete,true);
  assert.notEqual(boundary.archiveVersion,older.archiveVersion,'even a stationary page updates the cache');
  session={...tail,revision:'d'};
  const merged=(await read()).session;
  assert.equal(merged.turnBase+merged.windowStart,first.turnBase);
  assert.equal(merged.historyComplete,true);
  assert.deepEqual(merged.messages.map(m=>m.text),['Same','Same','Older','Latest task','Part two']);
  assert(merged.files.every(f=>f.message===4 && f.saved));
  assert.deepEqual(merged.files.map(f=>f.slot),slots);
  assert.equal((await read()).session.messages.length,5);
  session={...tail,revision:'e',files:[],messages:[user('New request'),assistant('New answer')]};
  assert.equal((await read()).session.messages.length,7);
  store.close();boot();remote=false;
  const calls=requests;
  const saved=await open(),cached=saved.savedSession;
  const history=await (await call('timeline',{query:'CHECKING'})).json();
  assert.equal(history.catalog.title,'Report');
  assert.deepEqual(history.events.map(e=>e.text),['Checking layout']);
  assert.equal(cached.turnBase,-3);
  assert.equal(cached.historyComplete,true);
  assert.equal(cached.messages.length,7);
  assert.deepEqual(cached.messages[4].format,assistant('Part two').format);
  assert.equal(cached.canReply,false);assert.equal(cached.canStop,false);
  assert.equal(cached.config.model,'Example');
  assert.equal(cached.files.length,2);
  assert(!JSON.stringify(saved).includes('DO NOT SAVE'));
  const listing=await (await call('directory',{savedOnly:true})).json();
  assert(!listing.savedSession && listing.links.length===1 && !JSON.stringify(listing).includes('Latest task'));
  assert.equal((await open({device:'other',savedOnly:true})).savedSession,undefined);
  for(const [i,slot] of slots.entries()) {
    const response=await call('file',{savedFile:slot});
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    assert.equal(await response.text(),files[i].id);
    for(const override of [{handle:'a'.repeat(32)},{id:randomUUID()},{device:'other'}])
      assert.equal((await call('file',{savedFile:slot,...override})).status,404);
  }
  allowed=false;
  assert.equal((await call('file',{savedFile:slots[0]})).status,403);
  assert.equal((await call('directory',{savedHandle:handle})).status,403);
  assert.equal(requests,calls,'no Mac request to restore history or saved files');
  allowed=remote=true;
  // A pre-fix archive can contain a complete set of rows followed by loose
  // column/header copies. Restore offline and then merge a clean live window.
  const row=(tag,...values)=>({tag:'tr',children:values.map(value=>({tag,children:[value]}))});
  const head=row('th','Mode','Description'),body=row('td','Quiet','No sound');
  const clean={role:'assistant',text:'Mode\tDescription\nQuiet\tNo sound',format:[{tag:'table',children:[head,body]}]};
  const mirrors=[head.children[0],body.children[0],head.children[1],body.children[1],...head.children];
  const legacy={...clean,text:clean.text+'\nModeQuietDescriptionNo soundModeDescription',
    format:[{tag:'table',children:[head,body,...mirrors]}]};
  const db=new DatabaseSync(path);
  const old=JSON.parse(db.prepare('SELECT snapshot FROM chats').get().snapshot);
  Object.assign(old.turns.at(-1),legacy);
  db.prepare('UPDATE chats SET snapshot=?').run(JSON.stringify(old));
  db.close();
  remote=false;
  const repaired=(await open()).savedSession;
  assert.deepEqual(repaired.messages.at(-1),clean);
  assert.notEqual(repaired.archiveVersion,cached.archiveVersion);
  assert.equal((await open()).savedSession.archiveVersion,repaired.archiveVersion);
  assert.equal(requests,calls);
  remote=true;
  session={...session,revision:'fixed',messages:[user('New request'),clean]};
  const restored=(await read()).session;
  assert.equal(restored.messages.length,7);
  assert.deepEqual(restored.files.map(f=>f.slot),slots);
  session={...session,revision:'older-peer',messages:[user('New request'),legacy]};
  assert.deepEqual((await read()).session.messages,restored.messages);
  await call('unlink');
  assert.equal((await open()).savedSession,undefined);
  assert.equal((await call('file',{savedFile:slots[0]})).status,404);
  assert.throws(()=>store.record({device,action:'read'},{session,links:[link]}),/removed/);
  const check=new DatabaseSync(path,{readOnly:true});
  for(const table of ['chats','attachments','chunks','desktop_catalog','desktop_events'])assert.equal(check.prepare('SELECT count(*) AS n FROM '+table).get().n,0);
  check.close();
  console.log('Controller archive · verified pages, streaming, duplicate names, restart, offline restore, isolation and unlink passed');
} finally {
  server.close();store.close();await rm(folder,{recursive:true,force:true});
}
