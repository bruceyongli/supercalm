import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as tick } from 'node:timers/promises';
import { ROOT } from '../src/config.js';
import { designModels, designRoute } from '../src/design_settings.js';
import { applyCatalog } from '../src/model_catalog.js';
import { studioDesigns } from '../src/studio_designs.js';
import { designerSessions } from '../src/design_threads.js';
import { runDesigner } from '../src/studio_designer.js';
import { designers, designerFor } from '../web/design-identity.js';

const db=new DatabaseSync(':memory:');
const projectId='p_self';
const engine='hermes', model='codex:gpt-5.5', effort='xhigh', context='Support one-handed use.';
const brief='Redesign the New session UX flow.';
const profiles={added:()=>designers,resolve:key=>({name:designerFor(key).skill,version:'fixture',source:'Fixture'})};
const draft='<style>body{color:white}</style><section data-screen="a"><button data-go="b">Launch</button></section><section data-screen="b"><button data-go="a">Back</button></section><checks>Check both screens</checks>';
const sheet='data:image/jpeg;base64,/9j/AAAA';
const requests=[];
const original=globalThis.fetch;
process.env.AIOS_PROXY_KEY='fixture';
globalThis.fetch=async(url,options)=>{
  const body=JSON.parse(options.body);
  requests.push({url,body});
  const text=requests.length===1?'repair this':draft;
  return Response.json({model:body.model,...(url.endsWith('/messages')?{content:[{type:'text',text}]}:{choices:[{message:{content:text}}]})});
};
const generate=args=>runDesigner(args,{
  turn:async(prompt,respond)=>respond([{role:'user',content:'compressed'}]),
  inspect:async()=>({sheet,results:[{issues:[]}]}),
});
const service=()=>studioDesigns({db,profiles,generate,hermes:async()=>true,host:async()=>({level:'healthy'}),
  getProject:id=>({id,path:id===projectId?ROOT:'/unrelated',name:'AIOS',lifecycle:'persistent'}),
  guidance:id=>id===projectId?'Team vocabulary':'Other vocabulary'});
try {
  const api=service();
  const open={id:randomUUID(),action:'open',projectId,engine,model,effort,context};
  for(const patch of [{model:'http://invalid'},{model:'codex:auto-review'},{model:'spark',effort},
    {effort:'max'},{includeProject:'yes'},{context:'x'.repeat(4001)},{context:[]},{engine:'spark'}])
    assert.throws(()=>api.submit({...open,...patch}),{status:400});
  assert.equal(designerSessions(db).length,0);
  api.submit(open);
  assert.throws(()=>api.submit({...open,effort:'low'}),{status:409});
  assert.throws(()=>api.submit({...open,context:''}),{status:409});
  const again=service();
  const blank=await again.list(null,null,open.id);
  assert.equal(blank.settings.model,model);
  assert.equal(blank.settings.effort,effort);
  assert.equal(blank.settings.context,context);
  assert.match(blank.projectContext.product,/New session/);
  assert.equal(again.context('p_else').product,'','a project name alone never selects AIOS');
  assert.equal(again.context('p_else').guidance,'Other vocabulary');
  assert.equal(requests.length,0);
  const create={id:randomUUID(),action:'create',thread:open.id,engine,brief,projectId};
  again.submit(create);
  await tick();
  const history=await again.list(null,null,open.id);
  assert.equal(history.job,null);
  assert.equal(history.design.effort,effort);
  assert.equal(history.design.modelKey,model);
  assert.equal(history.versions[0].effort,effort);
  assert.equal(history.session.title,'Redesign the New session UX flow');
  assert(!JSON.stringify(designerSessions(db)).includes(context));
  assert.equal(requests.length,3,'draft, repair and refinement');
  for(const {url,body} of requests){
    assert.equal(url,'http://127.0.0.1:8788/v1/chat/completions');
    assert.equal(body.model,'gpt-5.5');
    assert.equal(body.reasoning_effort,effort);
    assert.match(body.messages[0].content,/background data only/);
    const payload=JSON.stringify(body.messages[1]);
    for(const key of [context,brief,'Team vocabulary','SuperCalm','Launch opens Canvas','Canvas only','Add agent','Coding','Design'])assert(payload.includes(key),key);
    assert(!payload.includes('Other vocabulary'));
    assert(!payload.includes(ROOT));
  }
  const revise={...create,id:randomUUID(),engine:'opendesign',target:create.id,action:'revise',feedback:'Improve hierarchy',
    model:'claude:claude-opus-4-8',effort:'high',includeProject:false,context:'Only my notes'};
  again.submit(revise);
  await tick();
  assert.equal(requests.length,5);
  assert(!JSON.stringify(db.prepare('SELECT * FROM designer_threads').all()).includes(context));
  const {url,body}=requests.at(-1);
  assert.equal(url,'http://127.0.0.1:8789/v1/messages');
  assert.equal(body.output_config.effort,'high');
  assert.equal(body.messages[0].content[1].source.data,sheet.split(',')[1]);
  assert.match(body.messages[0].content[0].text,/Only my notes/);
  assert.doesNotMatch(body.messages[0].content[0].text,/Team vocabulary|one-handed|New session opens/);
  assert.equal(again.submit(revise).state,'done');
  assert.throws(()=>again.submit({...revise,effort:'medium'}),{status:409});
  const review={...create,id:randomUUID(),engine:'impeccable',target:revise.id,action:'review',
    model:'astra',effort:'low',image:sheet,includeProject:true,context};
  again.submit(review);
  await tick();
  assert.equal(requests.length,6);
  assert.equal(requests.at(-1).body.reasoning_effort,'low');
  assert.match(requests.at(-1).body.messages[1].content[0].text,/Team vocabulary/);
  const next=await again.list(null,null,open.id);
  assert.equal(next.design.reviews[0].effort,'low');
  assert.equal(next.design.model,'claude-opus-4-8');
  assert.equal(again.runSession('d_'+open.id,projectId).launchModel,model);
  assert.equal(again.runSession('d_'+open.id,projectId).launchEffort,effort);
  assert.equal((await again.list(projectId,create.id)).design.model,'gpt-5.5');
  await assert.rejects(again.list('p_else',null,open.id),{status:404});
  applyCatalog([{proxy:'codex',port:8788,inventoryFilter:'latest',models:[
    {id:'gpt-7-test',efforts:['low','high']},{id:'gpt-7-text',vision:false},{id:'codex-auto-review'},{id:'img',kind:'image'}]},
    {proxy:'claude',port:8789,up:false,models:[{id:'claude-sonnet-5'}]}]);
  assert.deepEqual(designModels().map(m=>m.id),['codex:gpt-7-test']);
  assert.throws(()=>designRoute('astra'),/supported model/);
  assert.throws(()=>designRoute('codex:gpt-7-test','medium'),/effort/);
  assert.equal(designRoute('codex:gpt-7-test','high').effort,'high');
} finally {
  globalThis.fetch=original;
  db.close();
}
console.log('Designer model, effort, project scope, context, all generation passes and replay passed');
