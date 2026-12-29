// Canvas owns only artifact versions and their explicit approvals. The
// session owner supplies the file. No prompt, process or agent runs here.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { migrationError } from './execution_identity.js';
import { applyMigrations } from './migrations.js';
import { designerById } from '../web/design-identity.js';

const invalid = (message, status = 400) => migrationError(message, 'studio-design', status);
const digest = text => createHash('sha256').update(text).digest('hex');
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

// Read one fixed artifact, never an operator-supplied path or a symlink.
export async function readCanvas(directory) {
  const file=await open(join(directory,'canvas.html'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    .catch(err=>{if(err.code!=='ENOENT')throw invalid('Cannot open canvas.html.',409);});
  if(!file)return null;
  try{
    const stat=await file.stat();
    if(!stat.isFile() || stat.size>192000 || stat.nlink!==1)throw invalid('Check canvas.html and its size.',409);
    const bytes=Buffer.alloc(stat.size);
    const {bytesRead}=await file.read(bytes);
    if(bytesRead!==stat.size || (await file.stat()).mtimeMs!==stat.mtimeMs)return null;
    return bytes.toString('utf8');
  }finally{await file.close();}
}

export function parseDesign(text, limit=48000) {
  if (text.length > limit) throw migrationError('Prototype too large. Try a smaller scope.', 'studio-design', 422);
  const match = text.match(/<style>([\s\S]*?)<\/style>\s*(<section\b[\s\S]*<\/section>)\s*<checks>([\s\S]*?)<\/checks>/i);
  if (!match || !match[1].trim() || !match[3].trim() || !/\bdata-screen\s*=/.test(match[2])) throw migrationError('Incomplete prototype. Try a shorter brief.', 'studio-design', 422);
  const screens = [...match[2].matchAll(/<section\b[^>]*?\bdata-screen=["']?([\w-]+)/gi)].map(m=>m[1]);
  const targets = [...match[2].matchAll(/<button\b[^>]*?\bdata-go=["']?([\w-]+)/gi)].map(m=>m[1]);
  if (screens.length < 2 || screens.length > 6 || !targets.length || new Set(screens).size !== screens.length || targets.some(t=>!screens.includes(t))) {
    throw migrationError('Prototype navigation was incomplete. Try a simpler flow.', 'studio-design', 422);
  }
  return {css:match[1].trim(), html:match[2].trim(), checks:match[3].trim().slice(0,1200)};
}

export function studioDesigns({db,getProject,getSession=()=>null}) {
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
  // Older d_ bookmarks still refer to these immutable roots. Do not turn
  // historical conversations into active sessions on upgrade.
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
  db.exec(`CREATE TABLE IF NOT EXISTS studio_canvases (
    sessionId TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, projectId TEXT NOT NULL, digest TEXT NOT NULL
  )`);
  const bySession=db.prepare('SELECT * FROM studio_canvases WHERE sessionId=?');
  const byRoot=db.prepare('SELECT sessionId FROM studio_canvases WHERE root=?');
  const owner=root=>byRoot.get(root)?.sessionId;
  const archived=db.prepare('SELECT root,projectId,title,launchEngine,job FROM designer_threads WHERE root=?');
  const latest=db.prepare('SELECT id,brief FROM studio_designs WHERE root=? ORDER BY version DESC LIMIT 1');
  const history=db.prepare('SELECT id,root,parent,version,feedback,createdAt,approvedAt FROM studio_designs WHERE root=? AND projectId=? ORDER BY version DESC');
  const find = db.prepare('SELECT * FROM studio_designs WHERE projectId=? AND id=?');
  const recent = db.prepare('SELECT id,root,parent,version,substr(brief,1,80) AS title,createdAt,approvedAt FROM studio_designs WHERE projectId=? ORDER BY createdAt DESC,rowid DESC LIMIT 100');
  const reviews = db.prepare('SELECT id,createdAt,report FROM studio_design_reviews WHERE designId=? ORDER BY createdAt DESC LIMIT 8');
  const linked = db.prepare('SELECT sessionId,createdAt FROM studio_design_sessions WHERE designId=? ORDER BY createdAt DESC LIMIT 12');
  const forSession = db.prepare(`SELECT d.id,d.root,d.version,d.projectId FROM studio_design_sessions l
    JOIN studio_designs d ON d.id=l.designId WHERE l.sessionId=? AND d.projectId=? AND d.approvedAt IS NOT NULL`);
  const approve = db.prepare('UPDATE studio_designs SET approvedAt=coalesce(approvedAt,?) WHERE projectId=? AND id=?');
  const save = db.prepare(`INSERT INTO studio_designs (id,projectId,root,parent,version,brief,feedback,createdAt,design,fingerprint)
    VALUES (?,?,?,?,(SELECT coalesce(max(version),0)+1 FROM studio_designs WHERE root=?),?,?,?,?,?)`);
  function project(projectId) {
    const p = typeof projectId === 'string' && getProject(projectId);
    if (!p || p.lifecycle==='deleting') throw invalid('Choose a registered project.');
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
    return {...meta, ...JSON.parse(design), sessionId:owner(meta.root), sessions, reviews:reviews.all(id).map(({report,...r}) => ({...r, ...JSON.parse(report)}))};
  }
  function list(projectId,id,thread,sessionId) {
    let record;
    if(sessionId){
      const s=getSession(sessionId);
      if(!s || (projectId && projectId!==s.project_id))throw invalid('Check the session project.',404);
      projectId=s.project_id;
      thread=bySession.get(sessionId)?.root;
      if(!thread){
        project(projectId);
        if(id)throw invalid('Version unavailable.',404);
        return {projectId,design:null,versions:[]};
      }
    }
    if(thread!=null){
      record=validId(thread) && archived.get(thread);
      if(!record || projectId && record.projectId!==projectId)throw invalid('Canvas unavailable in this project.',404);
      projectId=record.projectId;
    }
    project(projectId);
    const versions=thread ? history.all(thread,projectId) : recent.all(projectId);
    const version=id || (thread && versions[0]?.id);
    const design=version ? get(projectId,version) : null;
    if(thread && design && design.root!==thread)throw invalid('Version belongs to another canvas.',404);
    return {projectId,versions,design,thread,title:record?.title,
      ...(record?.job && {draft:JSON.parse(record.job)?.text})};
  }

  // Synchronous after the owner read. Reload the mapping for each request so
  // concurrent browser tabs and repeated status notifications import once.
  function publish(sessionId,projectId,source) {
    const s=getSession(sessionId), agent=designerById(s?.agent_profile);
    if(!agent || s.project_id!==projectId || agent.runtime!==s.tool)throw invalid('Check the canvas owner.',409);
    project(projectId);
    const record=bySession.get(sessionId);
    if(record && record.projectId!==projectId)throw invalid('Check the session project.',409);
    if(source==null)return {changed:false,id:record && latest.get(record.root)?.id};
    const hash=digest(required(source,48000));
    if(hash===record?.digest)return {changed:false,id:latest.get(record.root)?.id};
    const parsed=parseDesign(source.trim());
    const root=record?.root || randomUUID(), id=randomUUID(), now=Date.now();
    const prior=latest.get(root);
    const design={...parsed,engine:agent.engine,skill:agent.skill,skillVersion:agent.version,model:s.model,effort:s.effort};
    db.exec('BEGIN IMMEDIATE');
    try{
      if(!record){
        db.prepare('INSERT INTO designer_threads(root,projectId,createdAt,updatedAt,launchEngine) VALUES(?,?,?,?,?)')
          .run(root,projectId,now,now,agent.engine);
        db.prepare('INSERT INTO studio_canvases(sessionId,root,projectId,digest) VALUES(?,?,?,?)').run(sessionId,root,projectId,hash);
      }else db.prepare('UPDATE studio_canvases SET digest=? WHERE sessionId=?').run(hash,sessionId);
      save.run(id,projectId,root,prior?.id || null,root,prior?.brief || s.title || 'Prototype',prior?'Updated prototype':'',now,JSON.stringify(design),hash);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e;}
    return {changed:true,id};
  }

  function submit(input) {
    const {projectId,action,id,target,thread}=input || {};
    project(projectId);
    if(!validId(id))throw invalid('A unique request ID is required.');
    if(action!=='approve' && action!=='edit')throw invalid('Choose a canvas action.');
    const prior=get(projectId,action==='approve'?id:target);
    if(thread!=null && prior.root!==thread)throw invalid('Choose a version in this canvas.',409);
    if(action==='approve'){
      approve.run(Date.now(),projectId,id);
      return {design:get(projectId,id)};
    }
    const html=required(input.html,48000),feedback=required(input.feedback,1800);
    const parsed=parseDesign(`<style>${prior.css}</style>${html}<checks>${prior.checks}</checks>`,96000);
    if(parsed.html!==html || parsed.css!==prior.css.trim())throw invalid('Invalid design markup.');
    const fingerprint=digest(JSON.stringify([projectId,prior.id,html,feedback]));
    const done=find.get(projectId,id);
    if(done && done.fingerprint!==fingerprint)throw invalid('Request ID already used.',409);
    const {engine,model,modelKey,effort,skill,skillVersion}=prior;
    const result={...parsed,engine,model,modelKey,effort,skill,skillVersion,manual:true};
    if(!done)save.run(id,projectId,prior.root,prior.id,prior.root,prior.brief,feedback,Date.now(),JSON.stringify(result),fingerprint);
    return {id,designId:id};
  }
  function reference(sessionId) {
    const s=sessionId && getSession(sessionId);
    if(!s?.project_id || getProject(s.project_id)?.lifecycle!=='persistent')return null;
    const design=forSession.get(sessionId,s.project_id);
    return design ? {...design,sessionId:owner(design.root)} : null;
  }
  function runSession(sid,projectId) {
    const record=archived.get(sid.slice(2));
    if(!record || record.projectId!==projectId || getProject(projectId)?.lifecycle!=='persistent')return null;
    return {id:sid,launchEngine:record.launchEngine,summary:record.title || 'Saved canvas'};
  }
  function saved(projectId) {
    project(projectId);
    return db.prepare(`SELECT t.root,t.title,t.launchEngine,d.id,d.version,d.approvedAt,substr(d.brief,1,100) brief,c.sessionId
      FROM designer_threads t LEFT JOIN studio_canvases c ON c.root=t.root
      LEFT JOIN studio_designs d ON d.id=(SELECT id FROM studio_designs WHERE root=t.root ORDER BY version DESC LIMIT 1)
      WHERE t.projectId=? ORDER BY coalesce(d.createdAt,t.createdAt) DESC`).all(projectId);
  }
  return {list,publish,submit,reference,runSession,owner,saved};
}
