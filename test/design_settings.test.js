import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { designerProfiles, verifyProfile, launchProfile } from '../src/designer_profiles.js';
import { launchTools, agentDefaults } from '../src/agent_defaults.js';
import { projectSession, sessionStatusPayload } from '../src/session_projection.js';
import { cleanUserText } from '../src/story.js';
import { designers } from '../web/design-identity.js';

assert.equal(cleanUserText('<aios_session_hygiene>policy</aios_session_hygiene>\n<agent_profile>guide</agent_profile>\n<project_context>fixture</project_context>\n\n---\n\nNew session'),'New session');
const db=new DatabaseSync(':memory:');
const profiles=designerProfiles(db);
for(const d of designers){
  db.prepare('INSERT INTO designer_profiles(id,version,source,model,effort,addedAt) VALUES(?,?,?,?,?,?)')
    .run(d.id,d.version,'tampered','codex:'+launchTools()[0].model,'low',1);
}
const defaults=agentDefaults(db);
const find=id=>launchTools(db).find(t=>t.id===id);
const standard=find('codex');
for(const d of designers){
  const tool=find(d.id);
  assert.equal(tool.runtime,'codex');
  assert.equal(tool.workspace,'canvas');
  for(const field of ['models','efforts','fastMode','orchestrations','defaultOrchestration'])
    assert.deepEqual(tool[field],standard[field]);
  assert(!JSON.stringify(tool).includes('tampered'));
  assert.throws(()=>launchProfile(db,d.id,'claude'));
  assert.throws(()=>launchProfile(db,d.id,'codex'),/missing or has changed/);
  assert.throws(()=>verifyProfile({id:d.id,version:d.version,source:'tampered'},d.runtime));
  const s={id:'s_example',agent_profile:d.id,tool:'codex',model:standard.model,title:'Redesign New session'};
  for(const view of [projectSession(s),sessionStatusPayload(s)]){
    assert.equal(view.tool,'codex');
    assert.equal(view.workspace,'canvas');
    assert.equal(view.toolLabel,d.label);
    assert.equal(view.agent_profile,d.id);
    assert.equal(view.title,s.title);
    assert.equal(view.modelLabel,projectSession({...s,agent_profile:null}).modelLabel);
  }
  defaults.configure({action:'configure',id:d.id,model:standard.model,effort:'low'});
  assert.equal(find(d.id).defaultEffort,'low');
  assert.deepEqual(find('codex'),standard);
  assert.throws(()=>defaults.configure({action:'configure',id:d.id,model:'not-a-model',effort:null}));
  defaults.configure({action:'reset',id:d.id});
  assert.equal(find(d.id).defaultEffort,standard.defaultEffort);
  profiles.remove(d.id);
  assert.equal(find(d.id),undefined);
  assert.throws(()=>defaults.configure({action:'configure',id:d.id,model:standard.model,effort:'low'}));
}
db.close();
console.log('Shared launch defaults, profile identity, settings isolation and source verification passed');
