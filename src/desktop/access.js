// This boundary is local to the Mac that owns the GUI. No Apple events to
// System Events, browser debugging, account tokens or app database.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdtemp, readFile, rm, writeFile, open, lstat, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { DATA_DIR, ROOT } from '../config.js';

const exec = promisify(execFile);
export const directory = join(DATA_DIR, 'desktop');
const helper = process.env.AIOS_CHATGPT_HELPER || join(directory, 'Supercalm Bridge.app');
const exists=path=>access(path).then(()=>true,()=>false);
// IORegistry contains every console session, including inactive users.
// Query WindowServer for this GUI session only. Do not send user metadata
// across the device boundary or treat probe failures as an unlocked Mac.
const consoleProbe=`
  ObjC.import("CoreGraphics");
  ObjC.import("Foundation");
  const s=ObjC.deepUnwrap(ObjC.castRefToObject($.CGSessionCopyCurrentDictionary()));
  JSON.stringify({uid:s.kCGSSessionUserIDKey,console:s.kCGSSessionOnConsoleKey,
    login:s.kCGSessionLoginDoneKey,locked:s.CGSSessionScreenIsLocked,
    asleep:!!$.CGDisplayIsAsleep($.CGMainDisplayID())})`;
export function consoleState(s,uid) {
  if(!Number.isInteger(s?.uid) || typeof s.console!=='boolean' || typeof s.login!=='boolean' ||
      typeof s.asleep!=='boolean' || (s.locked!==undefined && typeof s.locked!=='boolean'))
    throw issue('Cannot confirm the Mac login session. Check the connection.',503);
  const inactive=s.uid!==uid || !s.console || !s.login;
  return {inactive,locked:inactive || !!s.locked,displayAsleep:s.asleep};
}
async function macState() {
  const result=await exec('/usr/bin/osascript',['-l','JavaScript','-e',consoleProbe],{timeout:2500}).catch(()=>null);
  let value;
  try {value=JSON.parse(result?.stdout);} catch {}
  return consoleState(value,process.getuid());
}
// One bounded activity assertion per foreground request. No click, key,
// login attempt, or persistent sleep-prevention setting. A locked console
// can remain locked after the display wakes.
export async function wakeDisplay(state,probe=macState,wake=()=>exec('/usr/bin/caffeinate',['-du','-t','2'],{timeout:3500}),sleep=delay) {
  if(state.inactive || state.locked && !state.displayAsleep)return state;
  await wake().catch(()=>{});
  for(const ms of [0,350,750,1200]){
    if(ms)await sleep(ms);
    state=await probe();
    if(state.inactive || !state.locked && !state.displayAsleep)break;
  }
  return state;
}
export function issue(message, status=409) {
  return Object.assign(new Error(message), {code:'desktop-chatgpt', status});
}
const errors = {
  permission:'Enable Supercalm Bridge in System Settings → Privacy & Security → Accessibility on the selected Mac.',
  offline:'Open ChatGPT on the selected Mac and sign in.',
  window:'Open a conversation in the main ChatGPT window.',
  changed:'ChatGPT changed during the action. Refresh and check the active conversation.',
  large:'This window exceeded the safe reading limit. Open a smaller conversation.',
  locked:'Unlock the selected Mac, open ChatGPT and refresh. Your existing connection is saved.',
  control:'ChatGPT did not expose this control.',
  press:'The action is unconfirmed. Check ChatGPT before trying again.',
  focus:'Bring ChatGPT to the foreground on the Mac and check its composer.',
  draft:'Check the draft in ChatGPT. Supercalm will not replace existing text.',
};

export async function native(request) {
  if (process.platform !== 'darwin') throw issue('Select a Mac running ChatGPT.', 503);
  if (request.op!=='health' && (await macState()).locked) throw issue(errors.locked,423);
  const dir = await mkdtemp(join(tmpdir(), 'sc-chat-'));
  try {
    const input = join(dir, 'request'), output = join(dir, 'result');
    await writeFile(input, JSON.stringify(request), {mode:0o600});
    await writeFile(output, '', {mode:0o600});
    // Launch Services sometimes exits nonzero if a short-lived app finishes
    // before open(1) obtains its PID. A complete reply is authoritative.
    await exec('/usr/bin/open', ['-n','-g','-W','--stdin',input,'--stdout',output,helper], {timeout:16000}).catch(()=>{});
    const reply = await readFile(output, 'utf8').then(s => JSON.parse(s)).catch(()=>null);
    if (!reply) throw issue('No reply from Supercalm Bridge. Check the Mac and refresh before repeating an action.', 503);
    // "changed" is returned before any action has been performed.
    if (reply.error) {
      const unavailable=request.op==='inspect' && ['window','offline'].includes(reply.error);
      throw Object.assign(issue(errors[reply.error] || errors.control,unavailable?503:409),{reason:reply.error});
    }
    return reply;
  } finally { await rm(dir, {recursive:true,force:true}); }
}

export async function setup(action,{wake=false,lockCheck=false}={}) {
  if (process.platform !== 'darwin') return {installed:false, supported:false};
  const installed = await exists(helper);
  const state=await macState();
  if(lockCheck && state.locked)return {installed,supported:true,...state};
  const info={supported:true,...state,appFound:await exists('/Applications/ChatGPT.app') ||
    await exists(join(homedir(),'Applications','ChatGPT.app'))};
  if (action === 'setup') {
    if(info.locked)throw issue(errors.locked);
    if (!installed) {
      if (process.env.AIOS_CHATGPT_HELPER) throw issue('Check the configured helper on this Mac.');
      await exec(join(ROOT, 'bin/build-chatgpt-helper'), [directory], {timeout:150000})
        .catch(()=>{ throw issue('Could not build the helper. Check the Xcode Command Line Tools on the selected Mac.',503); });
    }
    await native({op:'access'});
  } else if (!installed) return {installed:false,...info};
  const health=await native({op:'health'});
  if(wake && health.trusted && health.running)Object.assign(info,await wakeDisplay(state));
  return {...info,installed:true,...health,appFound:info.appFound || health.running};
}

// Only a newly created regular download with the exact name from a ChatGPT
// file control can leave the device. Never open a caller-supplied file path.
// Leave Save As and overwrite prompts for the operator to handle on the Mac.
export async function collectDownload(name, click, folder=join(homedir(),'Downloads')) {
  if (!name || basename(name)!==name || /^[. ]|[\\/:\x00-\x1f]|[. ]$/u.test(name) || Buffer.byteLength(name)>240 ||
      await realpath(folder).catch(()=>null)!==folder) throw issue('Cannot verify the download folder or file name.');
  const path = join(folder, name);
  const info = () => lstat(path).catch(e=>{
    if (e.code!=='ENOENT') throw issue('Allow access to Downloads on the selected Mac.');
  });
  if (await info()) throw issue('That file name is already in Downloads on the Mac. Move the existing file before downloading again.');
  const started = Date.now();
  await click();
  let previous;
  for (let i=0; i<40; i++) {
    await delay(350);
    const file = await info();
    if (!file) continue;
    if (!file.isFile() || file.nlink!==1 || file.birthtimeMs < started-1 || file.uid!==process.getuid() ||
        file.size>128*1024**2) throw issue('Cannot verify this download. Check the file on the Mac.');
    if (file.size && previous?.ino===file.ino && previous.size===file.size && previous.mtimeMs===file.mtimeMs) {
      const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const checked = await fd.stat();
        if (!checked.isFile() || checked.nlink!==1 || checked.dev!==file.dev || checked.ino!==file.ino ||
            checked.size!==file.size || checked.mtimeMs!==file.mtimeMs) throw issue('The download changed. Check the Mac.');
        const bytes = Buffer.alloc(file.size);
        let offset=0;
        while (offset<bytes.length) {
          const {bytesRead} = await fd.read(bytes,offset,bytes.length-offset,offset);
          if (!bytesRead) throw issue('Download incomplete. Check the Mac.');
          offset+=bytesRead;
        }
        if ((await fd.stat()).ctimeMs!==checked.ctimeMs) throw issue('The download changed. Check the Mac.');
        return {name, bytes};
      } finally { await fd.close(); }
    }
    previous = file;
  }
  throw issue('No completed download was confirmed. Check for a Save dialog or a different Downloads location on the Mac.');
}

// Desktop's WebArea URL is app://-/index.html. The private Copy link menu
// command returns the actual thread UUID. Never use Share or publish a chat.
// Only inspect new clipboard content after our click, never a previous value.
export async function copiedChatLink(click) {
  const change = async()=> (await exec('/usr/bin/osascript',['-l','JavaScript','-e',
    'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.changeCount'],{timeout:2000})).stdout.trim();
  const before = await change();
  await click();
  for (let i=0;i<5;i++) {
    await delay(160);
    const after=await change();
    if (before===after) continue;
    if (+after!==+before+1)break;
    const {stdout}=await exec('/usr/bin/pbpaste',[],{timeout:1500,maxBuffer:4096});
    if (await change()===after && /^https:\/\/chatgpt\.com\/[^\s]+$/.test(stdout.trim())) return stdout.trim();
    break;
  }
  const failure=issue('Cannot verify the private chat link. Check the open conversation.');
  if(await change()===before)failure.reason='no-copy';
  throw failure;
}
