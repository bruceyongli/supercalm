import { route, readBody } from './server.js';
import { db } from './store.js';
import { TMUX, TOOL_PATH } from './config.js';
import { executionDeviceList } from './execution_routing.js';
import { executionNode, nodeRequest } from './execution_transport.js';
import { EXECUTION_NODE, migrationError } from './execution_identity.js';
import { authorizeDeviceSetup } from './execution_pair_authority.js';
import { workerRoot } from './execution_launch_home.js';
import { packages, runningTools, workerTools, stableVersion } from './execution_tools.js';
import { createRollout } from './tool_rollout.js';
import { checkAll } from './tool_updates.js';

const inventoryPath = '/api/execution/tools';
const invalid = () => migrationError('Choose a coding tool and device.', 'invalid-tool', 400);
async function input(req) {
  let body;
  try { body=JSON.parse((await readBody(req,1024)).toString('utf8')); } catch {}
  if (!body || Object.keys(body).length!==2 || typeof body.tool!=='string' || !Object.hasOwn(packages,body.tool)) throw invalid();
  return body;
}
function running() {
  return runningTools(db.prepare("SELECT id,tool,tmux FROM sessions WHERE execution_node=? AND tool IN ('codex','claude') AND status IN ('working','waiting') AND execution_dormant=0").all(EXECUTION_NODE),TMUX);
}

export function registerToolRoutes({handle,workerOnly}) {
  if (EXECUTION_NODE!=='local') {
    const runtime=workerTools({root:workerRoot(),path:TOOL_PATH,node:process.execPath});
    let scan;
    route('GET',inventoryPath,workerOnly(async ()=>{
      scan ||= Promise.all([running(),...Object.keys(packages).map(async tool=>[tool,await runtime.current(tool).catch(()=>null)])])
        .then(([sessions,...pairs])=>({device:EXECUTION_NODE,sessions,installed:Object.fromEntries(pairs)}))
        .finally(()=>{scan=null;});
      return scan;
    }));
    route('POST',inventoryPath,workerOnly(async req=>{
      const {tool,version}=await input(req);
      try { return await runtime.update(tool,version); }
      catch (error) {
        if (error.status) throw error;
        throw migrationError('Cannot verify this private runtime.', 'tool-path');
      }
    }));
    return;
  }

  const devices=()=>executionDeviceList().filter(d=>!d.local);
  const rollout=createRollout({devices,install:(id,tool,version)=>nodeRequest(executionNode(id),inventoryPath,
    {method:'POST',body:{tool,version},timeout:390000})});
  const pump=()=>rollout.tick().catch(()=>console.error('[aios] Cannot persist coding tool rollout'));
  setInterval(pump,10000).unref();
  const snapshot=()=>rollout.snapshot();
  route('GET','/api/tools/rollout',handle(snapshot));
  route('GET','/api/tools/devices',handle(async (_req,_params,url)=>{
    const [controller,rows]=await Promise.all([checkAll({force:url.searchParams.get('force')==='1'}),
      Promise.all(devices().map(async ({id,label,online})=>{
        if (!online) return {id,label,online};
        try {
          const data=await nodeRequest(executionNode(id),inventoryPath,{timeout:20000});
          if (data.device!==id || !data.installed || !Array.isArray(data.sessions)) throw invalid();
          return {id,label,online,installed:data.installed,sessions:data.sessions};
        } catch { return {id,label,online,error:'Could not read the installed versions.'}; }
      }))]);
    return {...snapshot(),devices:rows,latest:Object.fromEntries(controller.tools
      .filter(t=>Object.hasOwn(packages,t.id) && stableVersion(t.latest)).map(t=>[t.id,t.latest]))};
  }));
  route('POST','/api/tools/rollout',handle(async req=>{
    await authorizeDeviceSetup(req);
    const {device,tool}=await input(req);
    if (typeof device!=='string') throw invalid();
    const {tools}=await checkAll();
    const version=tools.find(t=>t.id===tool)?.latest;
    if (!stableVersion(version)) throw migrationError('Stable version unavailable. Refresh and retry.', 'tool-registry',503);
    const result=rollout.enqueue(device,tool,version);
    void pump();
    return result;
  }));
}
