import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { probeDesign } from '../src/design_probe.js';
import { runDesigner } from '../src/studio_designer.js';

const draft = `<style>button{padding:12px}</style><section data-screen="start"><button data-go="end">Inspect</button></section>
<section data-screen="end"><button data-go="start">Return</button></section><checks>Review both screens</checks>`;
const signal = AbortSignal.timeout(30000);
const phases=[],calls=[];
const request={engine:'hermes-astra',brief:'Try it',signal,progress:p=>phases.push(p)};
const fixture={
  turn:async(prompt,answer,signal,opts)=>{ calls.push({prompt,opts});return draft; },
  skillFor:async()=>({name:'claude-design',version:'fixture',source:'Test only'}),
  inspect:async()=>({sheet:'data:image/jpeg;base64,test',results:[{width:390,issues:calls.length===1?['overflow']:[]}]}),
};
const result=await runDesigner(request,fixture);
assert.equal(result.audit.selected,2);
assert.equal(result.skill,'claude-design');
assert.equal(result.audit.issues,0);
assert.deepEqual(phases,['draft','inspect','refine','verify']);
assert.equal(calls[0].opts.model,'gpt-6.3-astra');
assert.match(calls[1].prompt,/overflow/);
assert(!JSON.stringify(result).includes('base64'));
await assert.rejects(runDesigner(request,{...fixture,skillFor:async()=>null}),/reviewed/);
const original=await runDesigner(request,{...fixture,inspect:async()=>({sheet:'test',results:[{issues:calls.length===4?['broken link']:[]}]})});
assert.equal(original.audit.selected,1);
const browser=process.env.AIOS_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (await access(browser).then(()=>true,()=>false)) {
  const probe=await probeDesign({...result,css:result.css+'@media(max-width:500px){body{width:600px}button{background:#111;color:#222}}'},signal);
  assert.equal(probe.shots.length,6);
  assert.deepEqual(probe.results.map(row=>row.width),[1280,720,390]);
  assert.ok(probe.sheet.startsWith('data:image/jpeg;base64,'));
  assert.equal(probe.results[0].buttons,2);
  assert.equal(probe.results[0].issues.length,0);
  assert.equal(probe.results[1].issues.length,0);
  assert.match(probe.results[2].issues.join(),/horizontal overflow/);
  assert.match(probe.results[2].issues.join(),/low contrast/);
}
console.log('Hermes design passes, model selection, layout and navigation evidence passed');
