import assert from 'node:assert/strict';
import { fleetBody, fleetOrigin, fleetFetch } from '../src/fleet_transport.js';
import { dictationContext, sparkTranscript, supportsEditing } from '../src/dictation.js';
import { createOmniInput } from '../src/omni_input.js';
import { omniHttpError } from '../src/omni_client.js';
import { OmniASR } from '../web/vendor/omni/omni-asr.mjs';
import { dictationPreview, openDictation } from '../web/dictation.js';
import { joinSpeech } from '../web/common.js';
import { allowed } from '../web/direct-protocol.js';

const a = {}, b = {};
const body = { model: 'qwen38-flash-next-nvfp4', messages: [], cache_salt: 'client' };
const first = fleetBody(8792, body, a);
assert.notEqual(first.cache_salt, body.cache_salt);
assert.equal(first.cache_salt, fleetBody(8792, body, a).cache_salt);
assert.notEqual(first.cache_salt, fleetBody(8792, body, b).cache_salt);
assert.notEqual(fleetBody(8792, body).cache_salt, fleetBody(8792, body).cache_salt);
assert.equal(fleetBody(8788, body), body);
assert.equal(fleetOrigin(8788), 'http://127.0.0.1:8788');
process.env.AIOS_SPARK_ROUTE = 'loopback';
assert.equal(fleetOrigin(8792), 'http://127.0.0.1:8792');
await assert.rejects(fleetFetch('http://192.168.31.73:8792/v1/models', {}, async (_, init) => {
  assert.equal(init.redirect, 'error');
  return new Response('{}', { headers: { 'X-Spark-Ingress': 'bb1-compat' } });
}), /LAN ingress/);
assert.equal(allowed('GET','/aios/api/voice/dictation?agent=codex'),true);
assert.equal(allowed('POST','/aios/api/voice/dictation'),false);
const context = dictationContext({ session: { title: '话'.repeat(300), tool: 'Codex' }, project: { name: '测'.repeat(60) } });
assert.equal(context.topic.length, 180);
assert.ok(context.vocabulary.every(word => word.length <= 48));
const hints = dictationContext({ project: {name:'supercalm'}, agent:'codex',
  session:{title:'检查Spark的webrtc，别加Sparkle', tool:'claude', execution_node:'bb3'} });
assert.deepEqual(hints.vocabulary, ['SuperCalm', 'Claude Code', 'bb3', 'Spark', 'WebRTC']);
assert.deepEqual(dictationContext({agent:'codex'}).vocabulary, ['SuperCalm','Codex']);
assert.deepEqual(dictationContext({agent:'unknown', extra:'Sparkle',session:{execution_node:'local'}}).vocabulary, ['SuperCalm']);
assert.ok(dictationContext({extra:'Omni Spark WebRTC Tailscale Qwen Nano '.repeat(30)}).vocabulary.length <= 24);
assert.equal(supportsEditing({ extensions: { dictation: { modes:['dictation'] } } },'dictation'), false);
assert.equal(supportsEditing({ extensions: { dictation: { protocol:'omni-edit-v1', modes:['dictation'] } } }, 'dictation'), true);
const result = sparkTranscript({ text:'', raw_text:'noise', polished_text:'old', edit_calls:1 }, 'dictation');
assert.equal(result.text,'');
assert.equal(result.raw_text,'noise');
assert.equal(result.edit_calls,1);
const backlog = omniHttpError({status:429,headers:{'retry-after':'2'},body:Buffer.from('{"detail":{"code":"asr_backlog"}}')});
assert.equal(backlog.asrBacklog,true);
assert.equal(backlog.retryAfterMs,2000);

const id = 'bc'.repeat(16);
const options = { client_session_id: 'ab'.repeat(16), asr_only:true, continuous:true, processing:'dictation' };
const calls = [];
const input = createOmniInput({
  prepareDictation: async () => ({ dictation:true, alive:()=>true, context, language:'auto' }),
  released() {},
  request: async (method,path,{body}) => {
    calls.push({method,path,body});
    return {status:200,body:Buffer.from(JSON.stringify({session_id:id,protocol:'omni-voice-stream-v1',
      asr_only:true,continuous:true,processing:'dictation',input_mode:'asr-only',max_audio_seconds:600}))};
  },
});
await assert.rejects(input.start({...options,context:{topic:'untrusted'}}),/server-owned/);
await assert.rejects(input.start({...options,voiceId:'v_other'}),/server-owned/);
await input.start(options);
await input.start(options);
assert.equal(calls.length,1);
assert.deepEqual(calls[0].body,{...options,context,model:'omni-voice',app_id:'supercalm',language:'auto'});
await assert.rejects(input.start({...options,processing:'raw'}),/identity changed/);
await input.control(id,'DELETE','',{});

let shown;
const asr = new OmniASR({processing:'dictation',onEdit:e=>show(e)});
const show = dictationPreview(asr,text=>{shown=text;});
const data = {asr_only:true,segment_id:0,revision:3};
asr.event('transcript_final',{...data,text:'Um, do not restart.'});
asr.event('polish_final',{...data,text:'Do not restart.'});
asr.event('polish_partial',{...data,revision:1,text:'stale'});
assert.equal(shown,'Do not restart.');
assert.equal(asr.confirmedText,'Um, do not restart.');
const done = {...data,text:shown,llm_calls:0,tts_calls:0,audio_frames:0,edit_calls:1};
assert.throws(()=>asr.event('done',done),/completion/);
asr.event('document_final',done);
assert.ok(!asr.finished);
assert.throws(()=>asr.event('done',{...done,llm_calls:1}),/completion/);
asr.event('done',done);
assert.equal((await asr.done).text,'Do not restart.');

const chunks = ['然后就是命', '令的处理，', '需要确认。'];
const live = { segments: chunks.slice(0, 2), draft: chunks[2] };
const preview = dictationPreview(live, text => { shown = text; });
preview();
assert.equal(shown, '然后就是命令的处理，需要确认。');
preview({ segment_id: 1, revision: 3, text: '令的执行，' });
preview({ segment_id: 1, revision: 1, text: 'stale' });
assert.equal(shown, '然后就是命令的执行，需要确认。');
assert.equal(joinSpeech(['Please', 'check this', ', thanks.']), 'Please check this, thanks.');
assert.equal(joinSpeech(['Summary', '- One', '- Two']), 'Summary\n- One\n- Two');

// Exercise the composer adapter with SDK events, without a microphone or network.
const listen = OmniASR.prototype.listen;
let take;
OmniASR.prototype.listen = async function () { take = this; };
try {
  const finish = await openDictation({ processing:'dictation', signal:new AbortController().signal,
    preview:text=>{shown=text;}, interrupted:assert.fail });
  chunks.forEach((text,segment_id)=>take.event('transcript_final',{...data,segment_id,text}));
  assert.equal(shown,'然后就是命令的处理，需要确认。');
  const text = '命令的处理需要确认。\n\n明天十点半\n\n- 只检查两台设备\n- 不要重启';
  take.event('document_final',{...data,text});
  take.event('polish_final',{...data,text:'late'});
  assert.equal(shown,text);
  assert.equal(take.settled,undefined);
  assert.throws(()=>take.event('done',done),/completion/);
  take.event('done',{...done,text});
  assert.deepEqual(await finish(), {text, rejected:undefined, raw_text:chunks.join('\n\n')});
} finally { OmniASR.prototype.listen = listen; }
console.log('Spark transport, live dictation, edit revisions and isolated ASR passed');
