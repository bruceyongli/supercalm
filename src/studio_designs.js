// The controller owns design drafts. A device is chosen only for the coding
// handoff. Each revision is a new row; approval belongs to exactly one row.
import { createHash } from 'node:crypto';
import { migrationError } from './execution_identity.js';
import { hermesPath } from './studio_hermes.js';
import { designBrowserAvailable } from './design_probe.js';
import { designModels, designSettings, designRoute } from './design_settings.js';
import { designContext } from './design_context.js';
import { runDesigner, parseDesign } from './studio_designer.js';
import { designThreads } from './design_threads.js';
import { sampleHostResources } from './resource_usage.js';
import { designerFor } from '../web/design-identity.js';
import { designerProfiles } from './designer_profiles.js';

const invalid = (message, status = 400) => migrationError(message, 'studio-design', status);
const canRunHermes = async () => await hermesPath() && await designBrowserAvailable();
const validId = id => typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
function required(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw invalid('Check the length and content of the brief.');
  return value.trim();
}

// Pin only an explicitly selected, approved version in the original project.
// A link write failure after launch must never suggest starting a second session.
export function prepareDesignHandoff(db, projectId, designId) {
  if (!validId(designId) || typeof projectId !== 'string' ||
      !db.prepare('SELECT 1 FROM studio_designs WHERE projectId=? AND id=? AND approvedAt IS NOT NULL').get(projectId,designId)) {
    throw invalid('Choose an approved design in this project.',409);
  }
  const record = db.prepare('INSERT INTO studio_design_sessions (sessionId,designId,createdAt) VALUES (?,?,?)');
  return session => {
    try {
      if (session?.project_id !== projectId || !session.id) throw Error('Project changed');
      record.run(session.id,designId,Date.now());
      return true;
    } catch { return false; }
  };
}

export function studioDesigns({db, getProject, guidance=()=>'', getSession = () => null, generate = runDesigner, host = sampleHostResources, hermes = canRunHermes, profiles = designerProfiles(db), notify = () => {}}) {
  db.exec(`CREATE TABLE IF NOT EXISTS studio_designs (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL, root TEXT NOT NULL, parent TEXT,
    version INTEGER NOT NULL, brief TEXT NOT NULL, feedback TEXT NOT NULL, createdAt INTEGER NOT NULL,
    design TEXT NOT NULL, approvedAt INTEGER, fingerprint TEXT NOT NULL, UNIQUE(root,version)
  );
  CREATE INDEX IF NOT EXISTS studio_design_recent ON studio_designs(projectId,createdAt DESC);
  CREATE TABLE IF NOT EXISTS studio_design_reviews (
    id TEXT PRIMARY KEY, designId TEXT NOT NULL REFERENCES studio_designs(id), createdAt INTEGER NOT NULL,
    report TEXT NOT NULL, fingerprint TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS studio_design_sessions (
    sessionId TEXT PRIMARY KEY, designId TEXT NOT NULL REFERENCES studio_designs(id), createdAt INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS studio_design_sessions_recent ON studio_design_sessions(designId,createdAt DESC);
  CREATE INDEX IF NOT EXISTS studio_design_reviews_recent ON studio_design_reviews(designId,createdAt DESC);`);
  const find = db.prepare('SELECT * FROM studio_designs WHERE projectId=? AND id=?');
  const recent = db.prepare('SELECT id,root,parent,version,substr(brief,1,80) AS title,createdAt,approvedAt FROM studio_designs WHERE projectId=? ORDER BY createdAt DESC,rowid DESC LIMIT 100');
  const reviews = db.prepare('SELECT id,createdAt,report FROM studio_design_reviews WHERE designId=? ORDER BY createdAt DESC LIMIT 8');
  const linked = db.prepare('SELECT sessionId,createdAt FROM studio_design_sessions WHERE designId=? ORDER BY createdAt DESC LIMIT 12');
  const forSession = db.prepare(`SELECT d.id,d.root,d.version,d.projectId FROM studio_design_sessions l
    JOIN studio_designs d ON d.id=l.designId WHERE l.sessionId=? AND d.projectId=? AND d.approvedAt IS NOT NULL`);
  const approve = db.prepare('UPDATE studio_designs SET approvedAt=coalesce(approvedAt,?) WHERE projectId=? AND id=?');
  const save = db.prepare(`INSERT INTO studio_designs (id,projectId,root,parent,version,brief,feedback,createdAt,design,fingerprint)
    VALUES (?,?,?,?,(SELECT coalesce(max(version),0)+1 FROM studio_designs WHERE root=?),?,?,?,?,?)`);
  const saveReview = db.prepare('INSERT INTO studio_design_reviews VALUES (?,?,?,?,?)');
  const receipt = db.prepare('SELECT id,fingerprint FROM studio_designs WHERE id=? UNION ALL SELECT designId,fingerprint FROM studio_design_reviews WHERE id=?');
  const threads = designThreads({db,getProject,notify,invalid,validId});
  // Keep one model call on the host. Independent sessions may submit while
  // another is running. Do not carry pending work across a controller restart.
  let active;
  const queue=[];
  function pump(){
    if(active || !queue.length)return;
    active=queue.shift();
    void active.work();
  }
  function project(projectId) {
    const p = typeof projectId === 'string' && getProject(projectId);
    if (p?.lifecycle !== 'persistent') throw invalid('Choose a registered project.');
    return p;
  }
  function get(projectId, id) {
    const row = validId(id) && find.get(projectId, id);
    if (!row) throw invalid('Design version unavailable in this project.', 404);
    const {fingerprint, design, ...meta} = row;
    const sessions = linked.all(id).flatMap(({sessionId,createdAt}) => {
      const s = getSession(sessionId);
      return s && s.project_id === projectId ? [{id:sessionId,tool:s.tool,status:s.status,createdAt}] : [];
    });
    return {...meta, ...JSON.parse(design), sessions, reviews:reviews.all(id).map(({report,...r}) => ({...r, ...JSON.parse(report)}))};
  }
  function context(projectId){
    const p=project(projectId);
    return designContext(p,profiles.added(),guidance(projectId));
  }
  async function inventory() {
    const agents=profiles.added();
    const ready=agents.length>0 && !!await hermes();
    return agents.map(a=>{
      let state=ready?'installed':'missing';
      try { profiles.resolve(a.engine); } catch { state='incompatible'; }
      return {id:a.id,state,supported:true,parallel:true,version:a.version,skills:[a.skill],flags:[]};
    });
  }
  async function list(projectId, id, thread) {
    if (thread != null) projectId = threads.read(thread,projectId).projectId;
    const p = project(projectId);
    const available=await inventory();
    const engines=profiles.added().map(a=>({id:a.engine,label:a.label,skill:a.skill,agentId:a.id,
      installed:available.some(entry=>entry.id===a.id && entry.state==='installed'),
      model:a.model || 'spark',effort:a.effort}));
    engines.push({id:'spark',label:'Spark direct',installed:true,model:'spark'});
    const base={projectId,engines,designModels:designModels(),projectContext:context(projectId)};
    if (thread == null) {
      const design=id ? get(projectId,id) : null;
      const root=design?.root || (active?.projectId===projectId ? active.root : null);
      return {...base,job:root ? threads.read(root,projectId).job : threads.latestJob(projectId),versions:recent.all(projectId),design};
    }
    const row=threads.read(thread,projectId);
    const versions=threads.history(thread,projectId);
    const version=id || versions[0]?.id;
    const design=version ? get(projectId,version) : null;
    if (design && design.root!==thread) throw invalid('Version belongs to another session.',404);
    // Drafts are visible only to this thread. They never enter version history,
    // the session rail or the approval / developer handoff path.
    const preview=active?.root===thread && active.id===row.job?.id && active.projectId===projectId ? active.preview : null;
    return {...base,launchEngine:row.launchEngine,settings:row.settings,session:threads.entry(row,p),job:row.job,versions,design,...(preview && {preview})};
  }
  function submit(input) {
    const {projectId, action, id, target, thread} = input || {};
    const engine = action==='edit' ? 'manual' : input?.engine;
    const p = project(projectId);
    if (!validId(id)) throw invalid('A unique request ID is required.');
    if (action==='open') {
      if(engine!=='spark'){
        if(!designerFor(engine))throw invalid('Choose an added designer.');
        profiles.resolve(engine);
      }
      if(input.brief)required(input.brief,3000);
      const t=threads.open(id,projectId,engine,designSettings(input));
      if(input.brief){
        submit({...input,action:'create',thread:id});
        return {session:threads.entry(threads.read(id,projectId),p)};
      }
      return {session:threads.entry(t,p)};
    }
    const existing=thread!=null ? threads.read(thread,projectId) : null;
    if (action==='rename' && existing) {
      threads.setTitle(thread,required(input.title,100));
      return {session:threads.entry(threads.read(thread),p)};
    }
    if (action === 'cancel') {
      const index=queue.findIndex(q=>q.projectId===projectId && q.id===id && q.root===thread);
      if(index>=0){
        const [queued]=queue.splice(index,1);
        threads.change(thread,{...queued.job,state:'failed',error:'Cancelled.'});
        return {id,state:'cancelled'};
      }
      if (active?.projectId !== projectId || active.id !== id || existing && active.root!==thread) throw invalid('This request is no longer running.',409);
      active.ctrl.abort();
      return {id,state:'cancelling'};
    }
    if (action === 'approve') {
      const d=get(projectId,id);
      if (existing && d.root!==thread) throw invalid('Choose a version in this session.',409);
      approve.run(Date.now(), projectId, id);
      threads.change(d.root,threads.read(d.root).job);
      return {design:get(projectId,id)};
    }
    if (action!=='edit' && (!['create','revise','review'].includes(action) || engine!=='spark' && !designerFor(engine))) throw invalid('Select a design action and engine.');
    const prior = action === 'create' ? null : get(projectId, target);
    if (existing && prior && prior.root!==thread) throw invalid('Choose a version in this session.',409);
    const root=prior?.root || thread || id;
    const brief = prior?.brief || required(input.brief, 3000);
    const feedback = action === 'revise' || action==='edit' ? required(input.feedback, 1800) : '';
    const image = action === 'review' ? input.image : undefined;
    const reference = input.reference;
    const jpeg = value => typeof value === 'string' && value.length <= 4000000 &&
      /^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(value);
    if (action === 'review' && !jpeg(image)) throw invalid('Select two screenshots, up to 3 MB combined after resizing.');
    if (reference !== undefined && (!['create','revise'].includes(action) || !jpeg(reference))) {
      throw invalid('Choose a single reference image up to 3 MB after resizing.');
    }
    const parts=[projectId, action, engine, prior?.id, brief, feedback, image];
    if (reference) parts.push(reference);
    if (action==='create' && thread) parts.push(thread);
    if (action==='edit') parts.push(input.html);
    // Old requests still have the exact same receipt. New requests bind all
    // choices, without persisting a copy of the project's current document.
    else if(['model','effort','includeProject','context'].some(k=>Object.hasOwn(input,k)))
      parts.push([input.model,input.effort,input.includeProject,input.context]);
    const fingerprint = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
    const done = receipt.get(id,id);
    const pending=active?.id===id ? active : queue.find(q=>q.id===id);
    if (done || pending) {
      if ((done || pending).fingerprint !== fingerprint) throw invalid('Request ID already used.',409);
      return done ? {id, state:'done', designId:done.id} : threads.read(root).job;
    }
    const profile=designerFor(engine) ? profiles.resolve(engine) : null;
    if (active?.root===root || queue.some(q=>q.root===root) ||
        (action!=='edit' && ((active && !existing) || queue.length>=12)))
      throw invalid('The designer is busy. Wait for the current request to finish.',409);
    const saved=(existing || (prior && threads.read(root,projectId)))?.settings;
    const settings=action==='edit'?null:designSettings({
      ...(saved?.engine===engine && input.model===undefined && {model:saved.model,effort:saved.effort}),
      context:saved?.context,includeProject:saved?.includeProject,...input,
    });
    if (!prior && (existing || threads.open(root,projectId,engine,settings)).version) throw invalid('This session already has a design. Open the latest version.',409);
    if (action==='edit') {
      // Normalizing HTML and applying inspector styles can grow a valid draft.
      const html=required(input.html,48000);
      const parsed=parseDesign(`<style>${prior.css}</style>${html}<checks>${prior.checks}</checks>`,48000);
      if (parsed.html!==html || parsed.css!==prior.css.trim()) throw invalid('Invalid design markup.');
      const result={html,css:prior.css,checks:prior.checks,engine:prior.engine,model:prior.model,modelKey:prior.modelKey,effort:prior.effort,skill:prior.skill,skillVersion:prior.skillVersion,manual:true};
      save.run(id,projectId,root,prior.id,root,brief,feedback,Date.now(),JSON.stringify(result),fingerprint);
      threads.change(root);
      return {id,state:'done',designId:id};
    }
    const ctrl = new AbortController();
    const job={id,action,target:prior?.id,startedAt:Date.now(),state:'working',queued:!!active,text:image ? '' : feedback || brief,engine,
      model:designRoute(settings.model,settings.effort).model,modelKey:settings.model,effort:settings.effort,...(profile && {skill:profile.name})};
    if (reference) job.hasReference = true;
    threads.change(root,job,settings);
    async function work() {
      const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(engine==='spark' || image ? 180000 : 660000)]);
      try {
        if(job.queued) {
          job.queued=false;
          job.startedAt=Date.now();
          threads.change(root,job);
        }
        if (project(projectId).path !== p.path) throw invalid('The project changed while waiting.');
        const resources = await host();
        if (['critical','warning'].includes(resources?.level)) throw invalid('Host under pressure. Retry after memory usage settles.',503);
        signal.throwIfAborted();
        const previous = prior && {html:prior.html, css:prior.css, checks:prior.checks};
        const progress = phase => {
          signal.throwIfAborted();
          job.phase=phase;
          threads.change(root,job);
        };
        const preview = draft => {
          signal.throwIfAborted();
          if (active?.id===id && active.root===root) active.preview=draft;
        };
        const result = await generate({engine, profile, brief, feedback, image, reference, previous, signal, progress, preview,
          modelKey:settings.model,effort:settings.effort,context:settings.context,
          projectContext:settings.includeProject ? context(projectId) : undefined});
        signal.throwIfAborted();
        if (project(projectId).path !== p.path) throw invalid('The project changed while designing.');
        if (image) saveReview.run(id,target,Date.now(),JSON.stringify(result),fingerprint);
        else save.run(id,projectId,root,prior?.id || null,root,brief,feedback,Date.now(),JSON.stringify(reference ? {...result,hasReference:true} : result),fingerprint);
        threads.change(root);
      } catch (e) {
        const error = ctrl.signal.aborted ? 'Cancelled.' : signal.aborted ? 'The designer timed out. Try a smaller scope.' :
          e.code === 'studio-design' ? e.message : 'The designer could not finish. Check the selected agent and its model.';
        threads.change(root,{...job, state:'failed', error});
      } finally { active = null; pump(); }
    }
    queue.push({id,projectId,root,fingerprint,ctrl,job,work});
    pump();
    return job;
  }
  function reference(sessionId) {
    const s = sessionId && getSession(sessionId);
    if (!s?.project_id || getProject(s.project_id)?.lifecycle !== 'persistent') return null;
    return forSession.get(sessionId,s.project_id) || null;
  }
  // Run reservations call this immediately before opening the canvases. Check
  // the whole group first so a removed profile cannot start a partial batch.
  function checkBatch(engines) {
    if (queue.length + engines.length > 12) throw invalid('The design queue is full. Wait for a canvas to finish.',409);
    for (const engine of engines) profiles.resolve(engine);
  }
  function runSession(sid,projectId) {
    const p=getProject(projectId);
    if (p?.lifecycle!=='persistent' || !sid.startsWith('d_')) return null;
    try {
      const t=threads.read(sid.slice(2),projectId);
      // Keep the original participant and model even if the next revision
      // of the same canvas is handed to a different designer.
      return {...threads.entry(t,p),launchEngine:t.launchEngine,launchModel:t.launchSettings?.model,launchEffort:t.launchSettings?.effort};
    } catch (e) { if (e.status===404) return null; throw e; }
  }
  return {list, submit, context, reference, checkBatch, runSession, inventory};
}
