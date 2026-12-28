// Designer conversations share the session rail, but have no process, pane or
// worktree. A root is permanent. Versions are immutable snapshots within it.
import { createHash } from 'node:crypto';
import { applyMigrations } from './migrations.js';
import { designAuthor, designerFor } from '../web/design-identity.js';

const controllers = new WeakMap();
export const designerSessions = db => controllers.get(db)?.rows() || [];

export function designThreads({db, getProject, notify, invalid, validId}) {
  applyMigrations(db, [{id:'designer.threads.v1',description:'Persistent Designer conversations and version history',up(db) {
    db.exec(`CREATE TABLE designer_threads (
      root TEXT PRIMARY KEY, projectId TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
      createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1, job TEXT
    );
    INSERT INTO designer_threads (root,projectId,createdAt,updatedAt)
      SELECT root, projectId, min(createdAt), max(max(createdAt,coalesce(approvedAt,0))) FROM studio_designs GROUP BY root;`);
  }},{id:'designer.threads.agent.v1',description:'Remember the designer chosen for a blank canvas',up(db){
    db.exec('ALTER TABLE designer_threads ADD COLUMN launchEngine TEXT');
  }},{id:'designer.threads.settings.v1',description:'Separate launch choices from current canvas settings',up(db){
    db.exec('ALTER TABLE designer_threads ADD COLUMN launchSettings TEXT; ALTER TABLE designer_threads ADD COLUMN settings TEXT');
  }}]);
  const insert = db.prepare('INSERT INTO designer_threads (root,projectId,createdAt,updatedAt,launchEngine,launchSettings,settings) VALUES (?,?,?,?,?,?,?)');
  const select = `SELECT t.*,d.version,substr(d.brief,1,120) brief,d.approvedAt,
    json_extract(d.design,'$.engine') engine,json_extract(d.design,'$.skill') skill,json_extract(d.design,'$.model') model FROM designer_threads t
    LEFT JOIN studio_designs d ON d.id=(SELECT id FROM studio_designs WHERE root=t.root ORDER BY version DESC LIMIT 1)`;
  const one = db.prepare(select+' WHERE t.root=?');
  const all = db.prepare(select+' ORDER BY t.updatedAt DESC');
  const latest = db.prepare('SELECT job FROM designer_threads WHERE projectId=? ORDER BY updatedAt DESC,rowid DESC LIMIT 1');
  const update = db.prepare(`UPDATE designer_threads SET job=?,updatedAt=?,revision=revision+1,settings=coalesce(?,settings) WHERE root=?`);
  const rename = db.prepare('UPDATE designer_threads SET title=?,revision=revision+1 WHERE root=?');
  const history = db.prepare(`SELECT id,root,parent,version,feedback,createdAt,approvedAt,
    json_extract(design,'$.checks') AS checks,json_extract(design,'$.engine') AS engine,
    json_extract(design,'$.modelKey') AS modelKey,json_extract(design,'$.effort') AS effort,json_extract(design,'$.skill') AS skill,json_extract(design,'$.model') AS model,json_extract(design,'$.manual') AS manual,json_extract(design,'$.hasReference') AS hasReference FROM studio_designs WHERE root=? AND projectId=? ORDER BY version DESC`);
  // A lost model turn is never replayed on boot. Preserve its text for explicit retry.
  for (const t of db.prepare('SELECT root,job FROM designer_threads WHERE job IS NOT NULL').all()) {
    const j = JSON.parse(t.job);
    if (j.state !== 'working') continue;
    const saved = db.prepare('SELECT id FROM studio_designs WHERE id=? UNION ALL SELECT id FROM studio_design_reviews WHERE id=?').get(j.id,j.id);
    update.run(saved ? null : JSON.stringify({...j,state:'failed',error:'Interrupted. Review the draft and retry.'}),Date.now(),null,t.root);
  }
  function read(root, projectId) {
    const row = validId(root) && one.get(root);
    if (!row || projectId != null && row.projectId !== projectId) throw invalid('Design session unavailable in this project.',404);
    return {...row, job:JSON.parse(row.job),launchSettings:JSON.parse(row.launchSettings),settings:JSON.parse(row.settings)};
  }
  function open(root,projectId,engine=null,settings=null) {
    // Clearing the session's notes must also remove the original text.
    // Only the model, effort and replay fingerprint are immutable.
    const json=settings && JSON.stringify(settings);
    const launch=settings && {model:settings.model,effort:settings.effort,
      fingerprint:createHash('sha256').update(json).digest('hex')};
    if (!one.get(root)) {
      const now=Date.now();
      insert.run(root,projectId,now,now,engine,launch && JSON.stringify(launch),json);
      publish(root);
    }
    const row=read(root,projectId);
    if(engine!==null && row.launchEngine!==engine)throw invalid('This session was opened with another agent.',409);
    if(launch && row.launchSettings && launch.fingerprint!==row.launchSettings.fingerprint)throw invalid('Request ID already used.',409);
    return row;
  }
  function entry(t,p) {
    const working=t.job?.state==='working';
    const summary=working ? (t.job.queued?'Queued':t.job.action==='review'?'Comparing screenshots':'Designing') : t.job?.error ||
      (t.version ? (t.approvedAt?'Approved':'Draft')+' v'+t.version : 'New design');
    const title=t.title || (t.brief || t.job?.text || '').split(/[.!?。！？\n]/)[0].trim().slice(0,80) || 'New design';
    const actor=working?t.job:t.version?t:t.job || {engine:t.launchEngine,skill:designerFor(t.launchEngine)?.skill};
    const author = designAuthor(actor.engine,actor.skill);
    const agentLabel = actor.engine==='spark' ? 'Spark direct' : actor.skill && actor.model ? author+' · '+actor.model : author;
    return {id:'d_'+t.root, tool:'designer',role:'designer',agentId:designerFor(actor.engine)?.id,agentLabel, project_id:t.projectId, project:p.name, title,
      revision:t.revision, status:working?'working':'waiting', summary, started_at:t.createdAt,
      last_activity:t.updatedAt, category:t.job?.state==='failed'?'action':null};
  }
  function rows() {
    const projects=new Map();
    return all.all().flatMap(t=>{
      if(!projects.has(t.projectId))projects.set(t.projectId,getProject(t.projectId));
      const p=projects.get(t.projectId);
      return p?.lifecycle==='persistent' ? [entry({...t,job:JSON.parse(t.job)},p)] : [];
    });
  }
  function publish(root) {
    const t=read(root),p=getProject(t.projectId);
    if(p?.lifecycle==='persistent')notify(entry(t,p));
  }
  function change(root,job=null,settings=null) {
    update.run(job ? JSON.stringify(job) : null,Date.now(),settings && JSON.stringify(settings),root);
    publish(root);
  }
  function setTitle(root,title) {
    rename.run(title,root);
    publish(root);
  }
  const service={read,open,entry,change,setTitle,rows,latestJob:projectId=>JSON.parse(latest.get(projectId)?.job || 'null'),
    history:(root,projectId)=>history.all(root,projectId)};
  controllers.set(db,service);
  return service;
}
