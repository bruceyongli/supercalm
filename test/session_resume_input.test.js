import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { execFileSync } from 'node:child_process';
import { realpathSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, readlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// Use the same physical path as the verified device checkout and native CLI (macOS /tmp is an alias).
const root = realpathSync(mkdtempSync(join(tmpdir(), 'resume-input-')));
const data = join(root, 'data'), project = join(root, 'project'), rollouts = join(root, 'rollouts');
const mount = join(root, 'missing', 'archive'), worktree = join(root, 'offline-tree');
const stateFile = join(root, 'state.json'), trace = join(root, 'trace'), wrapper = join(root, 'tmux');
const fixture = fileURLToPath(new URL('fixtures/liveness_tmux.mjs', import.meta.url));
const probe = createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
Object.assign(process.env, { AIOS_DATA: data, AIOS_TMUX: wrapper, AIOS_PORT: String(port), AIOS_HOST: '127.0.0.1',
  AIOS_EXECUTION_ROOT: join(root, 'worker'),
  AIOS_WORKTREE_ROOT: join(root, 'worktrees'), AIOS_CODEX_SESSIONS_DIR: rollouts, AIOS_SUBMIT_DELAY: '50',
  AIOS_RESUME_INPUT_READY_MS: '4500', LIVENESS_STATE: stateFile, LIVENESS_TRACE: trace });
delete process.env.AIOS_NO_LISTEN;
for (const dir of [data, project, rollouts]) mkdirSync(dir);
const mappings = [join(data, 'logs'), join(data, 'session-storage'), join(data, 'session-artifacts'), worktree].map((source, index) => {
  const target = join(mount, String(index));
  symlinkSync(target, source);
  return { source, target, active: true };
});
const statusFile = join(data, 'archive-status.json');
writeFileSync(join(data, 'live-storage.json'), JSON.stringify({ version: 1, id: 'fixture', mount, mappings, statusFile, mountPolicy: 'manual' }));
writeFileSync(wrapper, `#!/bin/sh\nexec '${process.execPath}' '${fixture}' "$@"\n`, { mode: 0o755 });
writeFileSync(stateFile, JSON.stringify({ names: ['_aios_keep'], delivery: true, accepted: [], delay: 1200 }));
writeFileSync(trace, '');
const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
const calls = () => readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const launches = () => calls().filter(args => args[0] === 'new-session' && !args.includes('_aios_keep'));
const post = async (sid, path, body = {}) => {
  const response = await fetch(`http://127.0.0.1:${port}/api/session/${sid}/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
const sid = 's_original', native = '00000000-1111-4222-8333-444444444444';
let store;
try {
  const { featureReady } = await import('../src/server.js');
  await featureReady;
  store = await import('../src/store.js');
  const { storyFor } = await import('../src/story_api.js');
  const { writeManifest } = await import('../src/launch_contract.js');
  const { sessionStoragePaths } = await import('../src/session_storage.js');
  store.createProject({ id: 'p_resume', name: 'Resume test', path: project });
  const seed = id => store.createSession({ id, status: 'exited', status_reason: 'operator-stop', tmux: 'gone-' + id,
    project_id: 'p_resume', tool: 'codex', model: 'gpt-6.2-astra', effort: 'xhigh' });
  seed(sid);
  const branch = 'supercalm/resume/' + sid;
  store.updateSession(sid, { worktree_path: worktree, branch, codex_uuid: native });
  await writeManifest(sid, { tool: 'codex', worktree_path: worktree, branch, model: 'gpt-6.2-astra' });
  const recovered = join(data, 'device-files/recovered-workspaces', sid, 'workspace');
  mkdirSync(recovered, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', branch, recovered]);
  writeFileSync(join(recovered, '..', 'verification'), 'EXPORTED 2 32 ' + 'a'.repeat(64) + ' ' + 'b'.repeat(64) + '\n');
  writeFileSync(join(recovered, 'pending.txt'), 'Saved local edits');
  const older = Date.now() - 10000;
  const previousDir = join(data, 'device-files', 'recovered-native', sid);
  mkdirSync(previousDir, { recursive: true });
  const report = (ts, message) => JSON.stringify({ type: 'event_msg', timestamp: new Date(ts).toISOString(),
    payload: { type: 'agent_message', phase: 'final_answer', message } }) + '\n';
  writeFileSync(join(previousDir, native + '.jsonl'), JSON.stringify({ type: 'session_meta', payload: { id: native } }) +
    '\n' + report(older, 'Archived reply'));
  store.db.prepare('INSERT INTO session_story_reports(session_id,native_id,turn_id,ts,body,origin) VALUES(?,?,?,?,?,?)')
    .run(sid, native, 'earlier', older + 1000, 'Earlier report', 'notify');
  store.addMessage(sid, 'in', 'text', 'Prior task. Never send it again.');
  store.db.prepare('INSERT INTO session_story_reports(session_id,native_id,turn_id,ts,body,origin) VALUES(?,?,?,?,?,?)')
    .run(sid, native, 'last', Date.now(), 'The original report', 'notify');
  const selection = await post(sid, 'settings', { model: 'gpt-6.3-astra', effort: 'xhigh' });
  assert.equal(selection.body.applied, 'stored', JSON.stringify(selection));
  const file = await post(sid, 'upload', { name: 'resume.txt', type: 'text/plain', data_base64: Buffer.from('attachment').toString('base64') });
  assert.equal(file.status, 201);
  const message = { text: 'hello', source: 'text+attachments', client_message_id: 'resume-once', attachments: [file.body.attachment] };
  const results = await Promise.all([post(sid, 'input', message), post(sid, 'input', message), post(sid, 'resume')]);
  for (const response of results) assert.equal(response.status, 200, JSON.stringify(response));
  assert.equal(results[2].body.id, sid);
  assert.equal(results[0].body.message.id, results[1].body.message.id);
  assert.equal(results[0].body.resumed?.session, sid);
  assert.equal(launches().length, 1);
  assert.equal(state().accepted.length, 1);
  assert.ok(state().accepted[0].startsWith('hello') && state().accepted[0].includes(file.body.attachment.path));
  assert.equal(store.listSessions().length, 1);
  const session = store.getSession(sid);
  assert.equal(session.model, 'gpt-6.3-astra');
  assert.equal(session.project_id, 'p_resume');
  assert.equal(session.worktree_path, recovered);
  assert.equal(session.execution_checkout, 0, 'recovered files cannot become a registered release checkout');
  assert.equal(readFileSync(join(recovered, 'pending.txt'), 'utf8'), 'Saved local edits');
  assert.equal(store.messagesFor(sid).length, 2);
  assert.equal(session.effort, 'xhigh');
  assert.equal(sessionStoragePaths(sid).root, join(data, 'local-continuations', sid, 'scratch'));
  const script = readFileSync(join(data, 'launch', sid + '.sh'), 'utf8');
  assert.match(script, /model=gpt-6\.3-astra/);
  assert.match(script, /model_reasoning_effort=xhigh/);
  assert.doesNotMatch(script, /--last|Prior task|hello/);
  assert.match(readFileSync(join(data, 'local-continuations', sid, 'context.md'), 'utf8'), /The original report/);
  const unbound = await storyFor(sid);
  assert.ok(unbound.events.some(e => e.body === 'The original report'));
  assert.ok(unbound.events.some(e => e.text?.startsWith('hello')));
  const newThread = 'aaaabbbb-2222-4333-8444-555555555555';
  const newDir = join(data, 'local-continuations', sid, 'native/codex/sessions');
  mkdirSync(newDir, { recursive: true });
  const now = new Date().toISOString();
  writeFileSync(join(newDir, 'rollout-' + now.slice(0, 10) + 'T00-00-00-' + newThread + '.jsonl'),
    JSON.stringify({ type: 'session_meta', timestamp: now, payload: { id: newThread, source: 'cli', cwd: session.worktree_path } }) + '\n' +
    JSON.stringify({ type: 'event_msg', timestamp: now, payload: { type: 'user_message', message: state().accepted[0] } }) + '\n' +
    report(Date.now(), 'New reply'));
  const current = await storyFor(sid);
  assert.equal(store.getSession(sid).codex_uuid, newThread);
  assert.deepEqual(current.events.filter(e => e.kind === 'report').map(e => e.body), ['The original report', 'New reply']);
  assert.equal(current.events.filter(e => e.kind === 'you' && (e.text || e.body).startsWith('hello')).length, 1);
  await assert.rejects(storyFor(sid, { cursor: unbound.meta.cursor }), { code: 'STORY_CURSOR_INVALID' });
  const previous = await storyFor(sid, { cursor: current.meta.cursor });
  assert.equal(previous.meta.file, current.meta.file);
  assert.deepEqual(previous.events.filter(e => e.kind === 'report').map(e => e.body), ['Earlier report']);
  const archived = await storyFor(sid, { cursor: previous.meta.cursor });
  assert.equal(archived.meta.file, current.meta.file);
  assert.deepEqual(archived.events.filter(e => e.kind === 'report').map(e => e.body), ['Archived reply']);
  assert.equal(archived.meta.cursor, null);
  assert.deepEqual((await storyFor(sid, { full: true })).events.filter(e => e.kind === 'report').map(e => e.body),
    ['Archived reply', 'Earlier report', 'The original report', 'New reply']);
  assert.equal((await post(sid, 'stop')).status, 200);
  assert.equal((await post(sid, 'input', message)).body.duplicate, true);
  assert.equal(launches().length, 1, 'receipt lookup cannot undo Stop');
  assert.equal((await post(sid, 'input', { ...message, text: 'changed' })).body.reason, 'idempotency-conflict');
  assert.equal((await post(sid, 'type', { data: 'x' })).status, 409);
  assert.equal(launches().length, 1);
  assert.equal((await post(sid, 'resume')).body.codex_uuid, newThread);
  assert.ok(readFileSync(join(data, 'launch', sid + '.sh'), 'utf8').includes(newThread));
  assert.equal((await post(sid, 'input', { text: 'Immediately after Resume', client_message_id: 'immediate' })).status, 200);
  assert.equal(launches().length, 2);
  assert.equal(state().accepted.at(-1), 'Immediately after Resume');

  const exact = 's_exact', uuid = '11111111-2222-4333-8444-555555555555';
  seed(exact);
  store.updateSession(exact, { codex_uuid: uuid });
  writeFileSync(join(rollouts, 'rollout-2026-12-01T00-00-00-' + uuid + '.jsonl'),
    JSON.stringify({ type: 'session_meta', payload: { id: uuid, cwd: project } }) + '\n');
  const resumed = await post(exact, 'resume');
  assert.equal(resumed.status, 200, JSON.stringify(resumed));
  assert.equal(resumed.body.codex_uuid, uuid);
  const exactScript = readFileSync(join(data, 'launch', exact + '.sh'), 'utf8');
  assert.ok(exactScript.includes(uuid) && !exactScript.includes('CODEX_HOME='));
  assert.equal(launches().at(-1).at(-1), project);

  // On a private Codex home the CLI can show folder trust before its first composer.
  // The regular autonomous confirmation loop owns this menu, not the pending message.
  const trust = 's_new_home';
  seed(trust);
  store.updateSession(trust, { autonomy: 'full' });
  const startupScreen = 'Folder access\nTrust this folder?\n› 1. Trust and continue\n  2. Quit\nenter continue · esc quit\n';
  writeFileSync(stateFile, JSON.stringify({ ...state(), startupScreen }));
  const first = await post(trust, 'input', { text: 'First message after Stop', client_message_id: 'trust-once' });
  assert.equal(first.status, 200, JSON.stringify(first));
  assert.equal(state().accepted.filter(t => t === 'First message after Stop').length, 1);
  writeFileSync(stateFile, JSON.stringify({ ...state(), startupScreen: null }));

  const history = 's_historical';
  seed(history);
  store.updateSession(history, { execution_history_only: 1, status_reason: 'execution-history-only' });
  const historical = await post(history, 'resume');
  assert.equal(historical.status, 200, JSON.stringify(historical));
  assert.equal(historical.body.id, history);
  assert.equal(store.getSession(history).execution_history_only, 0);
  assert.notEqual(historical.body.worktree_path, project);
  assert.ok((await storyFor(history)).events.some(e => e.kind === 'sys' && e.text.includes('workspace files are unavailable')));

  const importedId = 's_imported_notes';
  const notes = join(root, 'worker/workspaces', importedId);
  mkdirSync(notes, { recursive: true });
  writeFileSync(join(notes, 'unsaved.txt'), 'Preserve local files');
  seed(importedId);
  store.updateSession(importedId, { execution_history_only: 1, execution_transfer: 'test-import', worktree_path: notes });
  const imported = await post(importedId, 'resume');
  assert.equal(imported.status, 200, JSON.stringify(imported));
  assert.equal(imported.body.worktree_path, notes);
  assert.equal(readFileSync(join(notes, 'unsaved.txt'), 'utf8'), 'Preserve local files');
  assert.equal(existsSync(join(notes, '.git')), false);

  const cancel = 's_cancel';
  const beforeStop = state().accepted.length;
  seed(cancel);
  const pending = post(cancel, 'input', { text: 'cancel before first paste', client_message_id: 'cancel-123' });
  for (let index = 0; index < 120 && store.getSession(cancel).status === 'exited'; index++) await delay(25);
  assert.equal(store.getSession(cancel).status, 'working');
  await post(cancel, 'stop');
  assert.equal((await pending).status, 409);
  assert.equal(store.getSession(cancel).status_reason, 'operator-stop');
  assert.equal(store.messagesFor(cancel).length, 0);
  assert.equal(state().accepted.length, beforeStop);
  const launching = 's_during_start';
  seed(launching);
  const paused = join(root, 'launch-paused');
  writeFileSync(stateFile, JSON.stringify({ ...state(), pause: paused, pauseCommand: 'new-session' }));
  const opening = post(launching, 'resume');
  for (let i = 0; i < 150 && !existsSync(paused); i++) await delay(25);
  assert.ok(existsSync(paused));
  assert.equal((await post(launching, 'stop')).status, 200);
  writeFileSync(stateFile, JSON.stringify({ ...state(), pause: null }));
  assert.equal((await opening).status, 409);
  assert.equal(store.getSession(launching).status_reason, 'operator-stop');
  assert.equal(store.getSession(launching).local_resume, null);
  assert.ok(!state().names.includes(launches().at(-1)[launches().at(-1).indexOf('-s') + 1]));
  for (const mapping of mappings) assert.equal(readlinkSync(mapping.source), mapping.target);
  for (const path of [mount, statusFile + '.reconnect', statusFile + '.connect']) assert.equal(existsSync(path), false);
  assert.ok((await storyFor(sid)).events.some(event => event.text?.startsWith('hello') || event.body?.startsWith('hello')));
  console.log('PASS same-session send, offline archive, stopped model selection, duplicate receipts, exact native resume, history and Stop');
} finally {
  store?.db.close();
  // An in-flight capture-pane subprocess can append its last trace between
  // unlink and rmdir. Retry teardown briefly, still fail on persistent errors.
  rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
process.exit(0);
