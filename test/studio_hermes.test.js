// A real stdio round trip with a disposable ACP peer. No model or installed CLI required.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hermesTurn } from '../src/studio_hermes.js';
const dir = await mkdtemp(join(tmpdir(),'studio-acp-'));
const binary = join(dir,'peer.mjs');
try {
  await writeFile(binary,`#!${process.execPath}
import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {readFile} from 'node:fs/promises';
const send = obj=>console.log(JSON.stringify({jsonrpc:'2.0',...obj}));
assert.equal(process.argv[2],'acp');
assert.equal(process.env.AIOS_SESSION_ID,undefined);
assert.equal(process.env.HOME,process.env.HERMES_HOME);
const role=await readFile(process.env.HOME+'/SOUL.md','utf8');
const sessionId='designer';
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params,result}=JSON.parse(line);
  if(method==='initialize') send({id,result:{protocolVersion:1}});
  if(method==='session/new') {
    assert.deepEqual(params.mcpServers,[]);
    send({id,result:{sessionId}});
  }
  if(method==='session/prompt') {
    const content=params.prompt[0].text;
    if(content==='stall') continue;
    const url=process.env.OPENAI_BASE_URL+'/chat/completions';
    const options={method:'POST',body:JSON.stringify({messages:[{role:'system',content:role},{role:'user',content}],tools:[{}]})};
    assert.equal((await fetch(url,options)).status,403);
    options.headers={authorization:'Bearer '+process.env.OPENAI_API_KEY};
    const response=await (await fetch(url,options)).json();
    assert.equal((await fetch(url,options)).status,409);
    const update={sessionUpdate:'agent_message_chunk',content:{type:'text',text:response.choices[0].message.content}};
    send({method:'session/update',params:{sessionId:'unrelated',update}});
    send({method:'session/update',params:{sessionId,update}});
    send({id:10,method:'session/request_permission',params:{sessionId}});
  }
  if(id===10) {
    assert.equal(result.outcome.outcome,'cancelled');
    send({id:3,result:{stopReason:'end_turn'}});
  }
}
`,{mode:0o700});
  const options={binary,role:'Designer'};
  let calls=0;
  const text=await hermesTurn('Brief',async messages=>{
    calls++;
    assert.deepEqual(messages.map(m=>m.content),['Designer','Brief']);
    return 'Only the expected reply';
  },AbortSignal.timeout(10000),options);
  assert.equal(text,'Only the expected reply');
  assert.equal(calls,1);
  await assert.rejects(hermesTurn('stall',assert.fail,AbortSignal.timeout(150),options),e=>e.name==='TimeoutError');
  assert((await stat(binary)).isFile());
  console.log('Hermes ACP isolation, single-use model bridge, denied tools and timeout passed');
} finally { await rm(dir,{recursive:true,force:true}); }
