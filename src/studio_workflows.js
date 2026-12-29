// A workflow owns its decisions and the exact outputs handed downstream.
// Sessions keep their own lifecycle. Waiting, dismissal and exit never imply acceptance.
import { editImpact, isSource, orderSteps, projectDevice } from '../web/workflow-plan.js';
import { designerById } from '../web/agent-identity.js';
import { applyMigrations } from './migrations.js';
import { migrationError } from './execution_identity.js';
import { questionProjection } from './codex_question.js';
import { providerIssue } from '../web/provider-issue.js';

const bad = (message, status=409) => migrationError(message,'studio-workflow',status);
const uuid = id => typeof id==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
function field(value, max, optional=false) {
  if (optional && value == null) return '';
  if (typeof value!=='string' || (!optional && !value.trim()) || value.includes('\0') || value.length>max)
    throw bad('Check the required fields and their length.',400);
  return value.trim();
}
function sessionInfo(s) {
  const {id,title,status,category,stage,tool,model,effort,execution_node,branch,last_activity,started_at,revision,status_reason} = s;
  const q = questionProjection(s);
  return {id,title,status,category,stage,tool:s.agent_profile || tool,model,effort,execution_node,branch,last_activity,started_at,revision,status_reason,
    provider_issue:providerIssue(s.provider_issue), pending_input:q.pending_input,
    question:String(q.question || s.question || '').slice(0,1200), summary:String(s.summary || '').slice(0,1200)};
}
function sessionState(s) {
  if (!s || s.status==='error' || s.provider_issue?.phase==='blocked') return 'blocked';
  if (s.pending_input || (s.status==='waiting' && (['decision','action'].includes(s.category) || ['awaiting_approval','blocked'].includes(s.stage)))) return 'question';
  if (['starting','working'].includes(s.status) || s.provider_issue?.phase==='retrying') return 'running';
  if (s.status==='exited') return 'stopped';
  return 'waiting';
}
function ancestors(steps, step) {
  const ids = new Set(step.needs);
  for (let i=steps.length-1;i>=0;i--) if (ids.has(steps[i].id)) for (const prev of steps[i].needs) ids.add(prev);
  return ids;
}
const controllers = new WeakMap();
export function claimWorkflowLaunch(db, projectId, body, settings) {
  const service = controllers.get(db);
  if (!service) throw bad('Workflow service unavailable.',503);
  return service.claim(projectId,body,settings);
}

export function studioWorkflows({db,getSession,getProject,designs}) {
  applyMigrations(db,[{id:'studio.workflows.v1',description:'Project workflow steps and review history',up(db) {
    db.exec(`CREATE TABLE studio_workflows (
      id TEXT PRIMARY KEY, projectId TEXT NOT NULL, title TEXT NOT NULL, rev INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX studio_workflow_project ON studio_workflows(projectId,updatedAt DESC);
    CREATE TABLE studio_workflow_sessions (
      flow TEXT NOT NULL REFERENCES studio_workflows(id), step TEXT NOT NULL, sid TEXT NOT NULL,
      PRIMARY KEY(flow,step), UNIQUE(flow,sid)
    );
    CREATE INDEX studio_workflow_lookup ON studio_workflow_sessions(sid);`);
  }}]);
  const find=db.prepare('SELECT * FROM studio_workflows WHERE id=? AND projectId=?');
  const list=db.prepare('SELECT id,title,updatedAt FROM studio_workflows WHERE projectId=? ORDER BY updatedAt DESC,rowid DESC');
  const all=db.prepare('SELECT * FROM studio_workflows ORDER BY updatedAt DESC,rowid DESC');
  const recent=db.prepare(`SELECT f.id,f.projectId,f.title,l.step FROM studio_workflow_sessions l
    JOIN studio_workflows f ON f.id=l.flow WHERE sid=? AND f.projectId=? ORDER BY f.updatedAt DESC`);
  const byDesign=db.prepare(`SELECT f.id,f.title,f.projectId,f.rev,d.version,d.id designId,
    json_extract(f.data,'$.steps[0].feedback') feedback,
    CASE WHEN json_extract(f.data,'$.steps[0].completedAt') IS NULL THEN 'design'
         WHEN json_extract(f.data,'$.steps[1].completedAt') IS NULL THEN 'approval' ELSE 'design' END step,
    json_extract(f.data,'$.steps[1].completedAt') acceptedAt
    FROM studio_workflows f JOIN studio_designs d ON d.id=json_extract(f.data,'$.designId') AND d.projectId=f.projectId
    WHERE f.projectId=? AND d.root=? ORDER BY f.updatedAt DESC`);
  const pin=db.prepare('INSERT INTO studio_workflow_sessions VALUES (?,?,?)');
  const unpin=db.prepare('DELETE FROM studio_workflow_sessions WHERE flow=?');
  const design=db.prepare('SELECT id,root,parent,version,approvedAt,createdAt,brief,design FROM studio_designs WHERE projectId=? AND id=?');
  const designMeta=db.prepare(`SELECT version,root,json_extract(design,'$.engine') engine,json_extract(design,'$.skill') skill
    FROM studio_designs WHERE projectId=? AND id=?`);
  const history=db.prepare('SELECT id,parent FROM studio_designs WHERE projectId=? AND root=? ORDER BY version');
  const saving=new Set();
  const project = id => {
    if (typeof id!=='string' || getProject(id)?.lifecycle!=='persistent') throw bad('Choose a registered project.',404);
  };
  function read(projectId,id) {
    const row=uuid(id) && find.get(id,projectId);
    if (!row) throw bad('Workflow unavailable in this project.',404);
    const {data,...head}=row;
    return {...head,...JSON.parse(data)};
  }
  function owned(projectId,sid) {
    const s=typeof sid==='string' && getSession(sid);
    return s && s.project_id===projectId ? sessionInfo(s) : null;
  }
  function version(projectId,id) {
    const row=uuid(id) && design.get(projectId,id);
    if (!row) throw bad('Design unavailable in this project.');
    const {design:raw,...v}=row, {checks,engine,model,skill}=JSON.parse(raw);
    return {...v,checks,engine,model,skill,sessionId:designs.owner?.(v.root)};
  }
  // Rework may take several turns and canvas edits. Versions increase within
  // a thread, but a later version can be on a sibling branch.
  function revisions(rows,base) {
    const ids=new Set();
    for(const row of rows)if(row.parent===base || ids.has(row.parent))ids.add(row.id);
    return ids;
  }
  function forDesign(projectId,root) {
    const links=byDesign.all(projectId,root);
    let rows;
    for(const link of links)if(link.feedback){
      rows??=history.all(projectId,root);
      link.revisionIds=[...revisions(rows,link.designId)];
    }
    return links;
  }
  function evaluate(flow,lookup) {
    const done=new Set();
    return flow.steps.map(s=>{
      const waiting=s.needs.filter(id=>!done.has(id));
      const session=s.sid ? lookup(flow.projectId,s.sid) : null;
      let state;
      if (waiting.length) state='locked';
      else if (s.completedAt) state='done';
      else if (s.kind==='human') state='decision';
      else if (s.kind==='design') state='rework';
      else if (!s.sid) state='ready';
      else {
        state=sessionState(session);
        if (s.feedback && ['waiting','stopped'].includes(state)) state='rework';
      }
      if (state==='done') done.add(s.id);
      return {...s,session,waiting,state};
    });
  }
  function view(flow) {
    const v=flow.designId ? version(flow.projectId,flow.designId) : null;
    const steps=evaluate(flow,owned);
    for(const s of steps)s.upstream=[...ancestors(flow.steps,s)];
    return {...flow,steps,design:v};
  }
  // The controller owns the workflow and mirrors the sessions on each device.
  // Return only graph and inbox fields here. Fetch tasks, handoffs, history and
  // reports for the active workflow through the project-scoped detail route.
  function overview() {
    const items=[],projects=new Map(),sessions=new Map();
    function lookup(projectId,sid){
      // A session can appear in several workflows. Retain ownership checks on cache hits.
      if(!sessions.has(sid)){
        const s=getSession(sid);
        sessions.set(sid,s && {project:s.project_id,info:sessionInfo(s)});
      }
      const row=sessions.get(sid);
      return row?.project===projectId ? row.info : null;
    }
    for (const {data,...head} of all.iterate()) {
      const {projectId}=head;
      if(!projects.has(projectId))projects.set(projectId,getProject(projectId));
      const p=projects.get(projectId);
      if(p?.lifecycle!=='persistent')continue;
      const f={...head,...JSON.parse(data)};
      const devices=new Set();
      const steps=evaluate(f,lookup).map(({id,name,kind,needs,waiting,state,tool,effort,session})=>{
        if(session?.execution_node)devices.add(session.execution_node);
        return {id,name,kind,needs,waiting,state,tool,effort:session?.effort || effort,
          ...(session && {sid:session.id,revision:session.revision,device:session.execution_node,lastActivity:session.last_activity})};
      });
      const d=f.designId && designMeta.get(projectId,f.designId);
      const owner=d && designs.owner?.(d.root);
      const source=owner && lookup(projectId,owner);
      if(source?.execution_node)devices.add(source.execution_node);
      const target=projectDevice(p) || f.device;
      if(!devices.size && target)devices.add(target);
      const returns=[];
      for(const event of f.history.slice().reverse()){
        if(event.type==='return' && f.steps.some(s=>s.id===event.step) && !returns.some(r=>r.target===event.target) &&
           f.steps.some(s=>s.id===event.target && s.feedback===event.reason))
          returns.push({step:event.step,target:event.target});
      }
      items.push({...head,projectName:p.name || p.id,devices:[...devices],steps,returns,
        ...(d && {design:{version:d.version,engine:d.engine,skill:d.skill}})});
    }
    return {items};
  }
  function load(projectId,id) {
    project(projectId);
    const items=list.all(projectId);
    const selected=id || items[0]?.id;
    return {projectId,items,flow:selected ? view(read(projectId,selected)) : null};
  }
  function store(f) {
    const {id,projectId,title,rev,steps,designId,history,createdAt}=f;
    const now=Date.now(), data=JSON.stringify({steps,designId,history:history.slice(-150),createdAt,
      nextIndex:f.nextIndex,device:f.device,goal:f.goal});
    if (!rev) db.prepare('INSERT INTO studio_workflows VALUES (?,?,?,1,?,?)').run(id,projectId,title,now,data);
    else if (!db.prepare('UPDATE studio_workflows SET rev=rev+1,updatedAt=?,data=? WHERE id=? AND projectId=? AND rev=?')
      .run(now,data,id,projectId,rev).changes) throw bad('Workflow changed. Refresh it first.');
    unpin.run(id);
    for (const s of steps) if (s.sid) pin.run(id,s.id,s.sid);
  }
  function attach(f,s,sid) {
    const session=owned(f.projectId,sid);
    if (s.kind!=='agent' || !session || session.tool!==s.tool || f.steps.some(item=>item.sid===sid))
      throw bad('Choose a different session with the same tool in this project.');
    if ((s.model && session.model!==s.model) || (s.effort && session.effort!==s.effort))
      throw bad('The session configuration does not match this step.');
    s.sid=sid;
  }
  function editable({id,projectId,rev}){
    const f=read(projectId,id);
    if(f.rev!==rev || saving.has(id))throw bad('Workflow changed or a launch is in progress. Refresh first.');
    return f;
  }
  function plan(request) {
    const {id,projectId,title,designId,device,steps,goal}=request;
    if (!uuid(id) || !Array.isArray(steps) || !steps.length || steps.length>20) throw bad('Choose 1–20 steps and a workflow ID.',400);
    const old=request.action==='edit' ? editable(request) : null;
    if(!old && find.get(id,projectId))throw bad('This workflow already exists. Refresh to open it.');
    const now=Date.now(), previous=new Map(old?.steps.map(s=>[s.id,s]));
    const firstNew=old?.nextIndex ?? (old?.steps.filter(s=>!isSource(s)).length || 0);
    const f={id,projectId,title:field(title,100),designId:designId || null,steps:[],createdAt:old?.createdAt || now,
      rev:old?.rev,history:old?.history || [],nextIndex:firstNew,goal:field(goal,2000,true)};
    if(device)f.device=field(device,128);
    if (designId && designId===old?.designId)f.steps.push(...old.steps.filter(isSource));
    else if (designId) {
      const v=version(projectId,designId);
      f.steps.push({id:'design',name:'Design',kind:'design',needs:[],completedAt:v.createdAt,output:'Prototype v'+v.version},
        {id:'approval',name:'Design review',kind:'human',needs:['design'],checks:v.checks,task:'Confirm this version before implementation.',
          ...(v.approvedAt ? {completedAt:v.approvedAt,output:'Approved v'+v.version} : {})});
    }
    const nodes=steps.map((step,i)=>{
      const {name,kind,tool,needs,task,checks,model,effort,sid,point}=step || {};
      const key=step?.id ?? (!old ? 'n'+i : '');
      if(typeof key!=='string' || !/^n(0|[1-9]\d{0,7})$/.test(key) || (!previous.has(key) && Number(key.slice(1))<firstNew))
        throw bad('The step ID is unavailable. Refresh first.',400);
      if(!['agent','human'].includes(kind) || !Array.isArray(needs) || new Set(needs).size!==needs.length ||
          needs.length>20 || (designId && !needs.length) || kind==='human' && sid)
        throw bad('Choose valid inputs. Design workflows require approval.',400);
      f.nextIndex=Math.max(f.nextIndex,Number(key.slice(1))+1);
      const s={id:key,name:field(name,50),kind,needs,task:field(task,3000),checks:field(checks,1200,true)};
      if(point){
        if(![point.x,point.y].every(n=>Number.isInteger(n) && n>=0 && n<=12000))throw bad('Position is outside the canvas.',400);
        s.point={x:point.x,y:point.y};
      }
      if(kind==='agent'){
        if(!['codex','claude','pi','agy'].includes(tool) && !designerById(tool))throw bad('Unknown tool.',400);
        Object.assign(s,{tool,model:field(model,128,true),effort:field(effort,30,true)});
        if(sid)s.sid=field(sid,128);
      }
      return s;
    });
    let ordered;
    try{ordered=orderSteps(nodes,!!designId);}catch(e){throw bad(e.message,400);}
    const impact=old && editImpact(old,ordered,designId,f.goal);
    if(impact?.completed.length && request.confirmReset!==true)throw bad('Review the completed steps that will reopen first.');
    for(const s of ordered){
      const prior=previous.get(s.id);
      if(prior && !impact.changed.has(s.id)){
        f.steps.push({...prior,name:s.name,point:s.point});
        continue;
      }
      if(s.sid)attach(f,s,s.sid);
      f.steps.push(s);
    }
    const linked=f.steps.map(s=>s.sid).filter(Boolean);
    if(new Set(linked).size!==linked.length)throw bad('Use each session only once in a workflow.');
    if(old) {
      f.history.push({type:'edit',at:now,affected:[...impact.changed],output:[
        impact.removed.length && 'Removed '+impact.removed.map(s=>s.name).join(', '),
        impact.completed.length && 'Reset '+impact.completed.map(s=>s.name).join(', '),
        ...ordered.filter(s=>s.sid!==previous.get(s.id)?.sid).map(s=>s.name+' · '+(s.sid || 'New session'))
      ].filter(Boolean).join(' · ')});
    } else f.history.push({type:'created',at:now});
    return f;
  }
  function current({projectId,id,rev,step}) {
    const f=editable({id,projectId,rev});
    const s=f.steps.find(n=>n.id===step);
    if (!s) throw bad('Unknown workflow step.',400);
    const node=view(f).steps.find(n=>n.id===step);
    if (node.waiting.length) throw bad('Waiting for upstream handoffs.');
    return {f,s,node};
  }
  function update(req) {
    const {action,target,output,reason,sid,designId}=req;
    const {f,s,node}=current(req);
    const at=Date.now(), record={type:action,step:s.id,at};
    if (action==='approve' && node.state==='decision') {
      if (s.id==='approval') {
        if (f.designId!==designId) throw bad('Check the design version before approval.');
        const d=designs.submit({projectId:f.projectId,id:designId,action:'approve'}).design;
        s.output='Approved v'+d.version;
      } else s.output=field(output,2000,true) || 'Approved';
      s.completedAt=at;
      record.output=s.output;
    } else if (action==='link' && node.state==='ready') {
      attach(f,s,sid); record.sid=sid;
    } else if (action==='unlink' && s.sid && s.sid===sid && ['blocked','stopped','rework','waiting'].includes(node.state)) {
      if (node.session?.revision!==req.sessionRevision) throw bad('Session changed. Check its latest status first.');
      record.sid=s.sid;
      delete s.sid;
    } else if (action==='deliver' && s.kind==='agent' && ['waiting','rework','stopped'].includes(node.state)) {
      if (!node.session || node.session.id!==sid || node.session.revision!==req.sessionRevision)
        throw bad('Session changed. Check the latest report first.');
      s.output=field(output,3000);
      s.completedAt=at;
      record.output=s.output;
      delete s.feedback;
    } else if (action==='return' && node.state!=='done') {
      const prev=f.steps.find(n=>n.id===target);
      if (!prev?.completedAt || prev.kind==='human' || !node.upstream.includes(target)) throw bad('Choose a delivered upstream step.');
      record.target=target;
      record.reason=field(reason,1800);
      const reset=new Set([target]);
      for (const item of f.steps) {
        if (item.needs.some(id=>reset.has(id))) reset.add(item.id);
        if (!reset.has(item.id)) continue;
        delete item.completedAt;
        delete item.output;
        if (item.kind==='agent' && item.sid) item.feedback=item===prev ? record.reason : 'Input changed. Check the new handoff before resubmitting.';
      }
      prev.feedback=record.reason;
      record.affected=[...reset];
    } else if (action==='replace' && s.kind==='design' && node.state==='rework') {
      const v=version(f.projectId,designId);
      if (!revisions(history.all(f.projectId,v.root),f.designId).has(v.id)) throw bad('Choose a revision based on the returned design.');
      f.designId=v.id;
      s.completedAt=at; s.output='Prototype v'+v.version;
      delete s.feedback;
      f.steps.find(n=>n.id==='approval').checks=v.checks;
      record.output=s.output;
    } else throw bad('This action is not available for the current step.');
    f.history.push(record);
    return f;
  }
  function write(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const f=fn(); if(f)store(f); db.exec('COMMIT'); return f?.id; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  function submit(req) {
    project(req?.projectId);
    if(req.action==='delete'){
      write(()=>{
        const f=editable(req);
        unpin.run(f.id);
        db.prepare('DELETE FROM studio_workflows WHERE id=? AND projectId=? AND rev=?').run(f.id,f.projectId,f.rev);
      });
      return {deleted:req.id,projectId:req.projectId};
    }
    const id=write(()=>['create','edit'].includes(req.action) ? plan(req) : update(req));
    return load(req.projectId,id);
  }
  function claim(projectId,body,settings) {
    project(projectId);
    const {f,s,node}=current({...body.studioFlow,projectId});
    if (node.state!=='ready' || s.tool!==(body.profile || body.tool) || (f.designId || null)!==(body.studioDesign || null) ||
      (s.model && settings.model!==s.model) || (s.effort && settings.effort!==s.effort))
      throw bad('Check the step, tool, model and required inputs before launch.');
    saving.add(f.id);
    return {
      finish(session) {
        try {
          write(()=>{
            attach(f,s,session.id);
            f.history.push({step:s.id,type:'launch',at:Date.now(),sid:s.sid});
            return f;
          });
          return true;
        } catch { return false; }
        finally { saving.delete(f.id); }
      },
      cancel() { saving.delete(f.id); }
    };
  }
  function references(id) {
    const s=typeof id==='string' && getSession(id);
    return s?.project_id ? recent.all(id,s.project_id) : [];
  }
  const controller={overview,load,submit,claim,references,forDesign,reference:id=>references(id)[0] || null};
  controllers.set(db,controller);
  return controller;
}
