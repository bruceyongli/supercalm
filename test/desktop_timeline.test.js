import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { brotliCompressSync } from 'node:zlib';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chatHistory } from '../src/desktop/chatgpt-cache.js';
import { desktopArchive } from '../src/desktop/archive.js';

const home=await realpath(await mkdtemp(join(tmpdir(),'desktop-history-')));
const id=randomUUID(),other=randomUUID(),handle='a'.repeat(32),device='mac';
const archive=desktopArchive(':memory:');
try{
  const root=join(home,'Library/Caches/Codex/Default/Cache/Cache_Data');
  await mkdir(root,{recursive:true});
  await mkdir(join(home,'.codex/sqlite'),{recursive:true});
  const db=new DatabaseSync(join(home,'.codex/sqlite/codex.db'));
  db.exec('CREATE TABLE local_thread_catalog(thread_id,display_title,source_created_at,source_updated_at,project_id,source_kind,missing_candidate)');
  db.prepare('INSERT INTO local_thread_catalog VALUES(?,?,?,?,?,?,?)').run(id,'Example',100,200,'project','chatgpt',0);
  db.close();
  const target='https://chatgpt.com/backend-api/conversations/'+id;
  const meta={can_save:true,open_thread_summary:true,is_thinking_preamble_message:true};
  const message=(text,extra={})=>({id:randomUUID(),author:{role:'assistant',name:null},content:{content_type:'text',parts:[text]},
    status:'finished_successfully',recipient:'all',channel:'commentary',create_time:120,metadata:meta,...extra});
  const progress=message('Inspecting');
  let seq=0;
  async function cache(url,messages,extra={}){
    const header=Buffer.alloc(24),key=Buffer.from('partition '+url);
    header.write('305c72a71b6dfbfc','hex');header.writeUInt32LE(5,8);header.writeUInt32LE(key.length,12);
    const data=brotliCompressSync(JSON.stringify({messages,page_info:{},...extra}));
    const path=join(root,String(++seq).padStart(16,'0')+'_0');
    await writeFile(path,Buffer.concat([header,key,data,Buffer.from('d8410d97456ffaf4','hex')]));
    return path;
  }
  await cache(target,[progress,message('::browser-complete{title="Checked layout"}'),message('Done',{channel:'final'}),
    message('Question',{author:{role:'user'},channel:null}),message('excluded',{channel:'analysis'}),
    message('excluded',{recipient:'tool'}),message('excluded',{status:'in_progress'}),
    message('excluded',{metadata:{...meta,is_visually_hidden_from_conversation:true}})],{conversation_id:id});
  await cache(target+'/messages?cursor=abc',[progress]);
  await cache(target,[message('wrong owner')],{conversation_id:other});
  await cache(target+'/messages',[message('temporary')],{is_temporary_chat:true});
  await cache(target.replace('chatgpt.com','example.com')+'/messages',[message('wrong origin')]);
  await cache(target+'1/messages',[message('wrong conversation')]);
  await symlink(await cache(target+'/messages',[progress]),join(root,'aaaaaaaaaaaaaaaa_0'));
  assert.equal(await chatHistory(other,null,home),undefined);
  const result=await chatHistory(id,null,home);
  assert.equal(result.pages,3);
  assert.deepEqual(result.events.map(e=>e.text).sort(),['Checked layout','Done','Inspecting','Question']);
  assert.deepEqual(await chatHistory(id,200000,home),{unchanged:true});
  const request={device,id,handle,action:'read'};
  const capture=(revision,text,status='working')=>archive.record(request,{links:[{handle,id,seen:1}],
    session:{id,revision,status,observedAt:300000,files:[],messages:[{role:'user',text:'Question'},
      {role:'assistant',text,format:[{tag:'browser',children:[text]}]}]}});
  capture('a','First');capture('b','First');capture('c','Second');capture('d','Finished','ready');
  archive.timeline.sync(request,result);
  archive.timeline.sync(request,result);
  assert.equal(archive.timeline.page(request).events.length,7);
  assert.equal(archive.timeline.page({...request,query:'first'}).events[0].observed,1);
  assert.throws(()=>archive.timeline.page({...request,id:other}));
  archive.record({...request,action:'unlink'},{links:[]});
  assert.throws(()=>archive.timeline.sync(request,result));
  console.log('Desktop timeline · scoped catalog, cache, visible messages, deduplication, observations and unlink passed');
}finally{archive.close();await rm(home,{recursive:true,force:true});}
