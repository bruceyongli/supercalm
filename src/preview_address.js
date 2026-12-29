import { isAbsolute, join, relative } from 'node:path';

export function previewAddress(tmp, id, kind = 'v') {
  if (!isAbsolute(tmp) || !/^[a-f0-9]{12}$/.test(id)) throw Error('Invalid preview address');
  const full = join(tmp, '.' + kind + '-' + id);
  const short = relative(process.cwd(), full);
  const max = process.platform === 'darwin' ? 103 : 107;
  const path = Buffer.byteLength(full) <= max ? full : short;
  // Reject overlong socket names before Node can silently shorten them to the same address.
  if (Buffer.byteLength(path) > max) throw Error('Preview socket path too long');
  return path;
}
