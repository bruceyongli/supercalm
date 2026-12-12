import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { createCodexSettingsQueue } from '../src/codex_settings_queue.js';
import { modelCommand, settingsFrame } from '../src/codex_live_settings.js';

const db=new DatabaseSync(':memory:');
db.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY); INSERT INTO sessions VALUES ('s_a')");
const s={id:'s_a',tmux:'pane',status:'working'};
let key='%1|1|1|codex', draft='',busy=true, active='high', entered=0;
const commits=[];
const target=effort=>({model:'gpt-6.2-astra',effort});
const screen=()=>['• Model changed to gpt-6.2-astra medium for this session only',
  busy?'• Working (esc to interrupt)':'','› '+(draft||'Ask Codex to do anything'),'','  GPT-6.2-Astra '+active+' · /repo'].join('\n');
const make=()=>createCodexSettingsQueue({db,session:()=>s,identify:async()=>({key,target:'%1'}),
  screen,type:async (_pane,text)=>{draft=text;},enter:async()=>{entered++; active=draft.split('=').at(-1); draft='';},
  revision:()=>0,available:()=>true,commit:(sid,target)=>commits.push(target),changed:()=>{}});
const until=async fn=>{for(let i=0;i<100;i++){if(fn())return;await delay(10);}assert.fail('receipt timed out');};
assert.equal(settingsFrame(screen()).ready,false);
assert.equal(settingsFrame('› Ask Codex to do anything\n\n GPT-6.2-Sol default · /repo').ready,true);
assert.throws(()=>modelCommand({model:'gpt-6\n/quit',effort:'high'}));
let q=make();
assert.equal(await q.request(s,target('medium')),'queued');
assert.equal(await q.request(s,target('xhigh')),'queued','last explicit selection wins');
q=make(); // service reboot before dispatch: recover this exact intent
busy=false; draft='my text'; q.tick(); await delay(30);
assert.equal(draft,'my text');assert.equal(entered,0);
draft=''; q.tick();q.tick();await until(()=>commits.length===1);
assert.deepEqual(commits,[target('xhigh')]);assert.equal(entered,1);assert.equal(q.get(s.id),null);
busy=true; await q.request(s,target('medium')); key='%7|2|1|codex';q.tick();
await until(()=>q.get(s.id)?.state==='failed');assert.equal(entered,1);
await q.cancel(s);assert.equal(q.get(s.id),null);
// An explicitly rejected selection is stable across polling/restart. Reopen
// requires a second user action, the exact selection, idle input and original pane.
db.prepare('INSERT INTO codex_settings_intents VALUES (?,?,?,?,?,?)').run(s.id,key,'gpt-6.3-astra','xhigh','unavailable','Rejected by this CLI');
q=make(); q.tick(); await delay(15); assert.equal(entered,1);
const wanted={model:'gpt-6.3-astra',effort:'xhigh'};
const no=()=>assert.fail('must not replace the live terminal');
await assert.rejects(q.reopen(s,target('medium'),no),/selection/);
await assert.rejects(q.reopen(s,wanted,no),/busy/);
busy=false; draft='keep my text'; await assert.rejects(q.reopen(s,wanted,no),/draft/);
draft='';
await assert.rejects(q.reopen(s,wanted,async(_patch,guard)=>{draft='new draft';await guard();}),/draft/);
assert.equal(q.get(s.id).state,'unavailable');
draft='';
assert.equal(await q.reopen(s,wanted,async(patch,guard)=>{assert.deepEqual(patch,wanted);await guard();return 'ok';}),'ok');
assert.equal(q.get(s.id),null);
// Crash after typing, before receiving a native receipt: read only, no replay,
// even though earlier transcript text contains the exact requested settings.
busy=true; await q.request(s,target('medium'));
db.prepare("UPDATE codex_settings_intents SET state='sending' WHERE sid=?").run(s.id);
q=make();busy=false;q.tick();await until(()=>q.get(s.id)?.state==='failed');
assert.equal(entered,1);assert.equal(commits.length,1);
await q.cancel(s); db.close();
console.log('PASS durable native settings: busy/draft, last selection, exact terminal generation, crash after send does not replay');
