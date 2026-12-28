// Only inert, reviewed instructions enter a design turn. Registry rows, model
// suggestions and project files cannot supply executable commands or URLs.
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { designRoute } from './design_settings.js';
import { designers, designerFor } from '../web/design-identity.js';
import { designSkill, reviewedHermesSource } from './studio_hermes.js';
import { migrationError } from './execution_identity.js';
import { applyMigrations } from './migrations.js';

const od = 'https://raw.githubusercontent.com/nexu-io/open-design/ed27ee546ea8a3a99e8842dbf118c4ecce8073e1/plugins/_official/';
const imp = 'https://raw.githubusercontent.com/pbakaus/impeccable/4216d6b1d942f86182a098b63badabaff4019138/.hermes/skills/impeccable/';
const packs = {
  'hermes-claude-design': {
    urls:['https://raw.githubusercontent.com/NousResearch/hermes-agent/main/skills/creative/claude-design/SKILL.md'],
    accepts:reviewedHermesSource,
  },
  opendesign:{
    urls:['core-system-prompt.md','general-orchestration.md','task-profiles/prototype.md']
      .map(file=>od+'scenarios/od-next-strategy/assets/'+file)
      .concat(['discovery-question-form','direction-picker','todo-write'].map(name=>od+'atoms/'+name+'/SKILL.md')),
    hash:'f918858bdfbad1495f3cbd043bda65457311f372e03343d4efc10eb9f7e6e288',
    mode:'Use OD Next Prototype design guidance in the production phase. The submitted brief is the plan. SuperCalm handles files and rendering.',
  },
  impeccable:{
    urls:['SKILL.md',...['new-work','new-work-world','operate','mode-operate','polish','craft-floor'].map(name=>'reference/'+name+'.md')].map(file=>imp+file),
    hash:'24f1201057a39cd4ac75e33f07649cda8f970d869a76df180890a708f536d193',
    mode:'Use the supplied brief as the product context. Apply the bundled craft and polish references to the rendered workspace. SuperCalm handles browser checks.',
  },
};
const invalid=(message,status=400)=>migrationError(message,'agent-setup',status);
const digest=source=>createHash('sha256').update(source).digest('hex');
function checked(id, source) {
  const pack=packs[id];
  return typeof source==='string' && (pack.accepts ? pack.accepts(source) : digest(source)===pack.hash);
}

async function download(url,signal) {
  // Retry only the missing file. The official Contents API can still serve
  // the same revision when the raw content endpoint is unavailable.
  const [,owner,repo,ref,...file]=new URL(url).pathname.split('/');
  const contents='https://api.github.com/repos/'+owner+'/'+repo+'/contents/'+file.join('/')+'?ref='+ref;
  for (let attempt=0;attempt<3;attempt++) {
    try {
      if(attempt)await delay(attempt*600,undefined,{signal});
      const response=await fetch(attempt===1?contents:url,{signal:AbortSignal.any([signal,AbortSignal.timeout(18000)]),
        redirect:'error',headers:{accept:'application/vnd.github.raw+json'}});
      if(!response.ok){await response.body?.cancel();throw Error();}
      let bytes=0;
      const parts=[];
      for await(const chunk of response.body){
        bytes+=chunk.byteLength;
        if(bytes>128*1024)throw Error();
        parts.push(chunk);
      }
      return Buffer.concat(parts).toString('utf8');
    } catch {
      if(attempt===2 || signal.aborted)throw invalid('Could not fetch the verified profile from GitHub. Check connectivity and retry.',503);
    }
  }
}
export async function loadProfile(id) {
  if(!Object.hasOwn(packs,id))throw invalid('Unknown designer.');
  if(id==='hermes-claude-design'){
    const local=await designSkill();
    if(local)return local.source;
  }
  const signal=AbortSignal.timeout(65000);
  const urls=packs[id].urls,parts=[];
  let next=0;
  async function readFiles(){
    while(next<urls.length){
      const index=next++;
      parts[index]=await download(urls[index],signal);
    }
  }
  await Promise.all(Array.from({length:Math.min(urls.length,3)},readFiles));
  return parts.join('\n\n');
}

const registries=new WeakMap();
export const launchDesigners=db=>registries.get(db)?.added() || [];
export function designerProfiles(db,{load=loadProfile}={}) {
  applyMigrations(db,[{id:'designer.profiles.v1',description:'Opt-in design agents and their model defaults',up(db){
    db.exec(`CREATE TABLE designer_profiles (
      id TEXT PRIMARY KEY, version TEXT NOT NULL, source TEXT NOT NULL, model TEXT NOT NULL, addedAt INTEGER NOT NULL
    )`);
  }},{id:'designer.profiles.effort.v1',description:'Default reasoning effort per designer',up(db){
    db.exec('ALTER TABLE designer_profiles ADD COLUMN effort TEXT');
  }}]);
  const get=db.prepare('SELECT * FROM designer_profiles WHERE id=?');
  const list=db.prepare('SELECT id,version,model,effort FROM designer_profiles ORDER BY addedAt,rowid');
  const remove=db.prepare('DELETE FROM designer_profiles WHERE id=?');
  const configure=db.prepare('UPDATE designer_profiles SET model=?,effort=? WHERE id=?');
  const insert=db.prepare(`INSERT INTO designer_profiles(id,version,source,model,addedAt) VALUES(?,?,?,'spark',?)
    ON CONFLICT(id) DO UPDATE SET version=excluded.version,source=excluded.source`);
  function agent(id) {
    const d=designers.find(d=>d.id===id);
    if(!d)throw invalid('Choose a designer from the catalog.');
    return d;
  }
  function added(){
    return list.all().flatMap(r=>{
      const d=designers.find(d=>d.id===r.id && d.version===r.version);
      return d ? [{...d,model:r.model,effort:r.effort ?? (r.model==='astra'?'medium':null),defaultEngine:d.engine}] : [];
    });
  }
  function resolve(engine){
    const d=designerFor(engine);
    const row=d && get.get(d.id);
    if(!row || row.version!==d.version || !checked(d.id,row.source))
      throw invalid('This designer is unavailable. Add it from New session to continue.',409);
    const mode=packs[d.id].mode;
    return {name:d.skill,version:d.version,source:row.source+(mode?'\n\n'+mode:'')};
  }
  async function add(id){
    const d=agent(id);
    const prior=get.get(id);
    if(!prior || prior.version!==d.version || !checked(id,prior.source)){
      const source=await load(id);
      if(!checked(id,source))throw invalid('Profile contents changed. Verification failed and nothing was enabled.',409);
      insert.run(id,d.version,source,Date.now());
    }
  }
  function settings({action,id,model,effort}){
    const d=agent(id);
    if(action==='remove')remove.run(id);
    else if(action==='configure'){
      const route=designRoute(model,effort);
      resolve(d.engine);
      configure.run(model,route.effort,id);
    }else throw invalid('Choose a supported model.');
    return {designers:added()};
  }
  const service={added,resolve,add,settings};
  registries.set(db,service);
  return service;
}
