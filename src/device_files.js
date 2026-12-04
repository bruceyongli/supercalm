import { constants, lstatSync, statSync } from 'node:fs';
import { mkdir, lstat, stat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA_DIR } from './config.js';

export function deviceSid(sid) {
  if (!/^s_[\w-]+$/.test(sid)) throw new Error('Invalid device file owner');
  return sid;
}
// Only descend through real directories on the same device as the node DB.
// Never recreate a missing archive mount or follow a project-controlled link.
export async function deviceDir(components, create=true) {
  let dir=DATA_DIR;
  const device=(await stat(dir)).dev;
  for (const component of ['device-files',...components]) {
    if (!/^[.\w-]+$/.test(component) || component==='.' || component==='..') throw Error('Invalid device directory');
    dir=join(dir,component);
    if (create) try {await mkdir(dir,{mode:0o700});} catch(e){if(e.code!=='EEXIST') throw e;}
    const info=await lstat(dir);
    if (!info.isDirectory() || info.dev!==device) throw Error('Device file directory is not a local directory');
  }
  return dir;
}
export const deviceLog = sid => join(DATA_DIR,'device-files','terminal',deviceSid(sid)+'.log');
export function existingDeviceLog(sid) {
  if (!/^s_[\w-]+$/.test(sid)) return null;
  const path=deviceLog(sid);
  const file=lstatSync(path,{throwIfNoEntry:false});
  if (!file?.isFile()) return null;
  const dev=statSync(DATA_DIR).dev;
  return file.dev===dev && [join(DATA_DIR,'device-files'),join(DATA_DIR,'device-files','terminal')].every(dir=>{
    const i=lstatSync(dir,{throwIfNoEntry:false}); return i?.isDirectory() && i.dev===dev;
  }) ? path : null;
}
export async function openDeviceLog(sid) {
  const path=deviceLog(sid);
  await deviceDir(['terminal']);
  const f=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_APPEND|constants.O_NOFOLLOW,0o600);
  try { if (!(await f.stat()).isFile()) throw Error('Invalid local terminal segment'); }
  finally { await f.close(); }
  return path;
}
