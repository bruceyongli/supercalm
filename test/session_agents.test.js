import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';

const exec = promisify(execFile);
const scratch = mkdtempSync(join(tmpdir(), 'aios-change-delivery-'));
const socket = `aios-change-${process.pid}`;
const wrapper = join(scratch, 'tmux.sh');
const realTmux = (await exec('which', ['tmux'])).stdout.trim();
const shellQuote = value => `'${String(value).replace(/'/g, "'\\''")}'`;
// Exec the real binary directly. A Node + spawnSync wrapper on every capture
// adds scheduling overhead to the production five-second confirmation window.
const fixture=fileURLToPath(new URL('./fixtures/submit_agent_tui.mjs',import.meta.url));
const trace=join(scratch,'accepted');
process.env.CLAUDE_CONFIG_DIR=join(scratch,'claude');
writeFileSync(wrapper, `#!/bin/sh
# Route every launch to a local TUI fixture, never execute the actual CLI.
if [ "$1" = send-keys ] && [ "$4" = -l ]; then
  case "$6" in ". "*)
    script=${shellQuote(join(scratch,'data/launch'))}/"$3".sh
    if grep -q "'claude'" "$script"; then family=claude; else family=codex; fi
    if [ -f ${shellQuote(join(scratch,'fail'))} ]; then exit 7; fi
    set -- send-keys -t "$3" -l -- "exec ${shellQuote(process.execPath)} ${shellQuote(fixture)} ${shellQuote(trace)} ok $family"
  esac
fi
TMUX='' exec ${shellQuote(realTmux)} -L ${shellQuote(socket)} "$@"\n`, { mode: 0o755 });
const probe = createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
process.env.AIOS_DATA = join(scratch, 'data');
process.env.AIOS_ENV_FILE = join(scratch, 'absent.env');
// Background classification is unrelated to transport; never let private TUI fixtures call the fleet.
process.env.AIOS_EXECUTION_MODEL_URL = 'http://127.0.0.1:1/model';
process.env.AIOS_EXECUTION_CATALOG_URL = 'http://127.0.0.1:1/models';
process.env.AIOS_TMUX = wrapper;
process.env.AIOS_HOST = '127.0.0.1';
process.env.AIOS_PORT = String(port);
process.env.AIOS_SUBMIT_DELAY = '30';
process.env.AIOS_CODEX_SESSIONS_DIR = join(scratch, 'codex');
process.env.AIOS_CODEX_HISTORY_FILE = join(scratch, 'codex-history.jsonl');
writeFileSync(process.env.AIOS_CODEX_HISTORY_FILE, '');
mkdirSync(process.env.AIOS_CODEX_SESSIONS_DIR);
delete process.env.AIOS_NO_LISTEN;

let store;
let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  spawnSync(realTmux, ['-L', socket, 'kill-server'], { stdio: 'ignore', timeout: 3000 });
  try { store?.db.close(); } catch {}
  rmSync(scratch, { recursive: true, force: true });
}
// The parallel runner terminates siblings when a different suite fails. Private daemons and fixtures
// must also disappear on that path, not just on an ordinary pass or assertion failure.
process.once('exit', cleanup);
process.once('SIGTERM', () => { cleanup(); process.exit(143); });
process.once('SIGINT', () => { cleanup(); process.exit(130); });
try {
  const { featureReady } = await import('../src/server.js');
  await featureReady;
  store = await import('../src/store.js');
  const {randomUUID}=await import('node:crypto');
  const {agentManifest}=await import('../src/session_agents.js');
  const sid='s_handoff',project=store.createProject({id:'p_agents',name:'Fixture',path:scratch});
  const native=randomUUID(), original=join(process.env.AIOS_CODEX_SESSIONS_DIR,'rollout-2026-01-01T00-00-00-'+native+'.jsonl');
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const line=(type,payload)=>JSON.stringify({type,timestamp:new Date().toISOString(),payload})+'\n';
  writeFileSync(original,line('session_meta',{id:native,cwd:scratch})+line('event_msg',{type:'user_message',message:'Original request'}));
  await exec(wrapper,['new-session','-d','-s',sid,'-c',scratch,process.execPath,fixture,trace,'ok','codex']);
  const source=store.createSession({id:sid,title:'Stable identity',project_id:project.id,tool:'codex',tmux:sid,status:'working',autonomy:'ask'});
  store.updateSession(sid,{codex_uuid:native});
  await exec(wrapper,['new-session','-d','-s','child','-c',scratch,process.execPath,fixture,join(scratch,'child-trace'),'ok','claude']);
  const childPid=async()=> (await exec(wrapper,['display-message','-p','-t','child','#{pane_pid}'])).stdout.trim();
  const beforePid=await childPid();
  store.createSession({id:'s_child',parent_session_id:sid,tmux:'child',project_id:project.id,tool:'claude',status:'working'});
  store.addMessage(sid,'in','text','Original request');
  store.addMessage('s_child','in','text','Original secret');
  writeFileSync(join(scratch,'draft.txt'),'keep');
  const url='http://127.0.0.1:'+port+'/api/session/'+sid+'/';
  const get=async path=> (await fetch(url+path)).json();
  async function post(body,path='agent-change',code=202) {
    const response=await fetch(url+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    assert.equal(response.status,code,JSON.stringify(result));
    return result;
  }
  const state=()=>get('agent-change');
  async function until(condition) {
    let r;
    for (let i=0;i<180;i++) {
      r=await state();
      if (condition(r)) return r;
      if (r.change?.state==='failed') throw Error(JSON.stringify(r));
      await pause(100);
    }
    throw Error('Timed out '+JSON.stringify(r));
  }
  const done=()=>until(r=>!r.change);
  const change=(tool,mode='fresh')=>({from:store.getSession(sid).tool,since:store.getSession(sid).agent_since,tool,mode});
  assert.equal((await get('agent-history?q=Original')).messages.length,1);
  const request=change('claude');
  await post(request);
  await post(request,'agent-change',409);
  assert.equal((await state()).change.state,'waiting');
  await post({cancel:true});
  assert.equal((await state()).change,null);
  store.updateSession(sid,{status:'waiting'});
  await pause(300);
  writeFileSync(join(scratch,'fail'),'1');
  await post(request);
  await until(r=>r.change?.state==='failed');
  assert.equal(store.getSession(sid).tmux,sid);
  await exec(wrapper,['has-session','-t',sid]);
  rmSync(join(scratch,'fail'));
  await post(request);
  await until(r=>r.change?.state==='starting');
  const send=()=>post({text:'Child result',client_message_id:'child-result-one'},'input',200);
  const replies=await Promise.all([send(),send()]);
  assert.equal(replies[0].message.id,replies[1].message.id);
  assert.equal((await done()).tool,'claude');
  await assert.rejects(exec(wrapper,['has-session','-t',sid]));
  const claude=store.getSession(sid);
  const m=agentManifest(claude);
  const script=name=>readFileSync(join(scratch,'data/launch',name+'.sh'),'utf8');
  assert.match(script(claude.tmux),/--session-id/);
  assert.ok(!script(claude.tmux).includes('--dangerously-skip-permissions'));
  assert.match(readFileSync(join(scratch,'data/launch',sid,m.marker+'.md'),'utf8'),/s_child/);
  assert.equal(readFileSync(trace,'utf8').split('\n').filter(l=>l.includes('"event":"accepted"')).length,1);
  mkdirSync(join(claude.claude_transcript,'..'),{recursive:true});
  writeFileSync(claude.claude_transcript,JSON.stringify({sessionId:m.marker,type:'user',timestamp:new Date().toISOString(),message:{role:'user',content:'Child result'}})+'\n');
  store.updateSession(sid,{status:'waiting'});
  await post(request,'agent-change',409);
  await post(change('codex','resume'));
  assert.equal((await done()).tool,'codex');
  const returned=store.getSession(sid);
  assert.equal(returned.codex_uuid,native);
  assert.ok(script(returned.tmux).includes(native));
  assert.match(script(returned.tmux), /service_tier=default/);
  assert.ok(!script(returned.tmux).includes('--last'));
  appendFileSync(original,line('event_msg',{type:'user_message',message:'After return'}));
  await pause(60);
  const story=await get('story?full=1');
  assert.equal(story.events?.filter(e=>e.agentChange).length,2,JSON.stringify(story).slice(0,900));
  for (const message of ['Original request','Child result','After return'])
    assert.equal(story.events.filter(e=>e.kind==='you' && (e.body||e.text)===message).length,1,JSON.stringify(story.events));
  // The resumed pane is now monitored. Its first poll can still mark it
  // working while a new handoff is starting. Let the real detector observe
  // this turn and settle the prompt before asking for a fresh context.
  store.updateSession(sid,{status:'working'});
  await until(r=>r.status==='waiting');
  await post(change('codex'));
  await done();
  const refreshed=store.getSession(sid);
  assert.equal(refreshed.codex_uuid,null);
  assert.equal(await childPid(),beforePid);
  const fallback=await get('story');
  assert.equal(fallback.meta.source,'fallback');
  assert.equal(fallback.meta.agentSince,refreshed.agent_since);
  const fresh=agentManifest(refreshed);
  const files=[];
  for (const role of ['user','developer']) {
    const id=randomUUID(), file=join(process.env.AIOS_CODEX_SESSIONS_DIR,'rollout-'+new Date().toISOString().slice(0,10)+'T00-00-00-'+id+'.jsonl');
    writeFileSync(file,line('session_meta',{id,cwd:scratch,source:'cli'})+
      line('response_item',{type:'message',role,content:[{type:'input_text',text:'SuperCalm handoff '+fresh.marker}]})+
      line('event_msg',{type:'user_message',message:'Fresh question'}));
    files.push(file);
  }
  const {bindCodexLaunchTranscript}=await import('../src/codex_transcript_binding.js');
  await bindCodexLaunchTranscript(sid,{files});
  assert.ok(files[1].endsWith(store.getSession(sid).codex_uuid+'.jsonl'));
  const pages=[];
  let cursor=null;
  do {
    const page=await get('story?rounds=1'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
    assert.ok(page.events,JSON.stringify(page));
    assert.equal(page.meta.source,'transcript');
    assert.equal(page.meta.file,files[1]);
    assert.equal(page.meta.agentSince,refreshed.agent_since);
    pages.unshift(...page.events);
    cursor=page.meta.cursor;
    assert.ok(pages.length<30);
  } while (cursor);
  assert.deepEqual(pages.filter(e=>e.kind==='you').map(e=>e.body||e.text),
    ['Original request','Child result','After return','Fresh question']);
  assert.equal(pages.filter(e=>e.agentChange).length,3);
  assert.match(script(refreshed.tmux), /service_tier=default/);
  assert.ok(!script(refreshed.tmux).includes("'resume'"));
  assert.equal(store.getSession('s_child').parent_session_id,sid);
  assert.equal(refreshed.title,source.title);
  assert.equal(refreshed.autonomy,'ask');
  assert.equal(readFileSync(join(scratch,'draft.txt'),'utf8'),'keep');
  console.log('Session agent change passed: deferred, cancelled, failed startup, same-ID round trip, one buffered input, Story, context refresh.');
  cleanup(); process.exit(0);
} catch (e) { console.error(e); cleanup(); process.exit(1); }
