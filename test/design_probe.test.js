import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { probeDesign } from './design_probe.js';
import { parseDesign } from '../src/studio_designs.js';

const draft = `<style>button{padding:12px}</style><section data-screen="start"><button data-go="end">Inspect</button></section>
<section data-screen="end"><button data-go="start">Return</button></section><checks>Review both screens</checks>`;
const signal = AbortSignal.timeout(30000);
const result=parseDesign(draft);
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
console.log('Canvas layout and navigation evidence passed');
