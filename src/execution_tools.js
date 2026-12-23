// Worker-local CLI installs. The stable .bin entry is the only live path we
// replace. Neither npm nor a running session writes into the next version.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, dirname } from 'node:path';
import { lstat, stat, statfs, realpath, readlink, readFile, symlink, rename, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { withFileLease } from './archive_lock.js';
import { migrationError, remoteSession } from './execution_identity.js';

const exec = promisify(execFile);
export const packages = Object.freeze({ codex: '@openai/codex', claude: '@anthropic-ai/claude-code' });
export const stableVersion = v => typeof v === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v);
export function compareVersions(a, b) {
  const x = a.split('.'), y = b.split('.');
  return Number(x[0])-Number(y[0]) || Number(x[1])-Number(y[1]) || Number(x[2])-Number(y[2]);
}
export function validateTarget(tool, version) {
  if (typeof tool !== 'string' || !Object.hasOwn(packages,tool) || !stableVersion(version))
    throw migrationError('Invalid coding tool or version.', 'invalid-tool', 400);
}
export async function readVersion(file, env) {
  const { stdout } = await exec(file, ['--version'], { env, timeout: 15000, maxBuffer: 65536 });
  const v = stdout.trim().match(/^(?:codex-cli )?(\d+\.\d+\.\d+)(?: \(Claude Code\))?$/)?.[1];
  if (!stableVersion(v)) throw Error('Unknown CLI version');
  return v;
}

async function installPackage({ node, dir, env, tool, version }) {
  await exec(node, [join(dirname(node),'../lib/node_modules/npm/bin/npm-cli.js'), 'install',
    '--prefix', dir, '--registry=https://registry.npmjs.org/', '--no-audit', '--no-fund',
    '--no-save', '--package-lock=false', '--include=optional', '--fetch-retries=1',
    packages[tool]+'@'+version], { cwd:dir, env, timeout: 300000, maxBuffer: 1048576 });
}
async function switchLink(file, target) {
  const tmp = file + '-' + randomUUID();
  await symlink(target,tmp);
  try { await rename(tmp,file); } finally { await rm(tmp,{force:true}); }
}

export function workerTools({ root, path, node, install = installPackage, probe = readVersion }) {
  const runtime = join(root,'runtime');
  const bin = join(runtime,'cli/node_modules/.bin');
  const env = { PATH: path, HOME: process.env.HOME, TMPDIR: join(root,'tmp'),
    CODEX_HOME: join(root,'native/codex'), CLAUDE_CONFIG_DIR: join(root,'native/claude'),
    npm_config_cache: join(runtime,'npm-cache'), npm_config_update_notifier:'false',
    npm_config_userconfig:'/dev/null', DISABLE_AUTOUPDATER:'1' };
  async function check(file) {
    if (path.split(':')[0] !== bin || !(await realpath(file)).startsWith(runtime + '/'))
      throw Error('Unexpected tool path');
    return probe(file,env);
  }
  const current = tool => check(join(bin,tool));
  async function update(tool, version) {
    validateTarget(tool,version);
    return withFileLease(join(runtime,'coding-tools.lock'),
      () => migrationError('An installation is still running.', 'tool-busy'), async () => {
        const file = join(bin,tool);
        if (await realpath(bin) !== bin || !(await lstat(file)).isSymbolicLink() ||
            !(await realpath(node)).startsWith(runtime+'/'))
          throw migrationError('Check the private runtime on this device.', 'tool-path');
        const old = await readlink(file);
        const from = await current(tool);
        if (compareVersions(from,version)>=0) return { from, current:from, changed:false };
        const space = await statfs(runtime);
        if (space.bavail*space.bsize < 3*1024**3)
          throw migrationError('Free at least 3 GiB before updating.', 'tool-space');
        const releases = join(runtime,'releases',tool);
        await mkdir(releases,{recursive:true,mode:0o700});
        if (await realpath(releases)!==releases) throw migrationError('Invalid release directory.', 'tool-path');
        const dir = await mkdtemp(join(releases,version+'-'));
        const next = join(dir,'node_modules/.bin',tool);
        let switched = false;
        try {
          await install({ node, dir, env, tool, version });
          if (!(await realpath(next)).startsWith(dir+'/') || await check(next)!==version ||
              await readlink(file)!==old) throw Error('Candidate verification failed');
          await switchLink(file,next);
          switched = true;
          if (await current(tool)!==version) throw Error('Version mismatch');
          return { from, current:version, changed:true };
        } catch (error) {
          if (switched) await switchLink(file,old);
          else await rm(dir,{recursive:true,force:true});
          const code = error.stderr?.match(/npm (?:ERR!|error) code ([A-Z0-9_]+)/i)?.[1];
          if (['EAI_AGAIN','ETIMEDOUT','ENETUNREACH','ECONNRESET','ENOTFOUND'].includes(code))
            throw migrationError('Registry unavailable.', 'tool-network');
          throw migrationError('Installation or verification failed. Previous version retained.', 'tool-install');
        }
      });
  }
  return { current, update };
}

// A running executable can predate the .bin switch by days. Attribute only
// processes descended from a known pane, never a version from thread creation.
export async function binaryVersion(file, inode, tool) {
  const info = await stat(file,{bigint:true});
  if (String(info.ino)!==inode) return null;
  const standalone = file.match(/\/standalone\/releases\/(\d+\.\d+\.\d+)-[^/]+\/bin\/codex$/);
  if (tool==='codex' && standalone) return standalone[1];
  const base = file.lastIndexOf('/node_modules/');
  if (base<0) return null;
  const root = file.slice(0,base)+'/node_modules/';
  const pkg = tool==='codex' ? '@openai/codex-darwin-arm64' : packages.claude;
  if (!file.startsWith(root+pkg+'/')) return null;
  // npm aliases for Codex's native package have versions like 0.180.0-darwin-arm64.
  const manifest = JSON.parse(await readFile(join(root,pkg,'package.json'),'utf8'));
  return manifest.version?.match(/^(\d+\.\d+\.\d+)(?:-darwin-arm64)?$/)?.[1] || null;
}
export async function runningTools(sessions, tmux) {
  // Adopted local panes may predate execution_node. Use the same ownership
  // rule as worker state sync and never count another device's mirror.
  const rows = sessions.filter(s => !remoteSession(s) && !s.execution_dormant &&
    Object.hasOwn(packages,s.tool) && ['working','waiting'].includes(s.status))
    .map(({id,tool,tmux:name}) => ({ id, tool, name, version:null }));
  const run = async (cmd,...args) => (await exec(cmd,args,{timeout:5000,maxBuffer:4194304})).stdout.trim().split('\n');
  try {
    if (rows.length) {
      const panes = new Map((await run(tmux,'list-panes','-a','-F','#{session_name} #{pane_pid}')).map(s=>s.split(' ')));
      const children = new Map();
      for (const line of await run('/bin/ps','-axo','pid=,ppid=,comm=')) {
        const m = line.trim().match(/^(\d+)\s+(\d+)\s+(?:.*\/)?(codex|claude|claude\.exe|node|sh|bash|zsh)$/);
        if (m) children.set(m[2],[...(children.get(m[2])||[]),m[1]]);
      }
      const owners = new Map();
      for (const row of rows) {
        const root = panes.get(row.name);
        if (!root) continue;
        let layer = [root];
        for (let depth=0;depth<4;depth++) {
          for (const pid of layer) owners.set(pid,row);
          layer = layer.flatMap(pid=>children.get(pid)||[]);
        }
      }
      let row, inode;
      if (owners.size) for (const line of await run('/usr/sbin/lsof','-nP','-a','-p',[...owners.keys()].join(','),'-d','txt','-Fpin')) {
        if (line[0]==='p') row=owners.get(line.slice(1));
        if (line[0]==='i') inode=line.slice(1);
        if (row && !row.version && line[0]==='n' && /\/(codex|claude|claude\.exe)$/.test(line))
          row.version=await binaryVersion(line.slice(1),inode,row.tool).catch(()=>null);
      }
    }
  } catch { /* A vanished process or unavailable OS tool leaves an explicit unknown. */ }
  return rows.map(({id,tool,version})=>({id,tool,version}));
}
