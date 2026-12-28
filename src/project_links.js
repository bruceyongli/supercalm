// Project organization is a controller-side view. Never rewrite a session's project_id:
// its execution device, native history, checkout and release contract depend on that ID.
import { createHash } from 'node:crypto';
import { db, listLaunchProjects } from './store.js';
import { EXECUTION_NODE } from './execution_identity.js';
import { designerSessions } from './design_threads.js';

function conflict(message) {
  throw Object.assign(new Error(message), { status: 409 });
}

// The latest edge for each source wins. Removing it restores the preceding placement.
const history = () => db.prepare('SELECT * FROM project_links ORDER BY revision').all();
const index = rows => new Map(rows.map(row => [row.source, row]));
function follow(links, id, mergesOnly = false) {
  const seen = new Set();
  while (links.has(id) && (!mergesOnly || links.get(id).mode === 'merge')) {
    if (seen.has(id)) conflict('A project cannot be placed inside itself or a descendant.');
    seen.add(id);
    id = links.get(id).target;
  }
  return id;
}

export function organizedProjects(projects = listLaunchProjects(), links = index(history())) {
  const visible = new Map();
  for (const p of projects) {
    const link = links.get(p.id);
    if (link?.mode === 'merge') continue;
    visible.set(p.id, link ? { ...p, parent_id: follow(links, link.target, true) } : { ...p });
  }
  for (const p of projects) {
    if (visible.has(p.id)) continue;
    const destination = visible.get(follow(links, p.id, true));
    if (destination) (destination.merged_projects ??= []).push(p);
  }
  return [...visible.values()];
}

export function projectLinked(id) {
  return !!db.prepare('SELECT 1 FROM project_links WHERE source=? OR target=? LIMIT 1').get(id, id);
}

// Lightweight display names for clients without the launch catalog.
export function mergedProjectNames() {
  const links = index(history());
  if (!links.size) return {};
  const names = new Map(db.prepare('SELECT id,name FROM projects').all().map(p => [p.id, p.name]));
  return Object.fromEntries([...links.values()].filter(row => row.mode === 'merge')
    .map(row => [row.source, names.get(follow(links, row.source, true))]));
}

// Include helpers with their own temporary checkout. UNION also bounds legacy parent cycles.
const members = `WITH RECURSIVE members(id) AS (
  SELECT id FROM sessions WHERE project_id IN (SELECT value FROM json_each(?))
  UNION
  SELECT child.id FROM sessions child JOIN members ON child.parent_session_id=members.id
)`;
export function projectSessions(id) {
  const project = organizedProjects().find(p => p.id === id);
  if (!project) return null;
  const ids = [id, ...(project.merged_projects || []).map(p => p.id)];
  const sessions = db.prepare(`${members}
    SELECT s.id, s.title, s.parent_session_id, s.tool, s.status, s.execution_node, s.last_activity, p.name AS project
    FROM sessions s JOIN members m ON m.id=s.id LEFT JOIN projects p ON p.id=s.project_id
    ORDER BY s.last_activity DESC, s.id`).all(JSON.stringify(ids));
  const designs=designerSessions(db).filter(s=>ids.includes(s.project_id));
  if(designs.length) {
    sessions.push(...designs);
    sessions.sort((a,b)=>b.last_activity-a.last_activity || a.id.localeCompare(b.id));
  }
  return { name: project.name, sessions };
}

function impact(ids) {
  // Covers stopped and remote sessions, including those outside the home feed's recent window.
  const rows = db.prepare(`${members} SELECT execution_node, COUNT(*) total,
    SUM(parent_session_id IS NOT NULL) helpers,
    SUM(status IN ('starting','working','waiting') OR COALESCE(runtime_status IN ('running','recovering','starting'),0)) live
    FROM sessions JOIN members USING(id) GROUP BY execution_node ORDER BY execution_node`).all(JSON.stringify(ids));
  const sum = key => rows.reduce((n, row) => n + row[key], 0);
  const designs=designerSessions(db).filter(s=>ids.includes(s.project_id)).length;
  return { total: sum('total')+designs, helpers: sum('helpers'), live: sum('live')+designs,
    devices: [...new Set(rows.map(r => !r.execution_node || r.execution_node === 'local' ? EXECUTION_NODE : r.execution_node))] };
}

function preview(source, { mode, target }) {
  const projects = listLaunchProjects(), byId = new Map(projects.map(p => [p.id,p]));
  const rows = history(), links = index(rows), current = links.get(source);
  if (!byId.has(source)) conflict('Choose a registered, permanent source project.');
  if (!['nest','merge','undo'].includes(mode)) conflict('Unknown project action.');
  const next = new Map(links);
  if (mode === 'undo') {
    if (!current) conflict('This project has no placement to undo.');
    target = current.target;
    const previous = rows.findLast(r => r.source === source && r.revision !== current.revision);
    if (previous) next.set(source, previous);
    else next.delete(source);
  } else {
    if (current?.mode === 'merge') conflict('Undo the existing merge first.');
    if (!byId.has(target) || links.get(target)?.mode === 'merge') conflict('Choose an available destination.');
    if (current?.mode === mode && current.target === target) conflict('This project is already there.');
    next.set(source, { source, target, mode });
  }
  follow(next, source);
  const destination = next.get(source);
  const parent = destination && follow(next, destination.target, true);
  if (parent && !byId.has(parent)) conflict('The previous parent is unavailable.');
  const affected = projects.filter(p => {
    let id = p.id;
    while (id !== source && links.get(id)?.mode === 'merge') id = links.get(id).target;
    return id === source;
  }).map(p => p.id);
  const result = { mode, source: byId.get(source), target: byId.get(target), previous: current,
    parent: byId.get(parent) || null, ...impact(affected),
    subprojects: projects.filter(p => links.get(p.id)?.mode === 'nest' && affected.includes(links.get(p.id).target)).length };
  result.token = createHash('sha256').update(JSON.stringify([result, rows])).digest('hex');
  return result;
}

export function organizeProject(source, request) {
  if (request.preview === true) return preview(source, request);
  db.exec('BEGIN IMMEDIATE');
  try {
    const plan = preview(source, request);
    if (request.token !== plan.token) conflict('The project or session counts changed. Review a fresh preview.');
    if (plan.mode === 'undo') db.prepare('DELETE FROM project_links WHERE revision=?').run(plan.previous.revision);
    else db.prepare('INSERT INTO project_links(source,target,mode) VALUES(?,?,?)').run(source, plan.target.id, plan.mode);
    const projects = organizedProjects();
    db.exec('COMMIT');
    return { ok: true, projects };
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
