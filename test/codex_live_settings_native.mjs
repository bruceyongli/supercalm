// Opt-in proof against an installed CLI. No user credentials, project, tmux server or remote inference.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import { applyLiveSettings } from '../src/codex_live_settings.js';
const exec = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), 'aios-native-settings-'));
const socket = 'aios-native-settings-' + process.pid;
const tmux = (...args) => exec('tmux', ['-L', socket, ...args], {timeout:6000});
let posts = 0;
const server = createServer((req,res) => {
  if (req.method === 'POST') posts++;
  res.writeHead(req.method === 'POST' ? 418 : 200, {'content-type':'application/json'});
  res.end(req.method === 'POST' ? '{"error":{"message":"No generation in settings fixture"}}' : '{"data":[]}');
});
await new Promise(r => server.listen(0,'127.0.0.1',r));
try {
  const home=join(root,'native'), project=join(root,'project');
  await mkdir(home); await mkdir(project); await exec('git',['init','-q',project]);
  const cli = process.argv[2] || (await exec('which',['codex'])).stdout.trim();
  const version = (await exec(cli,['--version'])).stdout.trim();
  // An empty fake provider has no selectable models. Supply the installed bundled
  // catalog explicitly, without consulting a real account or making an inference.
  const bundled = JSON.parse((await exec('codex',['debug','models','--bundled'], {maxBuffer:8*1024*1024})).stdout);
  const desired = process.argv[3] || 'gpt-6.2-astra', omit = process.argv[4] === '--omit-target';
  if (omit) bundled.models = bundled.models.filter(m=>m.slug !== desired);
  const catalog = join(root,'catalog.json');
  await writeFile(catalog, JSON.stringify(bundled));
  await tmux('new-session','-d','-s','fixture','-x','112','-y','28','-e','CODEX_HOME='+home,'-e','TERM=xterm-256color',
    cli,'--no-daemon','--no-alt-screen','-C',project,'-s','read-only','-a','never','-m','gpt-6.2-sol',
    '-c','model_catalog_json='+JSON.stringify(catalog),'-c','model_reasoning_effort="high"','-c','model_provider="fixture"','-c','model_providers.fixture.name="Fixture"',
    '-c','features.plugins=false','-c','model_providers.fixture.base_url="http://127.0.0.1:'+server.address().port+'/v1"',
    '-c','model_providers.fixture.wire_api="responses"','-c','model_providers.fixture.requires_openai_auth=false',
    '-c','projects.'+JSON.stringify(await realpath(project))+'.trust_level="trusted"',
    '-c','tui.status_line=["model-with-reasoning","current-dir"]');
  const capture=async()=>(await tmux('capture-pane','-p','-J','-t','fixture')).stdout;
  async function until(check,ms) {
    const end=Date.now()+ms; let screen='';
    while(Date.now()<end) {
      screen=await capture(); if(check(screen))return screen;
      if(/Trust this folder\?/.test(screen)&&/1\. Trust and continue/.test(screen)) await tmux('send-keys','-t','fixture','Enter');
      await delay(160);
    }
    throw Error(version+' fixture timeout: '+screen.trim().slice(-2400));
  }
  await until(s=>/› .+/.test(s)&&/gpt-6\.2-sol/i.test(s)&&!/Trust this folder\?/.test(s),20000);
  const control=async (target,expected='confirmed')=>{
    const applied=await applyLiveSettings(target, {screen:capture, unchanged:()=>true, start:()=>{},
      type:text=>tmux('send-keys','-t','fixture','-l','--',text), enter:()=>tmux('send-keys','-t','fixture','Enter')});
    assert.equal(applied,expected,version+' '+(await capture()).trim().slice(-1500));
  };
  await control({model:'gpt-6.2-sol',effort:'medium'});
  const result = await until(s=>/gpt-6\.2-sol.{0,18}medium/i.test(s),6500);
  console.log(JSON.stringify({version,effortReceipt:result.trim().split('\n').filter(l=>/medium|set model|reasoning/i.test(l)).slice(-5),posts}));
  await control({model:desired,effort:'xhigh'},omit?'unavailable':'confirmed');
  const switched=await until(s=>s.toLowerCase().includes(omit?"model '"+desired+"' is unavailable":desired+' xhigh')&&!/› \/model/.test(s),6500);
  console.log(JSON.stringify({version,modelReceipt:switched.trim().split('\n').filter(l=>/astra|set model/i.test(l)).slice(-5),posts}));
  assert.equal(posts,0,'a control command must never become a user prompt');
} finally {
  await tmux('kill-server').catch(()=>{}); server.closeAllConnections(); await new Promise(r=>server.close(r));
  await rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
