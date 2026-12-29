import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appPath, localApp, shareLiveApp } from '../src/live_app.js';

const cwd = process.cwd(), dir = realpathSync(mkdtempSync(join(tmpdir(), 'app-')));
const sid = 's_local';
Object.assign(process.env, {AIOS_DATA:dir, AIOS_EXECUTION_NODE:'local', AIOS_SESSION_ID:sid});
process.chdir(dir);
const { registerLivePreview } = await import('../src/live_preview_routes.js');
const store = await import('../src/store.js');
const { sessionStoragePaths } = await import('../src/session_storage.js');
const { root, tmp } = sessionStoragePaths(sid);
process.env.AIOS_SESSION_STORAGE = root;
mkdirSync(tmp, {recursive:true,mode:0o700});
store.createProject({id:'p_local',name:'Fixture',path:dir});
store.createSession({id:sid,project_id:'p_local',tool:'codex',tmux:sid,status:'working'});

const routes = {};
registerLivePreview({
  route(method, path, handler) { if (path.startsWith('/api/live-preview/')) routes[method] = handler; },
  json(res, status, data) { res.writeHead(status); res.end(JSON.stringify(data)); },
  viewerAuthority:{peer:async () => ({uid:process.getuid(),exe:'/Applications/Safari.app/Contents/MacOS/Safari'})},
});
async function listen(server) {
  await once(server.listen(0, '127.0.0.1'), 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
const controller = createServer((req,res) => {
  const url = new URL(req.url, 'http://localhost');
  const [, , , sid, id, , scope] = url.pathname.split('/');
  routes[req.method](req, res, {sid,id,scope}, url);
});
const origin = await listen(controller);
const requests = [];
let disconnected;
const upstream = createServer((req,res) => {
  requests.push({url:req.url, headers:req.headers, method:req.method});
  res.setHeader('set-cookie','private=private');
  if (req.url === '/events') {
    res.writeHead(200, {'content-type':'text/event-stream'});
    disconnected = once(res,'close',{signal:AbortSignal.timeout(3000)});
    res.write('data: started\n\n');
  } else if (req.url === '/redirect') {
    res.writeHead(302, {location:'/private'}); res.end();
  } else if (req.url === '/styles.css') {
    res.writeHead(200, {'content-type':'text/css'});
    res.end('div { background:url("/img.png") }');
  } else {
    res.writeHead(200, {'content-type':'text/html; charset=utf-8'});
    res.end('<!doctype html><head><script src="/ui.js"></script></head><a href="relative">link</a>' +
      '<img src=/img.png><script>const data = \'<img src="/literal">\';</script>');
  }
});
const url = await listen(upstream) + '/start';
const headers = {origin, 'content-type':'application/json','x-aios-preview':'1'};
const open = (path,h=headers) => fetch(origin+path,{method:'POST', headers:h,signal:AbortSignal.timeout(5000)});
let view;
try {
  for (const address of ['https://localhost:3000','http://example.com:8000','http://0.0.0.0:8080',
    'http://127.0.0.1:8793','http://[::1]:8794','http://a:b@localhost:5000',url+'?token=x'])
    assert.throws(() => localApp({url:address}));
  for (const path of ['//host/path','http://example.org','/a/../b','/%2e./key','/%2Fhost','/a\\b','/%00','/a\nb'])
    assert.throws(() => appPath(path));
  await assert.rejects(shareLiveApp({url,minutes:121}));
  view = await shareLiveApp({url,headers:{'x-app-key':'upstream-only'},allow:u => u.pathname !== '/private'});
  const id = new URL(view.href,origin).searchParams.get('id');
  const route = '/api/live-preview/' + sid + '/' + id;
  assert.equal((await open(route, {})).status,403);
  assert.equal(requests.length,0);
  const control = await open(route);
  assert.equal(control.status,200);
  const scope = control.headers.get('x-aios-preview-scope');
  assert.match(scope,/^[a-f0-9]{48}$/);
  const reader = control.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /"app":"\/start"/);
  const mount = route+'/app/'+scope+'/';
  const read = (path, h={}) => fetch(origin+mount+path,{headers:h,signal:AbortSignal.timeout(3000)});
  assert.equal((await read('start',{'x-forwarded-for':'someone else'})).status,403);
  assert.equal((await read('start',{'tailscale-funnel-request':'1'})).status,403);
  assert.equal((await fetch(origin+mount.replace(sid,'s_other')+'start')).status,403);
  assert.equal((await fetch(origin+mount.replace(scope,'1'.repeat(48))+'start')).status,403);
  assert.equal((await read('private')).status,403);
  assert.equal((await read('redirect')).status,502);
  const page = await read('start?a=1',{cookie:'test',authorization:'wrong','x-app-key':'wrong'});
  assert.equal(page.status,200);
  assert.equal(page.headers.get('set-cookie'),null);
  assert.equal(page.headers.get('access-control-allow-origin'),'null');
  assert.equal(page.headers.get('referrer-policy'),'no-referrer');
  const csp = page.headers.get('content-security-policy');
  assert.doesNotMatch(csp,/allow-same-origin/);
  assert.ok(csp.includes('sandbox allow-scripts') && csp.includes('connect-src ' + origin + '/aios' + mount));
  const html = await page.text();
  assert.ok(html.includes('src="/aios'+mount+'ui.js"') && html.includes('src=/aios'+mount+'img.png'));
  assert.ok(html.includes('href="relative"') && html.includes('src="/literal"'));
  assert.ok(!html.includes('upstream-only'));
  assert.ok((await (await read('styles.css')).text()).includes('url("/aios'+mount+'img.png")'));
  const stream = await read('events');
  assert.equal(stream.headers.get('content-encoding'),null);
  const updates = stream.body.getReader();
  assert.equal(new TextDecoder().decode((await updates.read()).value),'data: started\n\n');
  await reader.cancel();
  await disconnected;
  assert.equal((await read('start')).status,403,'closing the viewer revokes the scope');
  assert.deepEqual(requests.map(r=>r.url),['/redirect','/start?a=1','/styles.css','/events']);
  for (const {headers,method} of requests) {
    assert.equal(method,'GET');
    assert.equal(headers['x-app-key'],'upstream-only');
    for (const h of ['authorization','cookie','x-aios-node-token','x-aios-preview']) assert.equal(headers[h],undefined);
  }
  await view.close();
  assert.equal((await open(route)).status,404);
  view = await shareLiveApp({url,minutes:0.0005});
  await view.closed;
} finally {
  await view?.close();
  for (const server of [controller,upstream]) { server.closeAllConnections(); server.close(); }
  store.db.close();
  process.chdir(cwd);
  rmSync(dir,{recursive:true,force:true});
}
console.log('PASS: interactive viewer identity, private origin, live events, disconnect and expiry');
