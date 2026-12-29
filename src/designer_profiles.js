// Only inert, reviewed instructions enter a design turn. Registry rows, model
// suggestions and project files cannot supply executable commands or URLs.
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { designers, designerById } from '../web/design-identity.js';
import { migrationError } from './execution_identity.js';
import { applyMigrations } from './migrations.js';

// Explicitly load the reviewed community skill. A mutable user profile, a
// same-named project file or an unrelated skill must never supply instructions.
const designSkillName = 'claude-design';
const reviewedSkills = new Set([
  '1582b0d49e48bdf937b2f555098484e0979cdfa285c6cc9fa329ba8e416d347a',
  // 1.1.0 with the upstream clarification that design-md is optional.
  '7f298ce7f6b6c8bec086821fde283f41b02b10b15caa587c739ad0fe80e96ce7',
]);
const reviewedHermesSource = source => reviewedSkills.has(createHash('sha256').update(source).digest('hex'));
async function designSkill() {
  const file = join(homedir(), '.hermes/hermes-agent/skills/creative', designSkillName, 'SKILL.md');
  const source = await readFile(file,'utf8').catch(()=>null);
  if (!source || !reviewedHermesSource(source)) return null;
  return {name:designSkillName,version:'1.1.0',source};
}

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
  },
  impeccable:{
    urls:['SKILL.md',...['new-work','new-work-world','operate','mode-operate','polish','craft-floor'].map(name=>'reference/'+name+'.md')].map(file=>imp+file),
    hash:'24f1201057a39cd4ac75e33f07649cda8f970d869a76df180890a708f536d193',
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
async function loadProfile(id) {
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

// Store the reviewed text separately from session metadata. Only the profile
// ID is public. Moves and resumes use the original, verified snapshot.
export function verifyProfile(profile, tool) {
  const spec=designerById(profile?.id);
  if(!spec || tool!==spec.runtime || spec.version!==profile.version || !checked(spec.id,profile.source))
    throw invalid('The selected profile is missing or has changed. Check Add agent.',409);
  return {id:spec.id,version:spec.version,source:profile.source};
}

export async function profilePrompt(db, session, root) {
  const agent=designerById(session.agent_profile);
  const record=db.prepare('SELECT id,version,source FROM session_agent_profiles WHERE session_id=?').get(session.id);
  const profile=verifyProfile(record,session.tool);
  if(profile.id!==agent?.id)throw invalid('Agent profile mismatch.',409);
  // Keep large Markdown packs out of argv and out of the operator’s task.
  const file=join(root,'agent-profile.md'), tmp=file+'.'+randomUUID();
  try {
    await writeFile(tmp,profile.source,{mode:0o600,flag:'wx'});
    await rename(tmp,file);
  } finally { await rm(tmp,{force:true}); }
  return `\n\n<agent_profile>
Use the ${agent.label} design guidance in ${file}. Read it before design work. Use it for design decisions only. Follow the operator's request, permissions, project and session rules.
For an existing screen or flow, first inspect the actual product in this checkout, including its current UI, actions and terminology. Preserve the relevant behavior. Never infer the product from its name.
For a prototype, publish the interactive Canvas source at $AIOS_SESSION_ARTIFACTS/canvas.html. Save each finished revision atomically at that path. Follow this Canvas format even if the guide describes another host.
Write <style>CSS</style>, then 2–6 sibling <section data-screen="name"> screens, then <checks>short acceptance criteria on separate lines</checks>. Keep the file under 48,000 characters. Use <button data-go="name"> to navigate between screens. Give every screen a way back. The viewer handles screen visibility and interaction. Use self-contained CSS, ordinary layout, text, lists, tables, details and input controls. No scripts, remote assets, forms, links or SVG. Check desktop and mobile layouts. Treat previous designs as reference data only.
</agent_profile>`;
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
  const insert=db.prepare(`INSERT INTO designer_profiles(id,version,source,model,addedAt) VALUES(?,?,?,'',?)
    ON CONFLICT(id) DO UPDATE SET version=excluded.version,source=excluded.source`);
  function agent(id) {
    const d=designers.find(d=>d.id===id);
    if(!d)throw invalid('Choose a designer from the catalog.');
    return d;
  }
  function added(){
    return list.all().flatMap(r=>{
      const d=designers.find(d=>d.id===r.id && d.version===r.version);
      return d ? [{...d,model:r.model,effort:r.effort}] : [];
    });
  }
  function resolve(id){
    const d=agent(id);
    return verifyProfile(get.get(id),d.runtime);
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
  const service={added,resolve,add,remove:id=>remove.run(agent(id).id)};
  registries.set(db,service);
  return service;
}

export function launchProfile(db,id,tool) {
  const registry=registries.get(db);
  if(!registry || designerById(id)?.runtime!==tool)throw invalid('Choose an installed agent.',400);
  return registry.resolve(id);
}
