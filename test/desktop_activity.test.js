import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {watchDesktopWork} from '../src/desktop/activity.js';

let clock=0,tick,result,fail;
const requests=[],children=[];
const id='managed',handle='verified',links=[{id,handle,seen:1}];
const working={links,session:{id,revision:'r1',status:'working'}};
const submit=watchDesktopWork(async body=>{
  requests.push(body);
  if(fail)throw fail;
  return result;
},{
  now:()=>clock,
  later(fn,ms){assert.equal(ms,12000);tick=fn;return {unref(){}};},
  launch(cmd,args){
    assert.equal(cmd,'/usr/bin/caffeinate');
    assert.deepEqual(args,['-di','-t','60','-w',String(process.pid)]);
    const child=Object.assign(new EventEmitter(),{unref(){},kill(){this.killed=true;}});
    children.push(child);
    return child;
  },
});
const call=(action,value)=>{result=value;return submit({action,id,handle});};
await call('directory',{links});
await call('read',{...working,links:[]});
await call('read',{...working,links:[{...links[0],parked:1}]});
await call('read',{links,session:{id,status:'ready'}});
assert.equal(children.length,0);
assert.equal(await call('reply',working),working);
const stale=tick;
await call('read',{links,unchanged:{id,status:'working'}});
await stale();
assert.equal(requests.length,6);
assert.equal(children.length,1);
result={away:true,links};
await submit({action:'read',id:'another'});
assert(!children[0].killed);
clock+=36000;
result=working;
await tick();
assert.equal(children.length,2);
assert(children[0].killed);
assert.equal(requests.at(-1).action,'read');
assert.equal(requests.at(-1).handle,handle);
result={links,session:{id,status:'ready'}};
await tick();
assert(children[1].killed);
for(const [action,value] of [['stop',result],['health',{health:{locked:true}}],['read',{away:true}],['park',{links}],['unlink',{links:[]}]]){
  await call('read',working);
  const child=children.at(-1);
  assert(!child.killed);
  await call(action,value);
  assert(child.killed,action);
}
await call('read',working);
fail=Object.assign(Error('Locked'),{status:423});
await assert.rejects(submit({action:'read',id}),{status:423});
assert(children.at(-1).killed);
assert.equal(requests.filter(r=>r.action==='reply').length,1);
console.log('Desktop activity · confirmed work, renewal, stale checks, idle, cancellation and lock passed');
