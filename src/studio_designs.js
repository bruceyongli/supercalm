// The controller owns design drafts. A device is chosen only for the coding
// handoff. Each revision is a new row; approval belongs to exactly one row.
import { createHash } from 'node:crypto';
import { migrationError } from './execution_identity.js';
import { hermesPath } from './studio_hermes.js';
import { HELPER_MODEL } from './helper_model.js';
import { runDesigner } from './studio_designer.js';
import { sampleHostResources } from './resource_usage.js';

const invalid = (message, status = 400) => migrationError(message, 'studio-design', status);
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

export function studioDesigns({db, getProject, getSession = () => null, generate = runDesigner, host = sampleHostResources, hermes = hermesPath}) {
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
  const forSession = db.prepare(`SELECT d.id,d.version,d.projectId FROM studio_design_sessions l
    JOIN studio_designs d ON d.id=l.designId WHERE l.sessionId=? AND d.projectId=? AND d.approvedAt IS NOT NULL`);
  const approve = db.prepare('UPDATE studio_designs SET approvedAt=coalesce(approvedAt,?) WHERE projectId=? AND id=?');
  const save = db.prepare(`INSERT INTO studio_designs (id,projectId,root,parent,version,brief,feedback,createdAt,design,fingerprint)
    VALUES (?,?,?,?,(SELECT coalesce(max(version),0)+1 FROM studio_designs WHERE root=?),?,?,?,?,?)`);
  const saveReview = db.prepare('INSERT INTO studio_design_reviews VALUES (?,?,?,?,?)');
  const receipt = db.prepare('SELECT id,fingerprint FROM studio_designs WHERE id=? UNION ALL SELECT designId,fingerprint FROM studio_design_reviews WHERE id=?');
  const failures = new Map();
  let active;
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
  function status(projectId) {
    if (active?.projectId === projectId) {
      const {id, action, target, startedAt} = active;
      return {id, action, target, startedAt, state:'working'};
    }
    const issue = failures.get(projectId);
    if (issue?.until > Date.now()) return issue;
    return null;
  }
  async function list(projectId, id) {
    project(projectId);
    const installed = !!await hermes();
    return {projectId, engines:[{id:'hermes',label:'Hermes ACP',installed},{id:'spark',label:'Spark direct',installed:true}],
      model:HELPER_MODEL, job:status(projectId), versions:recent.all(projectId), design:id ? get(projectId,id) : null};
  }
  function submit(input) {
    const {projectId, action, id, target, engine} = input || {};
    const p = project(projectId);
    if (!validId(id)) throw invalid('A unique request ID is required.');
    if (action === 'cancel') {
      if (active?.projectId !== projectId || active.id !== id) throw invalid('This request is no longer running.',409);
      active.ctrl.abort();
      return {id,state:'cancelling'};
    }
    if (action === 'approve') {
      get(projectId, id);
      approve.run(Date.now(), projectId, id);
      return {design:get(projectId,id)};
    }
    if (!['create','revise','review'].includes(action) || !['hermes','spark'].includes(engine)) throw invalid('Select a design action and engine.');
    const prior = action === 'create' ? null : get(projectId, target);
    const brief = prior?.brief || required(input.brief, 3000);
    const feedback = action === 'revise' ? required(input.feedback, 1800) : '';
    const image = action === 'review' ? input.image : undefined;
    if (action === 'review' && (typeof image !== 'string' || image.length > 4000000 ||
      !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(image))) {
      throw invalid('Select two screenshots, up to 3 MB combined after resizing.');
    }
    const fingerprint = createHash('sha256').update(JSON.stringify([projectId, action, engine, prior?.id, brief, feedback, image])).digest('hex');
    const done = receipt.get(id,id);
    if (done || active?.id === id) {
      if ((done || active).fingerprint !== fingerprint) throw invalid('Request ID already used.',409);
      return done ? {id, state:'done', designId:done.id} : status(projectId);
    }
    if (active) throw invalid('The designer is busy. Wait for the current request to finish.',409);
    const ctrl = new AbortController();
    const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(180000)]);
    active = {id, projectId, target:prior?.id, action, fingerprint, ctrl, startedAt:Date.now()};
    failures.delete(projectId);
    async function work() {
      try {
        const resources = await host();
        if (['critical','warning'].includes(resources?.level)) throw invalid('Host under pressure. Retry after memory usage settles.',503);
        signal.throwIfAborted();
        const previous = prior && {html:prior.html, css:prior.css, checks:prior.checks};
        const result = await generate({engine, brief, feedback, image, previous, signal});
        signal.throwIfAborted();
        if (project(projectId).path !== p.path) throw invalid('The project changed while designing.');
        if (image) saveReview.run(id,target,Date.now(),JSON.stringify(result),fingerprint);
        else save.run(id,projectId,prior?.root || id,prior?.id || null,prior?.root || id,brief,feedback,Date.now(),JSON.stringify(result),fingerprint);
      } catch (e) {
        const error = ctrl.signal.aborted ? 'Cancelled.' : signal.aborted ? 'The designer timed out. Try a smaller scope.' :
          e.code === 'studio-design' ? e.message : 'The designer could not finish. Check the engine or try Spark direct.';
        failures.set(projectId, {id, state:'failed', error, until:Date.now()+600000});
      } finally { active = null; }
    }
    void work();
    return status(projectId);
  }
  function reference(sessionId) {
    const s = sessionId && getSession(sessionId);
    if (!s?.project_id || getProject(s.project_id)?.lifecycle !== 'persistent') return null;
    return forSession.get(sessionId,s.project_id) || null;
  }
  return {list, submit, reference};
}
