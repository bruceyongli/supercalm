// A design turn needs both chat and image input for the browser review.
// Only server-owned routes with a supported transport can appear here.
import { catalogMeta, listProxyModels, modelReasoningEfforts } from './model_catalog.js';
import { HELPER_MODEL } from './helper_model.js';
import { migrationError } from './execution_identity.js';

export const astraModel='gpt-6.3-astra';
const invalid=message=>migrationError(message,'studio-design',400);
const ports={codex:8788,claude:8789,gemini:8787,spark:8792};
function routes(){
  const models=listProxyModels({providers:Object.keys(ports),liveOnly:true});
  // The bootstrap catalog predates Astra. Keep old sessions usable before
  // discovery, but respect a live catalog removing a model or provider.
  if(catalogMeta().source==='static' && !models.some(m=>m.id===astraModel)){
    models.unshift({id:astraModel,modelLabel:'GPT-6.3 Astra',port:ports.codex,provider:'codex',providerLabel:'Codex',
      efforts:modelReasoningEfforts(astraModel),vision:true,kind:'chat'});
  }
  return models.flatMap(({provider,providerLabel,port,id,modelLabel,kind,vision,efforts})=>{
    if(!vision || kind!=='chat' || port!==ports[provider] || /auto-review|computer-use|codex-spark/i.test(id))return [];
    if(provider==='spark' && id!==HELPER_MODEL)return [];
    const key=provider==='spark'?'spark':provider==='codex' && id===astraModel?'astra':provider+':'+id;
    const levels=['claude','codex'].includes(provider) && efforts || [];
    return [{id:key,provider,providerLabel,modelLabel:modelLabel || id,model:id,efforts:levels,
      defaultEffort:levels.includes('medium')?'medium':levels[0] || null}];
  });
}
export const designModels=routes;
export function designRoute(key,effort){
  const route=routes().find(m=>m.id===key);
  if(!route)throw invalid('Choose a supported model with image input. Refresh to see available models.');
  const level=effort===undefined?route.defaultEffort:effort;
  if(!route.efforts.includes(level) && !(level===null && !route.efforts.length))throw invalid('Choose an effort supported by this model.');
  return {...route,port:ports[route.provider],effort:level};
}

export function designSettings({engine,model,effort,context='',includeProject=true}){
  if(typeof context!=='string' || context.length>4000 || context.includes('\0') || typeof includeProject!=='boolean')
    throw invalid('Check the project context and limit additional context to 4,000 characters.');
  const key=model===undefined?(engine.endsWith('-astra')?'astra':'spark'):model;
  if(engine==='spark' && key!=='spark')throw invalid('Spark direct only supports the Spark model.');
  const route=designRoute(key,effort);
  return {engine,model:key,effort:route.effort,context:context.trim(),includeProject};
}
