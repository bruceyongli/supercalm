// Explicit preferences for interactive launches. Never change a CLI's own
// configuration, the server's automation defaults or an existing session.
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
  }}]);
  const read=db.prepare('SELECT id,model,effort FROM studio_launch_preferences');
  const save=db.prepare('INSERT OR REPLACE INTO studio_launch_preferences(id,model,effort) VALUES(?,?,?)');
  const remove=db.prepare('DELETE FROM studio_launch_preferences WHERE id=?');
  const service={
    list:()=>read.all(),
    configure({id,model,effort,action}){
      if (action==='reset' && TOOL_IDS.includes(id)) remove.run(id);
      else if (action==='configure' && validToolChoice(id,{model,effort})) save.run(id,model,effort);
      else throw migrationError('Check the model and effort for this agent.','agent-setup',400);
      return {tools:launchTools(db)};
    },
  };
  stores.set(db,service);
  return service;
}

export function launchTools(db) {
  const saved=stores.get(db)?.list() || [];
  return TOOL_IDS.map(id=>{
    const t=TOOLS[id];
    const choice=saved.find(row=>row.id===id && validToolChoice(id,row));
    const models=(t.models || []).map(model=>({...model,efforts:effortsForModel(id,model.id),defaultEffort:defaultEffortForModel(id,model.id)}));
    const selected=choice && models.find(m=>m.id===choice.model);
    return {
      id, label:t.label, color:t.color, models,
      model:choice?.model || t.model, modelLabel:selected?.modelLabel || selected?.label || t.modelLabel,
      efforts:toolEffortVocabulary(id), defaultEffort:choice?.effort ?? defaultEffortForModel(id,t.model),
      ...(choice && {configured:true}), fastMode:!!t.fastMode,
      orchestrations:t.orchestrations || [], defaultOrchestration:t.defaultOrchestration ?? null,
    };
  });
}
