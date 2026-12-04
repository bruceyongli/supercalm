// Uploads are hot session input. DATA_DIR belongs to this execution node, unlike a
// project checkout or a project-wide .aios link, which can be on an offline archive.
import { basename, dirname, join } from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { DATA_DIR } from './config.js';
import { deviceSid, deviceDir } from './device_files.js';

export function deviceAttachmentDir(sid) {
  return join(DATA_DIR, 'device-files', '.aios', 'attachments', deviceSid(sid));
}

export async function ensureDeviceAttachmentDir(sid) {
  return deviceDir(['.aios','attachments',deviceSid(sid)]);
}
export async function existingDeviceAttachmentDir(sid) {
  try {return await deviceDir(['.aios','attachments',deviceSid(sid)],false);}
  catch(e){if(e.code==='ENOENT') return null; throw e;}
}

// A legacy project's parent may legitimately be an archive symlink. Neither
// a session leaf nor a file inside it may redirect the request to another owner.
export async function findAttachment(roots, name) {
  if (!name || basename(name) !== name || name === '.' || name === '..') return null;
  for (const root of roots) {
    try {
      if (root.startsWith(join(DATA_DIR,'device-files')+'/')) await deviceDir(['.aios','attachments',deviceSid(basename(root))],false);
      if (!(await lstat(root)).isDirectory()) continue;
      const logical = join(root, name);
      if (!(await lstat(logical)).isFile()) continue;
      const target = await realpath(logical);
      if (dirname(target) === await realpath(root)) return {target, logical};
    } catch (error) {
      if (!['ENOENT','ENOTDIR','EIO','ESTALE','ENXIO','ETIMEDOUT','ENOTCONN','EHOSTDOWN'].includes(error.code)) throw error;
    }
  }
  return null;
}
