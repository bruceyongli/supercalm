// Native Pi TUI, not a second provider client. Pi owns provider configuration and login.
// No project-local extension execution, no implicit folder trust and no unsupported permission modes.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const safety = ['--no-approve', '--no-extensions', '--no-mcp', '--offline'];
const required = [...safety, '--session', '--session-dir', '--session-id', '--model', '--thinking', '--append-system-prompt'];
const bound = 512 * 1024;
const refuse = message => Object.assign(new Error(message), { status: 409, code: 'pi-unavailable' });
export const piEfforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export function piFlagsSupported(help) {
  const flags = new Set(String(help || '').match(/--[a-z][a-z-]*/g));
  return required.every(flag => flags.has(flag));
}
export function validatePi({ autonomy, model, effort } = {}) {
  if (autonomy !== 'full') throw refuse('Pi does not implement Ask or Auto. Select Full explicitly or choose another agent.');
  if (model && (typeof model !== 'string' || model.length > 160 || !/^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w./:-]{0,128}$/.test(model))) throw refuse('Choose a Pi provider/model ID or use the Pi default.');
  if (effort && !piEfforts.includes(effort)) throw refuse('Unsupported Pi thinking level.');
}
export function piArgv(task, { pi, autonomy, effort, model, resume, appendPrompt } = {}) {
  validatePi({ autonomy, model, effort });
  if (!pi?.binary || !pi.dir || !pi.sid || !!resume !== !!pi.file) throw refuse('Missing verified Pi identity.');
  const args = [pi.binary, ...safety, '--session-dir', pi.dir, ...(resume ? ['--session', pi.file] : ['--session-id', pi.sid])];
  if (model) args.push('--model', model);
  if (effort) args.push('--thinking', effort);
  if (appendPrompt) args.push('--append-system-prompt', appendPrompt);
  // Even after --, Pi treats @path as an attachment. Keep the task ONE literal argument.
  if (task && !resume) args.push('--', /^\s*[@/!]/.test(task) ? `Task:\n${task}` : String(task));
  return args;
}

async function piBinary(path) {
  const PATH = path.replaceAll('$HOME', homedir()) + ':/bin';
  for (const base of PATH.split(':').filter(isAbsolute)) {
    const binary = join(base, 'pi');
    if (!await access(binary, constants.X_OK).then(() => true, () => false)) continue;
    const result = await exec(binary, [...safety, '--help'], { env: { PATH, NO_COLOR: '1', PI_OFFLINE: '1' }, cwd: '/',
      timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 160000 }).catch(() => null);
    if (!result || !piFlagsSupported(result.stdout)) throw refuse('Pi CLI on the execution device does not support the required native session controls.');
    return binary;
  }
  throw refuse('Pi CLI is not installed on the execution device.');
}

// Do not scan ~/.pi or accept filenames from requests. Only one native history is allowed per
// managed slot. A new/forked native thread must not become the old session by recency or cwd.
async function slot(root, sid, create) {
  if (!/^s_[a-zA-Z0-9_-]*[a-zA-Z0-9]$/.test(sid)) throw refuse('Invalid Pi session ID.');
  let dir = await realpath(root);
  for (const name of ['pi-sessions', sid]) {
    dir = join(dir, name);
    if (create) await mkdir(dir, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
    if (!(await lstat(dir)).isDirectory() || await realpath(dir) !== dir) throw refuse('Invalid Pi session directory.');
  }
  const files = (await readdir(dir)).filter(name => name.endsWith('.jsonl'));
  if (files.length && (files.length !== 1 || !files[0].endsWith(`_${sid}.jsonl`))) throw refuse('Ambiguous Pi conversation; no replacement was opened.');
  return { dir, sid, file: files.length ? join(dir, files[0]) : null };
}
async function inspect(file, sid, cwd, read) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1) throw refuse('Invalid Pi transcript.');
    const prefix = Buffer.alloc(Math.min(info.size, 16384));
    await handle.read(prefix, 0, prefix.length, 0);
    const end = prefix.indexOf(10);
    let head;
    if (end > 0) try { head = JSON.parse(prefix.toString('utf8', 0, end)); } catch {}
    if (!cwd || head?.type !== 'session' || head.id !== sid || head.version !== 3 || !isAbsolute(head.cwd || '') ||
        await realpath(cwd) !== await realpath(head.cwd)) throw refuse('Pi transcript identity or working directory changed.');
    return read ? await read(handle, info, end + 1) : info;
  } finally { await handle.close(); }
}
export async function preparePi(root, sid, cwd, toolPath, options) {
  validatePi(options);
  const binary = await piBinary(toolPath);
  const identity = await slot(root, sid, !options.resume).catch(() => { throw refuse('Cannot verify the original Pi conversation directory.'); });
  if (options.resume) {
    if (!identity.file) throw refuse('The original Pi transcript is missing; no other conversation was opened.');
    await inspect(identity.file, sid, cwd);
  } else if (identity.file) throw refuse('An existing Pi transcript cannot be reused for a fresh session.');
  return { ...identity, binary };
}
export async function piStoryFile(root, sid, cwd) {
  const { file } = await slot(root, sid, false);
  if (file) await inspect(file, sid, cwd);
  return file;
}

const bodyOf = msg => typeof msg.content === 'string' ? msg.content : Array.isArray(msg.content)
  ? msg.content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n') : '';
// A bounded projection of the current branch. Ignore partial records, thinking, system prompts,
// raw tool output, compaction payloads and extension metadata. Never expose synthetic ask controls.
export async function piStory(file, sid, cwd, cursor = null) {
  return inspect(file, sid, cwd, async (handle, info, first) => {
    if (cursor && (cursor.sid !== sid || cursor.ino && (cursor.ino !== info.ino || cursor.dev !== info.dev) ||
        !Number.isSafeInteger(cursor.size) || cursor.size < 0 || cursor.size > info.size)) throw refuse('Pi receipt identity changed.');
    const start = Math.max(first, info.size - bound, cursor?.size || 0);
    const bytes = Buffer.alloc(info.size - start);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, start);
    const lines = bytes.toString('utf8', 0, bytesRead).split('\n'); lines.pop();
    if (start > first && start !== cursor?.size) lines.shift();
    const rows = new Map();
    for (const line of lines) {
      if (!line) continue;
      const row = JSON.parse(line);
      if (!row.id || rows.has(row.id) || row.type === 'session') throw refuse('Invalid Pi record.');
      rows.set(row.id, row);
    }
    const events = [];
    let row = [...rows.values()].at(-1);
    while (row) {
      rows.delete(row.id);
      const msg = row.type === 'message' && row.message;
      const ts = Number(msg?.timestamp) || Date.parse(row.timestamp);
      if (msg && ts > 0 && ['assistant', 'user'].includes(msg.role)) {
        const body = bodyOf(msg);
        const kind = msg.role === 'user' ? 'you' : msg.stopReason === 'stop' ? 'report' : 'note';
        if (body) events.push({ kind, ts, body, messageId: `pi:${sid}:${row.id}`, ...(kind === 'report' ? { title: 'Pi response' } : {}) });
      }
      row = rows.get(row.parentId);
    }
    events.reverse();
    if (!cursor && start > first) events.unshift({ kind: 'sys', text: 'Showing recent Pi history only.', ts: events[0]?.ts || 0 });
    return { sessionId: sid, events, meta: { source: 'transcript', file: `pi:${sid}`, count: events.length, ioBytes: bytesRead } };
  });
}

// Only accept a complete, idle Pi editor; no generic Claude/Codex menu keystrokes or draft clears.
export function piEditor(screen) {
  const lines = String(screen).trimEnd().split('\n');
  if (!/\d+(?:\.\d+)?%\/\d+(?:\.\d+)?[kKmM]?\b/.test(lines.at(-1) || '') || !/^(?:~|\/)/.test(lines.at(-2) || '')) return null;
  const rule = /^─{8,}\s*$/;
  if (!rule.test(lines.at(-3) || '')) return null;
  const start = lines.slice(0, -3).findLastIndex(line => rule.test(line));
  return start < 0 || start >= lines.length - 4 ? null : lines.slice(start + 1, -3).join('\n').trim();
}
// One native message can acknowledge at most one submission, even across a browser reload or
// concurrent receipt checks. Keep only opaque identity keys, never a duplicate of the prompt.
export function claimPiTurn(db, sid, nativeTurn, clientId) {
  if (!nativeTurn?.startsWith(`pi:${sid}:`) || !clientId) return false;
  db.exec(`CREATE TABLE IF NOT EXISTS pi_receipts (
    sid TEXT NOT NULL, nativeTurn TEXT NOT NULL, clientId TEXT NOT NULL,
    PRIMARY KEY(sid,nativeTurn), UNIQUE(sid,clientId))`);
  db.prepare('INSERT OR IGNORE INTO pi_receipts VALUES(?,?,?)').run(sid, nativeTurn, clientId);
  return db.prepare('SELECT clientId FROM pi_receipts WHERE sid=? AND nativeTurn=?').get(sid,nativeTurn)?.clientId === clientId;
}
export async function piReceipt(root, sid, cwd, text, prior) {
  const { file } = await slot(root, sid, false);
  const info = file && await inspect(file, sid, cwd);
  const cursor = prior || { provider: 'pi', claimId: randomUUID(), sid, ino: info?.ino, dev: info?.dev, size: info?.size || 0 };
  const verify = async () => {
    const current = await slot(root, sid, false);
    if (!current.file) return null;
    const result = await piStory(current.file, sid, cwd, cursor);
    const turns = result.events.filter(e => e.kind === 'you' && e.body === text);
    // Overlapping windows cannot borrow another submission's receipt. Never guess between repeats.
    return turns.length === 1 ? { receipt: 'pi-user-turn', nativeTurn: turns[0].messageId } : null;
  };
  return Object.assign(verify, { cursor });
}
