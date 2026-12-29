// Shared controller/worker entry points. Session routes are proxied by execution_nodes to the
// session's current owner. No request accepts a filesystem path, command line or Git revision.
import { route, readBody, json } from './server.js';
import { db, getProject, getSession } from './store.js';
import { EXECUTION_NODE, migrationError, remoteSession } from './execution_identity.js';
import { executionDeviceList, assertExecutionAvailable } from './execution_routing.js';
import { workerAuthorized } from './execution_worker.js';
import { assertStorageSessionAvailable, assertStorageLaunchAvailable } from './storage_maintenance.js';
import { helperEnabled } from './project_helpers.js';
import { deviceInventory, localInventory } from './studio_capabilities.js';
import { createRun, listRuns, getRunBase, recoverTask, parallelCodingTools } from './studio_runs.js';
import { designerProfiles } from './designer_profiles.js';
import { agentDefaults } from './agent_defaults.js';
import { agentSetup } from './agent_setup.js';
import { connectCodingAgent } from './agent_runtime.js';
import { authorizeDeviceSetup } from './execution_pair_authority.js';
import { executionNode, nodeRequest } from './execution_transport.js';
import { sessionArtifactRoot } from './storage_continuation.js';
import { studioDesigns, readCanvas } from './studio_designs.js';
import { planWorkflow } from './studio_planner.js';
import { projectDevice } from '../web/workflow-plan.js';
import { studioWorkflows } from './studio_workflows.js';
import { sessionChanges } from './studio_changes.js';

const invalid = message => migrationError(message, 'studio-request', 400);
const handle = fn => async (req, res, params, url) => {
  try {
    if (EXECUTION_NODE !== 'local' && !await workerAuthorized(req)) throw migrationError('Controller authentication required.', 'execution-auth', 403);
    json(res, 200, await fn(req, params, url));
  } catch (error) {
    const publicCodes = ['agent-setup','pairing-operator-required','studio-request','studio-design','studio-workflow','review-unavailable','invalid-studio-run','studio-run-conflict','agent-unavailable','execution-auth','execution-device-offline'];
    const known = publicCodes.includes(error.code);
    json(res, error.status || 503, { code: known ? error.code : 'studio-unavailable',
      error: known ? error.message : 'Cannot verify the project or device. Check its connection, repository and storage, then retry.' });
  }
};
const connectPath='/api/execution/connect-agent';
async function localCanvas(id){
  assertExecutionAvailable(id);
  assertStorageSessionAvailable(id);
  const session=getSession(id);
  if(!session?.agent_profile || remoteSession(session))throw invalid('Check the canvas owner.');
  return {id,projectId:session.project_id,source:await readCanvas(sessionArtifactRoot(id))};
}
if (EXECUTION_NODE !== 'local') {
  route('GET','/api/execution/canvas/:id',handle((_req,{id})=>localCanvas(id)));
  route('GET', '/api/execution/studio-inventory', handle(localInventory));
  route('POST', connectPath,handle(async req=>{
    let data;
    try{data=JSON.parse((await readBody(req,256)).toString('utf8'));}catch{throw invalid('Choose an agent.');}
    if(data?.device!==EXECUTION_NODE)throw invalid('Check the selected device.');
    return connectCodingAgent(data.id);
  }));
}
if (EXECUTION_NODE === 'local') {
  route('GET', '/api/studio/capabilities', handle(async (_req, _params, url) => {
    const device = url.searchParams.get('device');
    const target = executionDeviceList().find(d => d.id === device);
    if (!target?.online || target.launchable === false) throw invalid('Choose a connected execution device.');
    const project = getProject(url.searchParams.get('project') || '');
    if (project?.lifecycle !== 'persistent') throw invalid('Choose a registered project.');
    const data=await deviceInventory(device);
    const pinned = project.launch_node || (project.execution_node !== EXECUTION_NODE && project.execution_node) || null;
    const mismatch = !!pinned && device !== pinned;
    const parallel = !mismatch && (!project.execution_node || project.execution_node === EXECUTION_NODE || !!project.launch_node);
    return { ...data, projectId: project.id, wiki: helperEnabled(project.id, 'wiki'), pinned, parallel,
      agents: inventoryAgents(data).map(agent => ({ ...agent, parallel:parallelCodingTools.includes(agent.runtime || agent.id),
        supported: !mismatch && (target.local || parallelCodingTools.includes(agent.runtime || agent.id)) })) };
  }));
  const profiles=designerProfiles(db);
  const defaults=agentDefaults(db);
  function inventoryAgents(data){
    const agents=[...data.agents];
    for(const profile of profiles.added()){
      const host=data.agents.find(agent=>agent.id===profile.runtime);
      let state=host?.state || 'unknown';
      try {profiles.resolve(profile.id);}catch{state='incompatible';}
      agents.push({...host,id:profile.id,runtime:profile.runtime,version:profile.version,state,
        skills:[...new Set([profile.skill,...(host?.skills || [])])]});
    }
    return agents;
  }
  const setup=req=>agentSetup({profiles,defaults,authorize:()=>authorizeDeviceSetup(req),
    device:id=>{
      if(!executionDeviceList().some(d=>d.id===id && d.online && d.launchable!==false))throw invalid('Choose a connected execution device.');
    },
    connectCode:(device,id)=>device===EXECUTION_NODE?connectCodingAgent(id):
      nodeRequest(executionNode(device),connectPath,{method:'POST',body:{device,id},timeout:360000})
  });
  route('GET','/api/studio/agents',handle(async (req,_params,url)=>{
    const device=url.searchParams.get('device');
    const snapshot=setup(req).snapshot();
    if (!device) return snapshot;
    const target=executionDeviceList().find(d=>d.id===device && d.online && d.launchable!==false);
    if (!target) return snapshot;
    const inventory=await deviceInventory(device).catch(()=>null);
    const installed=inventory && inventoryAgents(inventory).filter(a=>a.state==='installed').map(({id,version})=>({id,version,ok:true}));
    return {...snapshot,installed};
  }));
  route('POST','/api/studio/agents',handle(async req=>setup(req).submit(await studioRequest(req,4096))));
  const designs = studioDesigns({db, getProject, getSession});
  const flows = studioWorkflows({db, getProject, getSession, designs});
  route('GET', '/api/studio/design-session', handle((_req, _params, url) => {
    const id=url.searchParams.get('session'), related=flows.references(id);
    return {design:designs.reference(id),flow:related[0] || null,flows:related};
  }));
  route('GET', '/api/studio/workflows', handle((_req, _params, url) =>
    url.searchParams.get('overview')==='1' ? flows.overview() :
      flows.load(url.searchParams.get('project'), url.searchParams.get('id'))));
  route('POST', '/api/studio/workflows', handle(async req => {
    const request=await studioRequest(req,300000);
    if(request?.action==='plan'){
      const p=typeof request.projectId==='string' && getProject(request.projectId);
      return planWorkflow(request,p,defaults.tools());
    }
    if(['create','edit'].includes(request?.action) && request.device){
      const p=typeof request.projectId==='string' && getProject(request.projectId);
      const pinned=projectDevice(p);
      if(pinned && pinned!==request.device)throw invalid('Use the project’s registered device.');
      if(!pinned && !executionDeviceList().some(d=>d.id===request.device && d.launchable!==false))
        throw invalid('Choose a registered device.');
    }
    return flows.submit(request);
  }));
  route('GET', '/api/studio/designs', handle(async (_req, _params, url) => {
    if(url.searchParams.has('saved'))return {canvases:designs.saved(url.searchParams.get('project'))};
    const thread=url.searchParams.get('thread');
    const result=await designs.list(url.searchParams.get('project'),url.searchParams.get('id'),thread,url.searchParams.get('session'));
    if (result.thread) result.flows=flows.forDesign(result.projectId,result.thread);
    return result;
  }));
  async function studioRequest(req, limit) {
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '') || req.headers['x-aios-studio'] !== '1' ||
        ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) throw invalid('Start a request from SuperCalm.');
    let request;
    try { request = JSON.parse((await readBody(req, limit)).toString('utf8')); } catch { throw invalid('Check the request and its size.'); }
    assertStorageLaunchAvailable();
    return request;
  }
  route('POST', '/api/studio/designs', handle(async req => {
    const body=await studioRequest(req,300000);
    if(body?.action!=='sync')return designs.submit(body);
    const id=body.session, s=typeof id==='string' && getSession(id);
    if(!s?.agent_profile || !/^s_[a-zA-Z0-9_-]+$/.test(id))throw invalid('Choose a session with a canvas.');
    assertExecutionAvailable(id);
    const data=remoteSession(s) ? await nodeRequest(executionNode(s.execution_node),'/api/execution/canvas/'+id) : await localCanvas(id);
    const current=getSession(id);
    if(data.id!==id || data.projectId!==s.project_id || current?.execution_node!==s.execution_node)throw invalid('The workspace changed. Reload the session.');
    return designs.publish(id,s.project_id,data.source);
  }));
  route('GET', '/api/studio/runs', handle(() => ({ runs: listRuns(designs) })));
  route('GET', '/api/studio/runs/:id/draft', handle((_req, { id }) => recoverTask(id)));
  route('POST', '/api/studio/runs', handle(async req => ({run:await createRun(await studioRequest(req, 100000), designs, profiles)})));
}
route('GET', '/api/session/:id/changes', handle(async (_req, { id }) => {
  assertExecutionAvailable(id); assertStorageSessionAvailable(id);
  const session = getSession(id);
  if (!session || remoteSession(session)) throw invalid('No local checkout for this session.');
  if (!session.project_id) throw invalid('Register a Git project to review changes.');
  const project = getProject(session.project_id);
  const result = await sessionChanges({ session, project, base: getRunBase(id) });
  assertExecutionAvailable(id); assertStorageSessionAvailable(id);
  const current = getSession(id);
  if (!current || remoteSession(current) || current.execution_dormant || current.project_id !== session.project_id || current.worktree_path !== session.worktree_path || current.branch !== session.branch) throw invalid('The workspace changed. Reload the session.');
  return result;
}));
