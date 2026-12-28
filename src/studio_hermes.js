// One isolated, text-only ACP turn. No user profile, editor capabilities, real
// provider credentials, project directory, CLI commands or tool calls cross it.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { access, constants, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { TOOL_PATH, DATA_DIR } from './config.js';
import { HELPER_MODEL } from './helper_model.js';

const path = TOOL_PATH.replaceAll('$HOME', homedir()).split(':').filter(isAbsolute).join(':') + ':/bin';
export async function hermesPath() {
  for (const dir of [...path.split(':'),join(homedir(),'.local/bin'),join(DATA_DIR,'agent-tools/hermes/bin')]) {
    const file = join(dir, 'hermes');
    try { await access(file, constants.X_OK); return file; } catch {}
  }
  return null;
}

// Explicitly load the reviewed community skill. A mutable user profile, a
// same-named project file or an unrelated skill must never supply instructions.
export const designSkillName = 'claude-design';
const reviewedSkills = new Set([
  '1582b0d49e48bdf937b2f555098484e0979cdfa285c6cc9fa329ba8e416d347a',
  // 1.1.0 with the upstream clarification that design-md is optional.
  '7f298ce7f6b6c8bec086821fde283f41b02b10b15caa587c739ad0fe80e96ce7',
]);
export const reviewedHermesSource = source => reviewedSkills.has(createHash('sha256').update(source).digest('hex'));
export async function designSkill() {
  const file = join(homedir(), '.hermes/hermes-agent/skills/creative', designSkillName, 'SKILL.md');
  const source = await readFile(file,'utf8').catch(()=>null);
  if (!source || !reviewedHermesSource(source)) return null;
  return {name:designSkillName,version:'1.1.0',source};
}
export const hermesDesignerAvailable = async () => !!await hermesPath() && !!await designSkill();

// Expose only the application's one bounded completion to Hermes. Never relay
// tools, plugin callbacks or provider error bodies, even if the CLI asks.
function completionServer(token, complete, fail, model) {
  let used = false;
  return createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token || !['/v1/chat/completions','/v1/models'].includes(req.url)) return res.writeHead(403).end();
    if (req.url === '/v1/models') return res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({data:[{id:model}]}));
    if (used || req.method !== 'POST') return res.writeHead(409).end();
    used = true;
    try {
      let data = '';
      for await (const chunk of req.setEncoding('utf8')) {
        data += chunk;
        if (data.length > 512000) throw Error('ACP request too large');
      }
      const { messages, stream } = JSON.parse(data);
      const content = await complete(messages);
      const reply = {id:'chatcmpl-studio', model, created:Math.floor(Date.now()/1000)};
      const message = {role:'assistant',content};
      if (stream) {
        res.writeHead(200, {'content-type':'text/event-stream'});
        for (const [delta, finish_reason] of [[message,null],[{},'stop']]) {
          res.write('data: ' + JSON.stringify({...reply,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]}) + '\n\n');
        }
        res.end('data: [DONE]\n\n');
      } else res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({...reply,object:'chat.completion',choices:[{index:0,message,finish_reason:'stop'}]}));
    } catch (error) { res.writeHead(502).end(); fail(error); }
  });
}

export async function hermesTurn(prompt, complete, signal, {binary, role, skill, model=HELPER_MODEL} = {}) {
  const executable = binary || await hermesPath();
  if (!executable) throw Error('Hermes unavailable');
  signal.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), 'studio-hermes-'));
  const token = randomUUID();
  let child, fail, completed = false;
  const server = completionServer(token, async messages => {
    const text = await complete(messages);
    completed = true;
    return text;
  }, err => fail?.(err),model);
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port + '/v1';
    const config = {model:{provider:'custom', default:model, base_url:base, api_key:token}, agent:{max_turns:1,tool_use_enforcement:false},
      memory:{memory_enabled:false,user_profile_enabled:false}, skills:{auto_load:false}, mcp_servers:{}};
    if (skill) {
      const path=join(dir,'skills/creative',['opendesign','impeccable'].includes(skill.name)?skill.name:designSkillName);
      await mkdir(path,{recursive:true,mode:0o700});
      await writeFile(join(path,'SKILL.md'),skill.source,{mode:0o600});
      role=skill.source+'\n\n'+role;
    }
    if (role) await writeFile(join(dir, 'SOUL.md'),role,{mode:0o600});
    await writeFile(join(dir, 'config.yaml'), JSON.stringify(config), {mode:0o600});
    signal.throwIfAborted();
    return await new Promise((resolve, reject) => {
      fail = reject;
      child = spawn(executable, ['acp'], { cwd:dir, stdio:['pipe','pipe','ignore'],
        env:{PATH:path,HOME:dir,HERMES_HOME:dir,TMPDIR:dir,LANG:'en_US.UTF-8',PYTHONDONTWRITEBYTECODE:'1',OPENAI_BASE_URL:base,OPENAI_API_KEY:token} });
      const stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop, {once:true});
      child.once('error', reject);
      child.stdin.on('error', reject);
      child.once('close', () => { signal.removeEventListener('abort', stop); reject(Error('Hermes disconnected')); });
      const send = obj => child.stdin.write(JSON.stringify({jsonrpc:'2.0',...obj}) + '\n');
      let sid, text = '', buffer = '', received = 0, step = 1;
      send({id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'原型设计复核',version:'1'}}});
      function receive(msg) {
        if (msg.method && msg.id != null) {
          if (msg.method === 'session/request_permission') send({id:msg.id,result:{outcome:{outcome:'cancelled'}}});
          else send({id:msg.id,error:{code:-32601,message:'No client tools'}});
          return;
        }
        if (msg.method) {
          const update = msg.params?.update;
          if (msg.method === 'session/update' && sid && msg.params.sessionId === sid && update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') text += update.content.text;
          return;
        }
        if (msg.id !== step || msg.error) throw Error('ACP protocol error');
        if (step++ === 1) {
          if (msg.result?.protocolVersion !== 1) throw Error('Unsupported ACP version');
          send({id:2,method:'session/new',params:{cwd:dir,mcpServers:[]}});
        } else if (msg.id === 2) {
          sid = msg.result?.sessionId;
          if (!sid || typeof sid !== 'string') throw Error('Missing ACP session');
          send({id:3,method:'session/prompt',params:{sessionId:sid,prompt:[{type:'text',text:prompt}]}});
        } else if (completed && msg.result?.stopReason === 'end_turn' && text.trim()) resolve(text);
        else throw Error('No finished ACP turn');
      }
      child.stdout.setEncoding('utf8').on('data', chunk => {
        if ((received += chunk.length) > 1024*1024) return reject(Error('ACP output limit'));
        const lines = (buffer + chunk).split('\n');
        buffer = lines.pop();
        try { for (const line of lines) if (line.trim()) receive(JSON.parse(line)); } catch (error) { reject(error); }
      });
    });
  } finally {
    server.close();
    server.closeAllConnections();
    if (child?.pid && child.exitCode == null && !child.signalCode) {
      const closed = new Promise(resolve => child.once('close', resolve));
      child.kill('SIGKILL');
      await closed;
    }
    await rm(dir, {recursive:true, force:true});
  }
}
