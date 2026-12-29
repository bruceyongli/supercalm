import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, existsSync, writeFileSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createServer as unix } from 'node:net';
import { shareLiveApp, shareLivePreview } from '../src/live_preview.js';

const cwd = process.cwd(), dir = realpathSync(mkdtempSync(join(tmpdir(), 'live-')));
const token = 'b'.repeat(64), sid = 's_private';
Object.assign(process.env, {AIOS_DATA: dir, AIOS_EXECUTION_ROOT: dir, AIOS_EXECUTION_NODE: 'fixture', AIOS_SESSION_ID: sid});
process.chdir(dir); // Short relative socket path on macOS, even under a managed scratch job.
writeFileSync(join(dir, 'control-token'), token);
const {registerLivePreview} = await import('../src/live_preview_routes.js');
const {workerAuthorized} = await import('../src/execution_worker.js');
const {proxyNodeRequest} = await import('../src/execution_transport.js');
const store = await import('../src/store.js');
const {sessionStoragePaths} = await import('../src/session_storage.js');
const {root, tmp} = sessionStoragePaths(sid);
process.env.AIOS_SESSION_STORAGE = root;
mkdirSync(tmp, {recursive:true,mode:0o700});
store.createProject({id:'p_fixture',name:'Fixture',path:dir});
for (const id of [sid, 's_other']) {
  store.createSession({id, project_id:'p_fixture', tool:'codex', tmux:id, status:'waiting'});
  store.updateSession(id,{execution_node:'fixture'});
}
const routes = {};
registerLivePreview({
  route: (method, path, handler) => { routes[method] = handler; },
  json: (res, status, value) => { res.writeHead(status); res.end(JSON.stringify(value)); },
  workerAuthorized,
});
const listen = async server => { await once(server.listen(0,'127.0.0.1'),'listening'); return server.address().port; };
let headers;
const worker = createServer((req, res) => {
  headers = req.headers;
  const url = new URL(req.url, 'http://localhost');
  const [, , , session, id, , scope] = url.pathname.split('/');
  routes[req.method](req, res, {sid:session,id,scope}, url);
});
const port = await listen(worker);
const proxy = createServer((req,res) => proxyNodeRequest({token,localPort:port,remotePort:port},req,res,req.url));
const relay = await listen(proxy);
const open = (id, session=sid, target=relay) => fetch('http://127.0.0.1:' + target + '/api/live-preview/' + session + '/' + id,
  {method:'POST',headers:{cookie:'secret',authorization:'private','x-aios-preview':'1'}, signal:AbortSignal.timeout(4000)});
const page = new EventEmitter();
let captures = 0;
page.url = () => 'http://127.0.0.1:8765';
page.screenshot = async () => { captures++; return Buffer.from('ffd8ff01ffd9','hex'); };
const idOf = view => new URL(view.href,'http://localhost').searchParams.get('id');
let view;
try {
  await assert.rejects(shareLivePreview({page:{url:()=> 'https://example.org/'}}),/loopback/);
  await assert.rejects(shareLivePreview({page,minutes:121}));
  view = await shareLivePreview({page});
  const id = idOf(view);
  const file = join(tmp,'.v-' + id);
  assert.match(view.href,/^\/aios\/live-preview\.html\?session=s_private&id=[a-f0-9]{12}$/);
  assert.equal((await open(id,sid,port)).status,403);
  assert.equal((await open('bad')).status,404);
  assert.equal((await open(id,'s_other')).status,404);
  mkdirSync(sessionStoragePaths('s_other').root,{recursive:true});
  symlinkSync(tmp,sessionStoragePaths('s_other').tmp);
  assert.equal((await open(id,'s_other')).status,404);
  chmodSync(file,0o666);
  assert.equal((await open(id)).status,404);
  chmodSync(file,0o600);
  for (const patch of [{execution_dormant:1},{execution_dormant:0,execution_node:'elsewhere'}]) {
    store.updateSession(sid,patch);
    assert.equal((await open(id)).status,404);
  }
  store.updateSession(sid,{execution_node:'fixture'});
  assert.equal(captures,0);
  const response = await open(id);
  assert.equal(response.status,200);
  for (const h of ['cookie','authorization','x-aios-preview']) assert.equal(headers[h],undefined);
  assert.match(response.headers.get('cache-control'),/no-store/);
  const reader = response.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value),'data: /9j/Af/Z\n\n');
  assert.equal(new TextDecoder().decode((await reader.read()).value),'data: =\n\n');
  page.emit('close');
  await view.closed;
  assert.ok((await reader.read()).done);
  assert.equal(existsSync(file),false);
  assert.equal((await open(id)).status,404);
  view = await shareLiveApp({entry:'/app',read:async path =>
    new Response('<script src="/ui.js"></script>' + path, {headers:{'content-type':'text/html'}})});
  const mount = '/api/live-preview/' + sid + '/' + idOf(view) + '/app/' + 'a'.repeat(48) + '/';
  const target = suffix => 'http://127.0.0.1:' + suffix + mount + 'app?p=1';
  assert.equal((await fetch(target(port))).status,403);
  const control = await open(idOf(view));
  assert.match(new TextDecoder().decode((await control.body.getReader().read()).value),/"app":"\/app"/);
  const responsePage = await fetch(target(relay), {headers:{cookie:'secret',authorization:'private','x-forwarded-for':'example'}});
  assert.equal(responsePage.status,200);
  assert.equal(responsePage.headers.get('content-encoding'),'gzip');
  assert.ok((await responsePage.text()).includes('src="/aios' + mount + 'ui.js"></script>/app?p=1'));
  for (const key of ['cookie','authorization','x-forwarded-for']) assert.equal(headers[key],undefined);
  await view.close();
  let seq=0;
  view = await shareLivePreview({send:async method => method === 'Page.getFrameTree'
    ? {frameTree:{frame:{url:page.url(),id:'tab',loaderId:++seq > 2 ? 'new' : 'original'}}}
    : {data:'/9j/Af/Z'}});
  assert.equal((await open(idOf(view))).status,404,'navigation during capture drops the frame');
  await view.closed;
  const malformed = unix(socket => socket.end('unexpected data\n'));
  const socketName = 'session-storage/' + sid + '/tmp/.v-123456789abc';
  await once(malformed.listen(socketName),'listening');
  chmodSync(socketName,0o600);
  try { assert.equal((await open('123456789abc')).status,404); } finally { malformed.close(); }
  view = await shareLivePreview({page});
  const streaming = (await open(idOf(view))).body.getReader();
  assert.ok(!(await streaming.read()).done);
  store.updateSession(sid,{status:'exited'});
  assert.ok((await streaming.read()).done, 'ending a session stops its current viewer');
  await view.close();
  store.updateSession(sid,{status:'waiting'});
  view = await shareLivePreview({page,minutes:0.0005});
  await view.closed;
  assert.equal((await open(idOf(view))).status,404);
} finally {
  await view?.close();
  for (const server of [worker,proxy]) { server.closeAllConnections(); server.close(); }
  store.db.close();
  process.chdir(cwd);
  rmSync(dir,{recursive:true,force:true});
}
console.log('PASS: live preview isolation, worker authentication, bounded frames, navigation and expiry');
