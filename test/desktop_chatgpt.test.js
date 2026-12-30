import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withFileLease } from '../src/archive_lock.js';
import { collectDownload, consoleState, wakeDisplay } from '../src/desktop/access.js';
import { history } from '../web/desktop-history.js';
import { desktopIndex, desktopSessions } from '../src/desktop/sessions.js';
import { chatId, chatUrl, decode } from '../src/desktop/view.js';
import { registerDesktop } from '../src/desktop/routes.js';

const id=randomUUID(), url=chatUrl(id);
assert.equal(chatId(url),id);
assert.equal(chatId(url+'?origin=app'),id);
for (const invalid of ['file:///c/'+id,'http://chatgpt.com/c/'+id,url+'/extra',url+'%2f..',url.replace('.com','.com.fake'),
  'https://chatgpt.com@invalid.test/c/'+id,'https://chatgpt.com/../c/'+id,123,[],null])assert.equal(chatId(invalid),null);

// A dark display can carry a temporary lock flag. Never infer permission
// from power alone, or from a different login on the same machine.
const consoleInfo={uid:501,console:true,login:true,asleep:false};
const awake=consoleState(consoleInfo,501);
const sleeping=consoleState({...consoleInfo,asleep:true,locked:true},501);
const protectedScreen=consoleState({...consoleInfo,locked:true},501);
assert(!awake.locked);
assert.equal(consoleState({...consoleInfo,asleep:true},501).locked,false);
assert.throws(()=>consoleState({},501),e=>e.status===503);
let wakes=0;
const wake=async()=>{wakes++;};
const noWait=async()=>{};
for(const blocked of [protectedScreen,consoleState(consoleInfo,502),consoleState({...consoleInfo,console:false},501)]){
  assert((await wakeDisplay(blocked,async()=>awake,wake,noWait)).locked);
}
assert.equal(wakes,0);
const transition=[sleeping,protectedScreen,awake];
assert.deepEqual(await wakeDisplay(sleeping,async()=>transition.shift(),wake,noWait),awake);
assert.equal(wakes,1);
assert((await wakeDisplay(sleeping,async()=>protectedScreen,wake,noWait)).locked);
assert.equal(wakes,2);

// Only the shape of the Mac UI. Neither the fixture nor the test uses a live login.
const state={title:'Quarterly report',draft:'',menu:'',power:5,model:'6.3 Astra',thread:'one',working:false,
  turns:[['user','Build a report'],['assistant','Report ready']],fresh:false};
function shot() {
  const rows=[];
  const add=(parent,role,title,attrs={})=>rows.push({parent,AXRole:'AX'+role,AXTitle:title,...attrs})-1;
  const text=(p,value)=>add(p,'StaticText',null,{AXValue:value});
  const w=add(-1,'WebArea',state.fresh?'ChatGPT':state.title,{AXURL:'app://-/index.html',AXDOMClassList:'[--sidebar-navigation-header-height:3px]'});
  const nav=add(w,'Group',null,{AXSubrole:'AXLandmarkNavigation'});
  const project=add(nav,'Button','Lab');
  add(project,'Button','New chat in Lab');
  add(nav,'Button','New chat outside a project');
  add(nav,'Button',state.title,{AXDOMClassList:'sidebar-item data-[app-action-sidebar-thread-selected=true]:bg-secondary'});
  if (state.fresh) add(w,'PopUpButton','Change project: Lab');
  else {
    add(w,'PopUpButton',state.title,{AXDOMClassList:'text-conversation-title',AXDOMIdentifier:state.thread});
    const scroll=add(w,'Group','Conversation',{AXDOMClassList:'thread-scroll-container'});
    if(state.older)text(scroll,'Loading older messages…');
    for (const [role,body] of state.turns) {
      const label=role==='user'?'You said:':'ChatGPT said:';
      const h=add(scroll,'Heading',label,{AXDOMClassList:'sr-only'});
      text(h,label);
      text(scroll,body);
      if (role==='user') continue;
      // Adversarial transcript links and button text are never navigation.
      add(scroll,'Link','Other',{AXURL:chatUrl(randomUUID()),AXCurrent:'page'});
      add(scroll,'Button','Send');
      add(scroll,'Link','leak.html',{AXURL:'file:///etc/hosts'});
      add(scroll,'Button','Open preview of report.html');
      text(scroll,'report.html');
      add(scroll,'Button','Download file');
      add(scroll,'Button','Copy message');
    }
  }
  const c=add(w,'Group',null,{AXDOMClassList:'ComposerLayoutBody-abcd'});
  if(state.latest)add(c,'Button','Scroll to bottom');
  add(c,'TextArea','Work with Codex',{AXDOMClassList:'ProseMirror',AXValue:state.draft+'\n'});
  const m=add(c,'PopUpButton','Select ChatGPT model');
  text(m,state.model);text(m,'Pro');
  add(c,'Button',state.working?'Stop generating':'Send',{AXEnabled:!!state.draft || state.working});
  if (state.menu==='title')for(const name of ['Copy link','Remove from Lab','Delete','Share'])add(w,'MenuItem',name);
  if (state.menu==='picker') {
    add(w,'MenuItem','Select model');
    add(w,'MenuItem','Power');text(w,'Pro, '+state.power+' of 6. Consumes usage faster');
    add(w,'MenuItem','Fast',{AXValue:Number(!!state.fast)});
  }
  if (state.menu==='models')for(const name of ['GPT-6.1 Terra','GPT-6.2 Sol','Delete'])add(w,'MenuItem',name);
  return {pid:4,stamp:'current',rows};
}
// Rendered Electron turns split paragraphs at style boundaries.
{
  const rows=[];
  const add=(parent,role,attrs={})=>rows.push({parent,AXRole:'AX'+role,...attrs})-1;
  const text=(p,AXValue)=>add(p,'StaticText',{AXValue});
  const group=(p,AXDOMClassList,AXSubrole)=>add(p,'Group',{AXDOMClassList,AXSubrole});
  const thread=group(-1,'thread-scroll-container');
  const turn=t=>{const h=add(thread,'Heading',{AXTitle:t,AXDOMClassList:'sr-only'});text(h,t);};
  turn('You said:');text(thread,'Can you summarize the design review?');
  turn('ChatGPT said:');
  const h=add(thread,'Heading',{AXValue:2,AXDOMClassList:'Heading-abc'});text(h,'Design review');
  const p=group(thread,'Paragraph-abc markdown-prose-text');
  text(p,'Keep the ');text(group(p,'font-semibold','AXStrongStyleGroup'),'main navigation');text(p,' visible on small screens.');
  const l=add(thread,'List',{AXDOMClassList:'List-abc UnorderedList-abc'});
  for (const [b,t] of [['Typography','Use a larger section title.'],['Spacing','Leave room for the status badge.']]){
  const li=group(l,'ListItem-abc markdown-prose-text');add(li,'ListMarker',{AXValue:'• '});text(group(li,'font-semibold','AXStrongStyleGroup'),b);text(li,' — '+t);
  }
  const quote=add(thread,'Group',{AXRoleDescription:'blockquote'});text(group(quote,'Paragraph-abc'),'Check the result at 390 px before release.');
  const code=group(group(thread,'chatgpt-code-scrollport'),'font-mono whitespace-pre','AXCodeStyleGroup');
  text(code,'.toolbar {\n  display: flex;\n  gap: 12px;\n}');
  const tbl=add(thread,'Table');
  const matrix=[['Screen','Status'],['Mobile','Ready'],['Desktop','Review'],['Mobile','Ready']];
  const cell=(parent,value,i)=>text(add(parent,'Cell',i?{}:{AXRoleDescription:'column header'}),value);
  matrix.forEach((values,i)=>{
    const tr=add(tbl,'Row');
    values.forEach(value=>cell(tr,value,i));
  });
  // WebKit and Electron can expose the same cells again by column and by header.
  for(const index of [0,1]){
    const column=add(tbl,'Column');
    matrix.forEach((values,i)=>cell(column,values[index],i));
  }
  const headers=add(tbl,'Group');
  matrix[0].forEach(value=>cell(headers,value,0));
  const hidden=group(thread,'sr-only');
  text(hidden,'Hidden UI');
  const [question,answer]=decode({rows}).messages;
  assert.equal(question.text,'Can you summarize the design review?');
  assert(answer.text.includes('Keep the main navigation visible'));
  assert(answer.text.includes('  gap: 12px;'));
  assert(answer.text.endsWith(matrix.map(row=>row.join('\t')).join('\n')));
  assert.deepEqual(answer.format.at(-1).children.map(r=>[r.tag,r.children.length]),matrix.map(()=>['tr',2]));
  assert.deepEqual(answer.format.at(-1).children[0].children.map(c=>c.tag),['th','th']);
  assert(!answer.text.includes('Hidden UI'));
  assert.deepEqual(answer.format.map(n=>n.tag),['h2','p','ul','blockquote','pre','table']);
  assert.equal(answer.format[1].children[1].tag,'strong');
  assert.equal(answer.format[2].children.length,2);
  assert.equal(answer.format[4].children[0].tag,'code');
  const page=await history({id},async()=>({session:{id,url,status:'ready',messages:[question,answer],files:[]}}));
  assert.deepEqual(page.messages[1].format,answer.format);
}
const events=[];
let copied=url;
const db=new DatabaseSync(':memory:');
// Upgrade only verified legacy links, keep generated IDs across restart.
const legacy=new DatabaseSync(':memory:');
legacy.exec("CREATE TABLE links (id TEXT PRIMARY KEY,title TEXT NOT NULL,seen INTEGER,state TEXT,identity TEXT,project TEXT)");
const insertLegacy=legacy.prepare('INSERT INTO links(id,title,seen) VALUES(?,?,?)');
insertLegacy.run(randomUUID(),'Unverified',null);
insertLegacy.run(randomUUID(),'Verified',1234);
const upgraded=desktopIndex(legacy);
const directory=await desktopSessions({index:upgraded})({action:'directory'});
assert.deepEqual(directory.links.map(l=>l.title),['Verified']);
assert.equal(desktopIndex(legacy).list()[0].handle,directory.links[0].handle);
legacy.close();

// A wake, history scan or file download can own the Mac for seconds.
// A second process must still see committed links without taking that lease.
const home=await mkdtemp(join(tmpdir(),'desktop-directory-'));
try {
  const cli=fileURLToPath(new URL('../bin/chatgpt-desktop.mjs',import.meta.url));
  const readLinks=()=>JSON.parse(execFileSync(process.execPath,[cli],{
    input:JSON.stringify({action:'directory'}),timeout:8000,
    env:{...process.env,AIOS_DATA:home,AIOS_ENV_FILE:join(home,'absent.env')},
  }));
  const dir=join(home,'desktop'),file=join(dir,'chatgpt.db');
  assert.deepEqual(readLinks(),{registered:false,links:[]});
  assert(!existsSync(dir),'an unused Mac stays untouched');
  await mkdir(dir);
  const owner=new DatabaseSync(file);
  try {
    owner.exec('CREATE TABLE links (id TEXT PRIMARY KEY,title TEXT NOT NULL,seen INTEGER,state TEXT,identity TEXT,project TEXT)');
    const add=owner.prepare('INSERT INTO links(id,title,seen) VALUES(?,?,?)');
    add.run(id,'Linked',1234);
    add.run(randomUUID(),'Unverified',null);
    const before=readLinks(); // First access migrates the legacy index under the lease.
    assert.equal(before.registered,true);
    assert.deepEqual(before.links.map(l=>l.title),['Linked']);
    assert.match(before.links[0].handle,/^[0-9a-f]{32}$/);
    await withFileLease(join(dir,'chatgpt.lock'),()=>Error('unexpected owner'),async()=>{
      owner.exec("BEGIN IMMEDIATE; UPDATE managed SET alias='Uncommitted'");
      assert.deepEqual(readLinks(),before);
      owner.exec('ROLLBACK');
    });
    desktopIndex(owner).remove(id);
    assert.deepEqual(readLinks(),{registered:false,links:[]});
  } finally {owner.close();}
} finally {await rm(home,{recursive:true,force:true});}

const index=desktopIndex(db);
const run=async req=>{
  if(req.op==='inspect')return shot();
  assert.equal(req.stamp,'current');
  assert.equal(req.pid,4);
  const n=shot().rows[req.index], label=n.AXTitle;
  events.push(label);
  if(req.op==='type')state.draft=req.text;
  else if(req.op==='dismiss'){ if(!state.escapeIgnored)state.menu=''; }
  else if(req.op==='older'){
    assert.equal(n.AXRole,'AXHeading');
    if(state.virtualPages)state.turns=state.virtualPages.shift() || state.turns;
    else state.turns=[['user','Earlier prompt']];
    state.latest=true;state.older=false;
  }
  else if(label==='Scroll to bottom'){state.turns=[['user','Build a report'],['assistant','Report ready']];state.latest=false;}
  else if(req.op==='more')state.power++;
  else if(label==='Fast')state.fast=!state.fast;
  else if(label===state.title)state.menu='title';
  else if(label==='Copy link'){
    if(state.moving){state.moving=false;throw Object.assign(Error('Tree changed'),{reason:'changed'});}
    state.menu='';
  }
  else if(label==='Select ChatGPT model')state.menu='picker';
  else if(label==='Select model')state.menu='models';
  else if(label==='GPT-6.2 Sol'){state.model='6.2 Sol';state.menu='';}
  else if(label==='New chat in Lab'){state.fresh=true;state.turns=[];}
  else if(label==='Send'){
    assert(state.draft);
    state.turns.push(['user',state.draft]);
    if(state.slide)state.turns.shift();
    state.draft='';state.working=true;state.fresh=false;
  } else if(label==='Stop generating')state.working=false;
  else assert.equal(label,'Download file');
  return {ok:true};
};
const submit=desktopSessions({index,run,copy:async click=>{await click();return copied;},
  sleep:async()=>{},download:async (name,click)=>{await click();return {name,bytes:Buffer.from('test')};}});
const call=(action,data={})=>submit({action,id,requestId:randomUUID(),...data});
assert.equal(decode(shot()).active,null);
assert.deepEqual(await call('directory'),{registered:false,links:[]});
const inspectPower=desktopSessions({index,check:async (action,options)=>options});
assert.equal((await inspectPower({action:'health',wake:true})).health.wake,false);
assert.equal((await call('register')).registered,true);
assert.equal((await inspectPower({action:'health',wake:true})).health.wake,true);
assert.equal((await inspectPower({action:'health',wake:true,lockCheck:true})).health.wake,false);
assert.deepEqual(await call('directory'),{registered:true,links:[]});
await assert.rejects(call('open',{id:'current',currentTitle:'Switched conversation'}),/changed/);
assert.equal(events.length,0);
await assert.rejects(call('import',{url:'http://localhost/private'}),/Choose a conversation/);
await assert.rejects(call('import',{url:chatUrl(randomUUID())}),/does not match/);
assert.equal(index.list().length,0);
assert.equal((await call('list')).chats,undefined);
assert.equal((await call('list',{candidates:true})).chats.length,1);
assert.equal((await call('read')).away,true);
await call('link',{url});
assert.equal((await call('directory')).links.length,0);
state.menu='title';
await assert.rejects(call('open'),/Close the open/);
state.menu='';
await assert.rejects(call('open',{id:randomUUID()}),/does not match/);
state.moving=true;
const open=await call('open');
assert.equal((await call('import',{url})).session.id,id);
const saved=await call('directory');
assert.equal(saved.links.length,1);
assert.equal(saved.links[0].id,id);
assert(!JSON.stringify(saved).includes('identity') && !JSON.stringify(saved).includes('Build a report'));
assert(!open.chats && !open.currentTitle && !open.projects);
const handle=saved.links[0].handle;
assert.match(handle,/^[a-f0-9]{32}$/);
assert.equal((await call('import',{url})).links[0].handle,handle);
await assert.rejects(call('rename',{handle:'incorrect',title:'x'}),/changed/);
assert.equal((await call('rename',{handle,title:'Report'})).links[0].alias,'Report');
assert.equal((await call('park',{handle})).links[0].parked,1);
assert.equal((await call('read',{handle})).away,true);
await assert.rejects(call('reply',{handle,revision:open.session.revision,text:'Parked'}),/changed/);
assert.equal((await call('resume',{handle})).links[0].parked,0);
assert.equal((await call('read',{handle})).links[0].alias,'Report');
assert.equal(open.session.id,id);assert.equal(open.session.project,'Lab');
assert.equal(open.session.messages.length,2);assert.equal(open.session.files.length,1);
assert.deepEqual(open.session.config,{model:'6.3 Astra',effort:'Pro'});
assert.equal(open.session.canReply,true);
assert(!JSON.stringify(open.links).includes('Build a report'));
assert(!JSON.stringify(open).includes('AXDOM'));
const before=events.length;
const {revision}=open.session;
assert.equal((await call('read')).session.revision,revision);
const unchanged=await call('read',{handle,ifRevision:revision});
assert.equal(unchanged.unchanged.id,id);
assert.equal(unchanged.unchanged.canReply,true);
assert(!unchanged.session && !JSON.stringify(unchanged).includes('Build a report'));
assert((await call('read',{handle,ifRevision:revision,historyPage:true})).session.messages.length);
state.thread='another';
assert.equal((await call('read')).away,true);
await assert.rejects(call('recheck',{header:open.session.header}),/changed/);
await assert.rejects(call('reply',{text:'oops',revision}),/changed/);
state.thread='one';
state.draft='  ';
await assert.rejects(call('reply',{text:'oops',revision:(await call('read')).session.revision}),/existing draft/);
state.draft='';
await assert.rejects(call('reply',{text:'oops',revision:'stale'}),/changed/);
assert.equal(events.length,before);
const storedTurns=state.turns;
state.turns=[['user','Different page']];
assert.equal((await call('read')).away,true);
copied=chatUrl(randomUUID());
await assert.rejects(call('recheck',{header:open.session.header}),/does not match/);
assert.equal((await call('read')).away,true);
copied=url;
assert.equal((await call('recheck',{header:open.session.header})).session.id,id);
state.turns=storedTurns;
assert.equal((await call('recheck',{header:open.session.header})).session.revision,revision);
const file=await call('file',{revision,file:open.session.files[0].id});
assert.equal(file.name,'report.html');assert.equal(file.bytes.toString(),'test');
await assert.rejects(call('file',{revision,file:'../../bad'}),/download control/);
const choices=await call('options',{revision,setting:'model'});
assert.deepEqual(choices.options,['GPT-6.1 Terra','GPT-6.2 Sol']);
assert.notEqual(choices.session.revision,revision);
await assert.rejects(call('configure',{revision,setting:'model',value:'GPT-6.2 Sol'}),/changed/);
await assert.rejects(call('configure',{revision:choices.session.revision,setting:'model',value:'Delete'}),/visible option/);
await assert.rejects(call('configure',{revision:choices.session.revision,setting:'effort',value:'GPT-6.2 Sol'}),/visible option/);
const changed=await call('configure',{revision:choices.session.revision,setting:'model',value:'GPT-6.2 Sol'});
assert.equal(changed.session.config.model,'6.2 Sol');
const opts=await call('options',{revision:changed.session.revision,setting:'effort'});
assert.deepEqual(opts.power,{level:5,max:6});
state.power=4;
await assert.rejects(call('configure',{revision:opts.session.revision,setting:'effort',value:'More power'}),/changed/);
state.power=5;
const more=await call('configure',{revision:opts.session.revision,setting:'effort',value:'More power'});
assert.equal(state.power,6);
const fast=await call('options',{revision:more.session.revision,setting:'effort'});
assert.deepEqual(fast.options,['Less power','Turn Fast on']);
state.escapeIgnored=true;
await call('configure',{revision:fast.session.revision,setting:'effort',value:'Turn Fast on'});
assert.equal(state.fast,true);
assert.equal(state.menu,'');
state.escapeIgnored=false;
state.older=true;
const prior=await call('older',{revision:(await call('read')).session.revision});
assert.equal(prior.session.messages.length,1);
assert.equal(prior.session.latest,true);
assert.equal(prior.session.canReply,false);
await assert.rejects(call('reply',{revision:prior.session.revision,text:'oops'}),/latest/);
const recent=await call('latest',{revision:prior.session.revision});
assert.equal(recent.session.messages.length,2);
assert.equal(recent.session.latest,false);
state.older=true;
const walk=await history({id},submit);
assert.equal(walk.pages,2);
assert.equal(walk.messages.length,3);
assert.equal(walk.gaps,1);
assert.equal(walk.atLatest,true);
assert.equal(walk.fileCount,1);
// The Mac can discard its loading placeholder once the thread is cached.
// Reading stays passive. Only a scan bound to the verified header can probe
// earlier headings, and an unchanged page stops it without repeating files.
const snapshot=await call('read');
assert.equal(snapshot.session.older,false);
assert.equal(snapshot.session.canProbeEarlier,true);
const seenEvents=events.length;
const probe={probe:true,revision:snapshot.session.revision};
await assert.rejects(call('older',probe),/No older messages/);
await assert.rejects(call('older',{...probe,header:'wrong'}),/No older messages/);
assert.equal(events.length,seenEvents);
state.virtualPages=[[['user','First'],['assistant','First file'],...state.turns]];
const virtual=await history({id},submit);
assert.equal(virtual.pages,2);
assert.equal(virtual.messages.length,4);
assert.equal(virtual.fileCount,2);
assert.equal(virtual.gaps,0);
assert.equal(virtual.atLatest,true);
assert.equal(virtual.reason,undefined);
assert.equal(events.slice(seenEvents).filter(x=>x==='You said:').length,2);
assert.equal(state.latest,false);
delete state.virtualPages;
const pages=[['B','C','D'],['A','B','C']];
let page=0;
const historyResult=await history({id},async ({action})=>{
  if(action==='older')page++;
  if(action==='latest')page=0;
  return {session:{id,url,status:'ready',latest:!!page,older:!page,
    messages:pages[page].map(text=>({text,role:'assistant'})),
    files:pages[page].map((_,message)=>({message,name:'report.html',downloadable:true}))}};
});
assert.equal(historyResult.fileCount,4);
assert.equal(historyResult.gaps,0);
assert.equal(page,0);
assert.deepEqual(historyResult.messages.map(m=>m.text),['A','B','C','D']);
const request={revision:recent.session.revision,text:'One more',requestId:randomUUID()};
const sent=await call('reply',request);
assert.equal(sent.session.status,'working');assert.equal(sent.session.canReply,false);
await assert.rejects(call('reply',request),/Already attempted/);
assert.equal(events.filter(n=>n==='Send').length,1);
const stopped=await call('stop',{revision:sent.session.revision});
assert.equal(stopped.session.status,'ready');
// The Mac keeps the last three prompts visible as it streams the fourth.
state.turns.push(['user','Third']);
const three=await call('read');
state.slide=true;
const fourth=await call('reply',{revision:three.session.revision,text:'Fourth'});
assert.equal(fourth.session.messages.at(-1).text,'Fourth');
assert.equal(fourth.session.status,'working');
assert.equal(events.filter(n=>n==='Send').length,2);
await call('stop',{revision:fourth.session.revision});
state.slide=false;
state.turns=[['user','Third'],['user','Fourth'],['user','Fifth']];
assert.equal((await call('read')).session.canReply,true);
state.turns=[['user','Unrelated'],['user','Fifth'],['user','Sixth']];
assert.equal((await call('read')).away,true);
const projectId=(await call('list')).projects[0].id;
const previous=await call('new',{project:projectId});
const draft=await call('new',{project:projectId});
assert.notEqual(previous.session.id,draft.session.id);
assert.equal((await call('list')).blank,draft.session.id);
assert.equal((await call('read',{id:previous.session.id})).away,true);
await assert.rejects(call('reply',{id:previous.session.id,revision:previous.session.revision,text:'Stale tab'}),/changed/);
assert.match(draft.session.id,/^draft-/);
assert.equal(draft.session.project,'Lab');
copied=chatUrl(randomUUID());state.title='Different';state.thread='new';
const created=await call('reply',{id:draft.session.id,text:'First message',revision:draft.session.revision});
assert.equal(created.session.url,copied);
assert.equal(created.links.length,3);
assert.equal(created.links.find(l=>l.id===created.session.id).handle,draft.links.find(l=>l.id===draft.session.id).handle);
assert(!created.links.some(l=>l.id===draft.session.id));
assert.equal((await call('list')).blank,undefined);
await call('stop',{id:created.session.id,revision:created.session.revision});
const old=previous.links.find(l=>l.id===previous.session.id);
assert.equal((await call('open',{id:old.id,handle:old.handle})).session.id,old.id);
await call('unlink',{id:old.id,handle:old.handle});
await assert.rejects(call('open',{id:old.id,handle:old.handle}),/changed/);
assert.equal((await call('unlink',{handle})).links.length,1);
await assert.rejects(call('open',{handle}),/changed/);
assert.equal(events.filter(n=>n==='Send').length,3);
assert(!events.includes('Delete') && !events.includes('Share'));
db.close();

// macOS can supply /var or /tmp aliases. The valid download fixture must
// use its physical directory. A symlink supplied as a folder must still fail.
const folder=await realpath(await mkdtemp(join(tmpdir(),'desktop-files-')));
try {
  let clicks=0;
  const click=async()=>{clicks++;await writeFile(join(folder,'a.txt'),'downloaded');};
  await assert.rejects(collectDownload('../a.txt',click,folder),/Cannot verify/);
  const alias=join(folder,'alias');
  await symlink(folder,alias,'dir');
  await assert.rejects(collectDownload('a.txt',click,alias),/Cannot verify/);
  const file=await collectDownload('a.txt',click,folder);
  assert.equal(file.bytes.toString(),'downloaded');
  await assert.rejects(collectDownload('a.txt',click,folder),/already/);
  await symlink('a.txt',join(folder,'b.txt'));
  await assert.rejects(collectDownload('b.txt',click,folder),/already/);
  assert.equal(clicks,1);
} finally {await rm(folder,{recursive:true,force:true});}

let localCount=0, workerCount=0;
async function routeCase(node,authorized,device='local') {
  let handler,status;
  registerDesktop({node,route:(method,path,fn)=>{assert.equal(method,'POST');assert.equal(path,'/api/desktop/chatgpt');handler=fn;},
    workerAuthorized:async()=>authorized,authorize:async()=>{if(!authorized)throw Error();},
    readBody:async()=>Buffer.from(JSON.stringify({device,action:'list'})),
    local:async()=>{localCount++;return {};},resolveDevice:id=>({id}),
    forward:async (n,p,opts)=>{workerCount++;assert.equal(opts.body.device,n.id);return Response.json({device:n.id});},
    json:(res,code)=>{status=code;}});
  await handler({},{});
  return status;
}
assert.equal(await routeCase('local',false),403);
assert.equal(await routeCase('mac',false,'mac'),403);
assert.equal(await routeCase('mac',true,'wrong'),400);
assert.equal(localCount+workerCount,0);
assert.equal(await routeCase('local',true,'mac'),200);
assert.equal(await routeCase('mac',true,'mac'),200);
assert.equal(localCount,1);assert.equal(workerCount,1);
console.log('ChatGPT desktop · identity, transcript, model, power, draft, replay, status, project, downloads and operator boundary passed');

// Only named ChatGPT activity containers expose buttons. Preserve the old
// archive text even when the same reply now has a richer presentation.
{
  const rows=[];
  const add=(parent,AXRole,AXTitle='',AXDOMClassList='')=>rows.push({parent,AXRole,AXTitle,AXDOMClassList})-1;
  const thread=add(-1,'AXGroup','','thread-scroll-container');
  add(thread,'AXHeading','You said:','sr-only');
  add(thread,'AXStaticText','Ran 18 commands');
  add(thread,'AXHeading','ChatGPT said:','sr-only');
  add(add(thread,'AXGroup','','markdown-prose-text'),'AXStaticText','Summary');
  const tool=add(thread,'AXGroup','','relative chatgpt-dil-tool-group');
  add(add(tool,'AXButton','\u2068Ran\u2069 18 commands'),'AXStaticText','Ran 18 commands');
  add(thread,'AXButton','Share');
  const browser=add(thread,'AXGroup','','group/browser-card card-abc');
  add(browser,'AXStaticText','Checking layout');
  add(browser,'AXStaticText','Using the in-app browser');
  add(add(browser,'AXGroup','','sr-only'),'AXStaticText','In progress');
  add(browser,'AXImage','Browser screenshot');
  add(thread,'AXHeading','ChatGPT said:','sr-only');
  add(add(thread,'AXGroup','','chatgpt-dil-tool-group'),'AXButton','Ran 2 commands');
  const {messages}=decode({rows});
  assert.deepEqual(messages[0],{role:'user',text:'Ran 18 commands'});
  assert.equal(messages[1].text,'Summary\nChecking layout\nUsing the in-app browser');
  assert.deepEqual(messages[1].format,[{tag:'p',children:['Summary']},{tag:'tool',children:['Ran 18 commands']},
    {tag:'browser',children:['Checking layout','Using the in-app browser']}]);
  assert.equal(messages[2].text,'Ran 2 commands');
}
