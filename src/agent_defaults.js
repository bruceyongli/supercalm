// Explicit preferences for interactive launches. Never change a CLI's own
// configuration, the server's automation defaults or an existing session.
import { launchDesigners } from './designer_profiles.js';
import { HELPER_MODEL } from './helper_model.js';
import { TOOL_IDS, TOOLS } from './session_tools.js';
import { defaultEffortForModel, effortsForModel, toolEffortVocabulary } from './model_efforts.js';
import { migrationError } from './execution_identity.js';
import { applyMigrations } from './migrations.js';

export function validToolChoice(id, {model,effort}) {
  if (!TOOL_IDS.includes(id) || typeof model!=='string' || model.length>160) return false;
  const tool=TOOLS[id];
  if ((model || null)!==tool.model && !(tool.models || []).some(m=>m.id===model)) return false;
  const levels=effortsForModel(id,model);
  return levels.length ? levels.includes(effort) : effort===null;
}

const stores=new WeakMap();
export function agentDefaults(db) {
  if (stores.has(db)) return stores.get(db);
  applyMigrations(db,[{id:'studio.launch.preferences.v1',description:'Explicit agent choices in the session launcher',up(db){
    db.exec('CREATE TABLE studio_launch_preferences (id TEXT PRIMARY KEY, model TEXT NOT NULL, effort TEXT)');
  }},{id:'studio.launch.hidden.v1',description:'Hide a CLI from New session without uninstalling it',up(db){
    db.exec('CREATE TABLE studio_hidden_agents (id TEXT PRIMARY KEY)');
  }}]);
  const hidden=db.prepare('SELECT id FROM studio_hidden_agents');
  const read=db.prepare('SELECT id,model,effort FROM studio_launch_preferences');
  const save=db.prepare('INSERT OR REPLACE INTO studio_launch_preferences(id,model,effort) VALUES(?,?,?)');
  const remove=db.prepare('DELETE FROM studio_launch_preferences WHERE id=?');
  const configured = new Set(read.all().map(row=>row.id));
  // Carry over choices made before profiles joined the CLI catalog. Keep the
  // original record intact, but never reapply an old preference after Reset.
  for (const agent of launchDesigners(db)) {
    if (!agent.model || configured.has(agent.id)) continue;
    const model=agent.model==='astra'?'gpt-6.3-astra':agent.model==='spark'?HELPER_MODEL:agent.model.replace(/^[a-z]+:/,'');
    const effort=agent.effort ?? defaultEffortForModel(agent.runtime,model);
    // The live catalog may still be loading at boot. Validate on display.
    save.run(agent.id,model,effort);
  }
  const service={
    tools:()=>launchTools(db),
    list:()=>read.all(),
    hidden:()=>new Set(hidden.all().map(row=>row.id)),
    listRuntime(id,visible){
      if (!TOOL_IDS.includes(id)) throw migrationError('Choose an available agent.','agent-setup',400);
      db.prepare(visible?'DELETE FROM studio_hidden_agents WHERE id=?':'INSERT OR IGNORE INTO studio_hidden_agents(id) VALUES(?)').run(id);
    },
    configure({id,model,effort,action}){
      const profile=launchDesigners(db).find(agent=>agent.id===id);
      if (action==='reset' && (profile || TOOL_IDS.includes(id))) {
        remove.run(id);
        if(profile)db.prepare("UPDATE designer_profiles SET model='',effort=NULL WHERE id=?").run(id);
      }
      else if (action==='configure' && validToolChoice(profile?.runtime || id,{model,effort})) save.run(id,model,effort);
      else throw migrationError('Check the model and effort for this agent.','agent-setup',400);
      return {tools:launchTools(db)};
    },
  };
  stores.set(db,service);
  return service;
}

export function launchTools(db, {hidden=false}={}) {
  const prefs=stores.get(db);
  const excluded=prefs?.hidden() || new Set();
  const agents=TOOL_IDS.filter(id=>excluded.has(id)===hidden).map(id=>({id}));
  if(!hidden)agents.push(...launchDesigners(db));
  const saved=prefs?.list() || [];
  return agents.map(agent=>{
    const id=agent.runtime || agent.id;
    const t=TOOLS[id];
    const choice=saved.find(row=>row.id===agent.id && validToolChoice(id,row));
    const models=(t.models || []).map(model=>({...model,efforts:effortsForModel(id,model.id),defaultEffort:defaultEffortForModel(id,model.id)}));
    const selected=choice && models.find(m=>m.id===choice.model);
    return {
      id:agent.id, label:agent.label || t.label, color:t.color, models,
      ...(agent.runtime && {runtime:agent.runtime, workspace:agent.workspace, role:agent.role}),
      model:choice?.model || t.model, modelLabel:selected?.modelLabel || selected?.label || t.modelLabel,
      efforts:toolEffortVocabulary(id), defaultEffort:choice?.effort ?? defaultEffortForModel(id,t.model),
      ...(choice && {configured:true}), fastMode:!!t.fastMode,
      orchestrations:t.orchestrations || [], defaultOrchestration:t.defaultOrchestration ?? null,
    };
  });
}
