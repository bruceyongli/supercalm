#!/usr/bin/env node
// Local launchd watcher. The Keychain helper is local, so it can reconnect a missing data volume.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, mkdir, lstat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { assertUnused, durableJson } from '../src/storage_migration.js';
import { effectiveMountConfig, validateLiveStorage } from '../src/live_storage.js';
const exec = promisify(execFile);
const file = process.argv[2];
if (!file) throw new Error('Usage: storage-mount-watch.mjs CONFIG [--once]');
const initial = validateLiveStorage(JSON.parse(await readFile(file, 'utf8')));
const statusFile = initial.statusFile || join(dirname(file), 'mount-status.json');
const ATTACH_TIMEOUT_MS = Math.max(60000, Number(process.env.AIOS_STORAGE_ATTACH_TIMEOUT_MS) || 45 * 60000);
let delay = 15000, last = '';
async function publish(state) {
  await durableJson(statusFile, state);
}
async function check(reconnect = false, explicit = false) {
  const config = effectiveMountConfig(validateLiveStorage(JSON.parse(await readFile(file, 'utf8'))));
  const state = { checkedAt: Date.now(), id: config.id, mount: config.mount, available: false };
  try {
    let rows = (await exec('/sbin/mount', [], { timeout: 5000 })).stdout;
    const share = config.shareMount || config.mount;
    const mounted = (path, type) => rows.split('\n').some(row => row.includes(` on ${path} (${type},`));
    if (config.mountPolicy === 'manual' && !explicit && (!mounted(share, 'smbfs') || (config.image && !mounted(config.mount, 'apfs')))) {
      state.standby = true;
      delay = 15000;
      await publish(state);
      return state;
    }
    if (!mounted(share, 'smbfs')) {
      await mkdir(share, { mode: 0o500 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
      const st = await lstat(share);
      if (!st.isDirectory() || (st.mode & 0o222)) throw new Error('Unmounted mountpoint must be a non-writable directory');
      // macOS may spawn a persistent SMB monitor with the helper's inherited cwd.
      // Never pin an agent worktree or a future migration source from that daemon.
      try { await exec(config.helper, ['mount', config.service, config.account, config.url, share], { timeout: 30000, cwd: '/' }); }
      catch { throw Error('File sharing did not connect. Check the remote device and SMB service. No local files were changed.'); }
    }
    if (config.image) {
      if (!config.image.startsWith(share + '/') || !config.image.endsWith('.sparsebundle')) throw new Error('Image must reside on the configured Spark share');
      rows = (await exec('/sbin/mount', [], { timeout: 5000 })).stdout;
      if (!rows.split('\n').some(row => row.includes(` on ${config.mount} (apfs,`))) {
        await mkdir(config.mount, { mode: 0o500 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
        const st = await lstat(config.mount);
        if (!st.isDirectory() || (st.mode & 0o222)) throw new Error('Unmounted data mountpoint must be non-writable');
        // Never force-detach, repair, erase or reformat an unavailable data volume.
        // After an unclean shutdown/reboot the APFS consistency scan reads the image over the
        // network for many minutes. A short timeout killed hdiutil mid-scan; every retry then
        // restarted the scan from zero (or hit the abandoned helper's lock), so the volume never
        // came back and the server could not start. Let one attach run to completion.
        await publish({ ...state, attaching: true });
        await exec('/usr/bin/hdiutil', ['attach', '-nobrowse', '-owners', 'on', '-mountpoint', config.mount, config.image], { timeout: ATTACH_TIMEOUT_MS });
      }
      const info = (await exec('/usr/bin/hdiutil', ['info'], { timeout: 10000 })).stdout;
      const images = info.split(/^=+$/m);
      if (!images.some(block => block.match(/^image-path\s*:\s*(.+)$/m)?.[1]?.trim() === config.image
        && block.split('\n').some(line => line.startsWith('/dev/') && line.trimEnd().endsWith('\t' + config.mount)))) {
        throw new Error('Mounted data volume is not backed by the configured Spark image');
      }
    }
    // A wedged network mount cannot block the watcher/event loop indefinitely.
    const script = `const fs=require('node:fs');const p=process.argv[1];const c=JSON.parse(fs.readFileSync(p));
      const a=fs.statSync(c.mount),b=fs.statSync(require('node:path').dirname(c.mount));
      if(a.dev===b.dev)process.exit(1);
      try {if(fs.readFileSync(c.mount+'/.aios-storage-id','utf8').trim()!==c.id)process.exit(1);}
      catch(e){if(e.code==='EIO')process.exit(74);throw e;}
      function capacity(p){const s=fs.statfsSync(p);return {total_bytes:s.blocks*s.bsize,available_bytes:s.bavail*s.bsize,used_bytes:(s.blocks-s.bfree)*s.bsize};}
      console.log(JSON.stringify({volume:capacity(c.mount),backing:capacity(c.shareMount||c.mount)}));`;
    let probe;
    try { probe = await exec(process.execPath, ['-e', script, file], { timeout: 10000, killSignal: 'SIGKILL' }); }
    catch (error) {
      if (error.code !== 74) throw error;
      if (!reconnect || (config.mountPolicy === 'manual' && !explicit) || !config.image) throw Error('I/O error reading storage identity');
      await assertUnused([config.mount]);
      // The image identity was verified above. The OS can still refuse if a new reader arrived.
      await exec('/usr/bin/hdiutil', ['detach', config.mount], { timeout: 30000, cwd: '/' });
      return check(false, explicit);
    }
    Object.assign(state, JSON.parse(probe.stdout));
    state.available = true; delay = 15000;
  } catch (error) { state.error = String(error.message).slice(0, 350); delay = Math.min(delay * 2, 300000); }
  state.checkedAt = Date.now();
  await publish(state);
  const signature = JSON.stringify([state.available, state.error]);
  if (signature !== last) { console.log(JSON.stringify(state)); last = signature; }
  return state;
}
do {
  const requested = await unlink(statusFile + '.reconnect').then(() => true, e => { if (e.code !== 'ENOENT') throw e; return false; });
  const explicit = await unlink(statusFile + '.connect').then(() => true, e => { if (e.code !== 'ENOENT') throw e; return false; });
  const result = await check(explicit || requested, explicit);
  if (process.argv.includes('--once')) { process.exitCode = result.available || result.standby ? 0 : 1; break; }
  const until = Date.now() + delay;
  do {
    await new Promise(resolve => setTimeout(resolve, Math.min(1000, until - Date.now())));
    if ((await Promise.all(['.connect', '.reconnect'].map(s => lstat(statusFile + s).then(() => true, () => false)))).some(Boolean)) break;
  } while (Date.now() < until);
} while (true);
