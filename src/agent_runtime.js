// Explicit installation only. No project cwd, user npm settings, shell commands,
// or caller-provided paths, package names, versions or script arguments.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { mkdir, mkdtemp, rm, realpath, readlink, symlink, statfs, lstat } from 'node:fs/promises';
import { DATA_DIR } from './config.js';
import { SESSION_TOOL_PATH, CONTROLLER_AGENT_BIN } from './session_tools.js';
import { workerRoot } from './execution_launch_home.js';
import { EXECUTION_NODE, migrationError } from './execution_identity.js';
import { packages, readVersion } from './execution_tools.js';
import { probeAgent, invalidateInventory } from './studio_capabilities.js';
import { designBrowserAvailable } from './design_probe.js';
import { hermesPath } from './studio_hermes.js';
import { withFileLease } from './archive_lock.js';

const exec=promisify(execFile);
const local=EXECUTION_NODE==='local';
const root=local?join(DATA_DIR,'agent-tools'):join(workerRoot(),'runtime');
const bin=local?CONTROLLER_AGENT_BIN:join(root,'cli/node_modules/.bin');
const path=SESSION_TOOL_PATH.replaceAll('$HOME',homedir()).split(':').filter(isAbsolute).join(':')+':/bin';
const fail=message=>migrationError(message,'agent-setup',409);
export const codingAgents=[
  {id:'codex',label:'Codex',pkg:packages.codex,version:'0.180.0',description:'Coding and review with the Codex CLI.'},
  {id:'claude',label:'Claude Code',pkg:packages.claude,version:'2.1.357',description:'Coding and review with Claude Code.'},
  {id:'pi',label:'Pi',pkg:'@earendil-works/pi-coding-agent',version:'1.12.0',description:'Uses your Pi provider login. Requires Full access at launch.'},
].map(agent=>({...agent,role:'coding',workspace:'terminal'}));

async function privateDir(dir){
  await mkdir(dir,{recursive:true,mode:0o700});
  if(await realpath(dir)!==dir)throw fail('Check the private runtime directory.');
}
async function scratch(run){
  const dir=await mkdtemp(join(tmpdir(),'agent-setup-'));
  try {
    return await run({HOME:dir,TMPDIR:dir,PATH:path,LANG:'en_US.UTF-8',PI_OFFLINE:'1',
      DISABLE_AUTOUPDATER:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',PYTHONDONTWRITEBYTECODE:'1',
      npm_config_cache:join(dir,'cache'),npm_config_userconfig:'/dev/null',npm_config_update_notifier:'false'});
  } finally {await rm(dir,{recursive:true,force:true,maxRetries:3});}
}
async function installArea(){
  await privateDir(root);
  const space=await statfs(root);
  if(space.bavail*space.bsize < 3*1024**3)throw fail('Free at least 3 GiB on this device before installing.');
}
async function npmInstall({agent,dir,env}){
  const args=['install','--prefix',dir,'--registry=https://registry.npmjs.org/','--no-audit','--no-fund',
    '--no-save','--package-lock=false','--include=optional','--fetch-retries=1',agent.pkg+'@'+agent.version];
  if(agent.id==='pi')args.unshift('--ignore-scripts');
  const options={cwd:dir,env,timeout:300000,maxBuffer:1048576};
  if(local)return exec('npm',args,options);
  // Use the same private Node/npm pair as worker bootstrap and tool updates.
  const node=await realpath(process.execPath);
  const npm=await realpath(join(dirname(node),'../lib/node_modules/npm/bin/npm-cli.js'));
  if(!node.startsWith(root+'/') || !npm.startsWith(root+'/') || path.split(':')[0]!==bin)throw Error('Invalid private runtime');
  return exec(node,[npm,...args],options);
}
export async function connectCodingAgent(id,{probe=probeAgent,install=npmInstall}={}){
  const agent=codingAgents.find(a=>a.id===id);
  if(!agent)throw fail('Choose a supported coding agent.');
  const current=await probe(id);
  if(current.state==='installed')return {id,version:current.version,installed:false};
  if(current.state!=='missing')throw fail('The existing CLI could not be verified. Check its version on this device.');
  if(!path.split(':').includes(bin))throw fail('This device does not have a private CLI directory on its tool path.');
  await installArea();
  return withFileLease(join(root,'coding-tools.lock'),()=>fail('Another installation is running. Retry shortly.'),async()=>{
    await privateDir(bin);
    const file=join(bin,id);
    const present=await lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(present)throw fail('An existing CLI occupies this path. Check the device before retrying.');
    const releases=join(root,'releases',id);
    await privateDir(releases);
    const dir=await mkdtemp(join(releases,agent.version+'-'));
    const candidate=join(dir,'node_modules/.bin',id);
    let linked=false;
    try {
      await scratch(async env=>{
        await install({agent,dir,env});
        if(!(await realpath(candidate)).startsWith(dir+'/') || await readVersion(candidate,env)!==agent.version)throw Error();
      });
      await symlink(candidate,file);
      linked=true;
      const verified=await probe(id);
      if(verified.state!=='installed' || verified.version!==agent.version || await realpath(file)!==await realpath(candidate))throw Error();
      invalidateInventory();
      return {id,version:agent.version,installed:true};
    } catch {
      if(linked && await readlink(file).catch(()=>null)===candidate)await rm(file);
      await rm(dir,{recursive:true,force:true});
      throw fail('Could not install and verify '+agent.label+'. Check npm and the device connection.');
    }
  });
}
async function checkAcp(binary){
  await scratch(env=>exec(binary,['acp','--check'],{cwd:env.HOME,env:{...env,HERMES_HOME:env.HOME},timeout:18000,maxBuffer:65536}));
}
const wheel='https://files.pythonhosted.org/packages/e5/30/c85be8290e9565dc3c7a9720e93f3e59e09b1b163487be4946c3aa848f80/hermes_agent-0.19.0-py3-none-any.whl#sha256=bd0bac012aee38a60894781f4597dc29ee7bedb3448540249921f10d3bef327f';
export async function connectDesignerRuntime(authorize) {
  if(!await designBrowserAvailable())throw fail('Canvas needs Google Chrome on the controller. Check AIOS_CHROME.');
  const binary=await hermesPath();
  if(binary){
    try {await checkAcp(binary);return {installed:false};}
    catch {throw fail('Hermes was found but its ACP check failed. Check the Hermes ACP component.');}
  }
  await authorize();
  await installArea();
  return withFileLease(join(root,'hermes.lock'),()=>fail('Another Hermes installation is running.'),async()=>{
    if(await hermesPath())throw fail('Hermes changed during setup. Retry to verify it.');
    const dir=join(root,'hermes');
    await mkdir(dir,{mode:0o700});
    try {
      await scratch(async env=>{
        const options={cwd:env.HOME,timeout:300000,env:{...env,PATH:path+':'+join(homedir(),'.local/bin'),UV_PYTHON_INSTALL_DIR:join(root,'python'),UV_NO_CONFIG:'1',UV_NO_CACHE:'1'}};
        await exec('uv',['venv','--python','3.12',dir],options);
        await exec('uv',['pip','install','--python',join(dir,'bin/python'),'hermes-agent[acp] @ '+wheel],options);
      });
      const file=join(dir,'bin/hermes');
      if(await hermesPath()!==file)throw Error();
      await checkAcp(file);
      return {installed:true};
    } catch {
      await rm(dir,{force:true,recursive:true});
      throw fail('Could not prepare Hermes ACP. Check uv and access to Python packages on the controller.');
    }
  });
}
