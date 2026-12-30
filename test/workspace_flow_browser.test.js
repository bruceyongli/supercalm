// Exercise the actual SPA with fixture transports. No controller, native agent or provider is used.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { sessionMatch, jumpOrder } from '../web/workspace-actions.js';

const root = fileURLToPath(new URL('../web/', import.meta.url));
const now = Date.now();
const tools = [
  { id: 'codex', label: 'Codex', model: 'codex-model', defaultEffort: 'xhigh', efforts: ['high','xhigh'], models: [{ id: 'codex-model', label: 'Codex / reasoning' }] },
  { id: 'claude', label: 'Claude Code', model: 'claude-model', defaultEffort: 'high', efforts: ['medium','high'], models: [{ id: 'claude-model', label: 'Claude / reasoning' }] },
];
const sessions = [
  { id: 's_main', title: 'Reconnect the event stream', project: 'aios', tool: 'codex', status: 'working', last_activity: now - 8000, summary: 'Verifying reconnection after sleep.' },
  { id: 's_child', parent_session_id: 's_main', title: 'Check the retry policy', project: 'aios', tool: 'claude', status: 'working', pending_input: true, category: 'decision', unread: 1, question: '重连时要保留多少条本地记录？', summary: '已测试离线恢复。两个方案都会保留未发送的草稿。', last_activity: now - 60000 },
  { id: 's_build', title: 'Keep drafts across devices', project: 'studio', tool: 'codex', status: 'waiting', category: 'review', unread: 1, question: '新的设备切换流程已通过回归测试。', summary: '新的设备切换流程已通过回归测试。', last_activity: now - 300000 },
  { id: 's_auth', title: 'Check the batch export', project: 'studio', tool: 'claude', status: 'waiting', category: 'action', unread: 1, provider_issue: { code: 'capacity', phase: 'blocked' }, last_activity: now - 720000 },
  { id: 's_old', title: 'Old report', project: 'studio', tool: 'codex', status: 'waiting', category: 'review', unread: 1, last_activity: now - 200000000 },
  { id: 's_read', title: 'Already read', project: 'studio', tool: 'claude', status: 'waiting', category: 'action', unread: 0, last_activity: now - 250000000 },
  { id: 's_done', title: 'Previous build', project: 'studio', tool: 'codex', status: 'exited', last_activity: now - 300000000 },
];
assert(sessionMatch(sessions[1], 'is:needs @claude #aios 重连'));
assert(!sessionMatch(sessions[1], '#aio'));
assert(!sessionMatch(sessions[3], 'is:waiting'));
assert(!sessionMatch(sessions[5], 'is:needs'));
assert.equal(jumpOrder(sessions, new Set(['s_main']))[0].id, 's_child');
assert.equal(sessions[0].id, 's_main');
const events = [
  { kind: 'you', body: '检查电脑休眠后丢失的会话更新，保留正在编辑的草稿。', delivery: 'read' },
  { kind: 'note', body: '复现了问题：连接已经重建，但页面没有补回断开时漏掉的事件。' },
  { kind: 'edit', title: 'Resume from the last event', chips: ['story-live.js', 'story-live.test.js'], body: '恢复连接后，按最后一条已确认事件的编号补齐记录。' },
  { kind: 'check', title: 'Reconnect tests passed', meta: '3 checks', body: '模拟断网、重新连接和重复消息，三个场景均通过。' },
  { kind: 'report', title: 'Ready for review', body: '### 重新连接后不再丢失更新\n\n已补回遗漏的两条事件。重新连接不会覆盖输入框里的草稿，也不会重复提交请求。\n\n- 已验证：短暂断网与恢复\n- 待验证：不同设备之间的切换' },
].map((event, i) => ({ ...event, ts: now - (5 - i) * 63000 }));
const terminal = [
  '\u001b[36m~/aios  feature/reconnect\u001b[0m', '', '$ node --test test/story-live.test.js', '',
  '  \u001b[32m✔\u001b[0m reconnect from the last event', '  \u001b[32m✔\u001b[0m retain draft across a reconnect', '  \u001b[32m✔\u001b[0m ignore duplicate events', '',
  '  tests    3', '  pass     3', '  fail     0', '', '$ git diff --stat', '',
  ' web/story-live.js          | 18 \u001b[32m++++++++++++++\u001b[31m----\u001b[0m', ' test/story-live.test.js    | 23 \u001b[32m+++++++++++++++++++++++\u001b[0m',
  ' 2 files changed, 37 insertions(+), 4 deletions(-)', '', '  \u001b[36m›\u001b[0m Ready for the next check',
].join('\n');
const browser = await chromium.launch();
try {
  for (const width of [1440, 1024, 820, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 1440 ? 960 : 900 }, locale: 'zh-CN', hasTouch: width <= 820, serviceWorkers: 'block' });
    page.setDefaultTimeout(7000);
    const saved = {}, writes = [], cleanups = [];
    let catalogOffline = false, requested = null;
    const errors = [], launches = [], logs = [], inputs = [], stories = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.streams = [];
      window.EventSource = class { constructor(url) { window.streams.push(url); } addEventListener() {} close() {} };
    });
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== 'http://localhost' || !url.pathname.startsWith('/aios/')) return route.abort();
      const path = url.pathname.slice(6);
      const json = data => route.fulfill({ json: data });
      if (path === 'api/session/s_main/scratch/quick') {
        cleanups.push(req.postDataJSON());
        return json({state:'scanning',quick:true,id:'first'});
      }
      if (path === 'api/session/s_main/scratch' || path === 'api/session/s_main/scratch/scan') {
        if (url.searchParams.has('status')) return json(cleanups.length && !saved.scanned ?
          {state:'cleaning',quick:true,id:'first'} : {state:'idle'});
        if (path.endsWith('/scan')) saved.scanned = true;
        if (cleanups.length && !saved.scanned) {
          return json({state:'done',quick:true,id:'first',removed:3,estimated:134217728,available:10*1024**3,
            skipped:[{path:'qa/profile',reason:'busy'}]});
        }
        return json({state:'ready', id:'review', device:'bb2', handles:true,available:10*1024**3,
          checked_at:Date.now(),totals:{profile:3221225472,other:1048576000},largest:[['learn645',3221225472]],
          rows:Array.from({length:12},(_,i)=>({index:i,kind:'profile',path:'learn645/round-'+i+'/profile',newest:Date.now()-3*86400000,bytes:268435456,cache:33554432}))});
      }
      if (path === 'api/phone/home') return json({ sessions, counts: {} });
      if (path === 'api/version') return json({ version: 'fixture' });
      if (path === 'api/auth/status') return json({ mode: 'cli' });
      if (path === 'api/launch-options' && catalogOffline) return route.fulfill({ status:503, json:{error:'Unavailable'} });
      if (path === 'api/launch-options') return json({ tools, projects: ['studio', 'aios'].map(name => ({ id: 'p_' + name, name, path: '/example/' + name })), executionDevices: [{ id: 'dev', label: 'Development Mac', online: true, default: true }] });
      if (path === 'api/product/resources/sessions') return json({ sessions: sessions.map((s, i) => ({ id: s.id, cpu_percent: [24, 3, 0, 0][i] || 0, memory_bytes: (212 + i * 69) * 1024 ** 2, disk_bytes: (36 + i * 53) * 1024 ** 2, checked_at: now, disk_checked_at: now })) });
      if (path === 'api/session' && req.method() === 'POST') { launches.push(req.postDataJSON()); return json({ error: 'Captured by test; no agent started.' }); }
      const session = sessions.find(s => s.id === path.split('/')[2]);
      if (path.endsWith('/story')) { stories.push(session.id); return json({ sessionId: session.id, status: session.status, events, meta: { source: 'transcript' } }); }
      if (path.endsWith('/log')) { logs.push(session.id); return json({ text: terminal }); }
      if (path.endsWith('/agents')) return json({ agents: ['map', 'knowledge', 'usage', 'council'].map(id => ({ id, active: true, name: id === 'map' ? 'Graph' : id[0].toUpperCase() + id.slice(1) })) });
      if (session && path.endsWith('/agent-change')) {
        if (req.method()==='POST') {
          const body=req.postDataJSON();
          requested=body.cancel ? null : {...body,state:'waiting',detail:'Waiting for this turn to finish.'};
        }
        return json({tool:session.tool,since:null,status:'working',last:{claude:{resume:true}},change:requested});
      }
      if (session && path.endsWith('/settings')) {
        writes.push([session.id, req.postDataJSON()]);
        saved[session.id] = { ...saved[session.id], ...req.postDataJSON() };
        return json({ ...session, ...saved[session.id], applied: 'relaunched' });
      }
      if (/^api\/session\/[^/]+$/.test(path) && session) return json({ ...session, project: { id: 'p_' + session.project, name: session.project }, toolLabel: session.tool === 'codex' ? 'Codex' : 'Claude Code', toolColor: '#85c9e8', execution_node: session.id === 's_child' ? null : 'dev', branch: 'feature/reconnect', model: session.tool + '-model', autonomy: 'ask', effort: 'high', fastCapable: session.tool === 'codex', ...saved[session.id] });
      if (/\/(input|type|answers|key)$/.test(path)) { inputs.push(path); return json({ ok: true }); }
      if (path.startsWith('api/')) return json({});
      const file = resolve(root, extname(path) ? path : 'app.html');
      if (!file.startsWith(root + (root.endsWith(sep) ? '' : sep))) return route.abort();
      try { const body = await readFile(file); return route.fulfill({ body, contentType: ({ '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml' })[extname(file)] || 'application/octet-stream' }); }
      catch { return route.fulfill({ status: 404, body: '' }); }
    });
    const shot = async name => {
      if (process.env.AIOS_TEST_SCREENSHOTS && width === 1440) {
        await page.mouse.move(0, 0);
        await page.locator('#dk-toast').waitFor({ state: 'hidden' });
        await page.screenshot({ path: resolve(process.env.AIOS_TEST_SCREENSHOTS, name + '.png'), animations: 'disabled' });
      }
    };
    const visible = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.goto('http://localhost/aios/?desktop=1');
    await page.locator('[data-dk-card][data-sid=s_child]').waitFor();
    assert.equal(await page.locator('#dk-needs-count').innerText(), '3 in 24h');
    assert.equal(await page.locator('#dk-older-needs-count').textContent(), '1');
    await visible();
    if (width === 1440) await page.waitForFunction(() => document.querySelector('.dk-res-value').textContent === '24%');
    await shot('inbox');
    const card = page.locator('[data-dk-card][data-sid=s_child]');
    await card.locator('[data-dk-reply]').click();
    await card.locator('textarea').fill('保留草稿');
    await page.evaluate(async () => {
      const { upsertSession } = await import('/aios/shell.js');
      upsertSession({ id: 's_child', question: '新的问题，不能沿用旧选项。', last_key: { id: 87 } });
    });
    assert(await card.locator('[data-dk-send]').isDisabled());
    assert(await card.locator('[data-dk-dismiss]').isDisabled());
    await card.locator('textarea').press('Control+Enter');
    assert.deepEqual(inputs, []);
    await card.locator('[data-latest-report]').click();
    assert.match(await card.innerText(), /新的问题/);
    assert(await card.locator('[data-dk-send]').isEnabled());
    if (width === 1440) {
      // A late failure must not re-enable the old reply shortcut after a new question arrived.
      await page.route('**/s_child/input', async route => {
        await page.evaluate(async () => {
          const { upsertSession } = await import('/aios/shell.js');
          upsertSession({ id: 's_child', question: '又一个新的问题', last_key: { id: 88 } });
        });
        await route.fulfill({ status: 503, json: { error: 'offline' } });
      }, { times: 1 });
      await card.locator('[data-dk-send]').click();
      await page.locator('#dk-toast').filter({ hasText: 'offline' }).waitFor();
      assert(await card.locator('[data-dk-send]').isDisabled());
      await card.locator('textarea').press('Control+Enter');
      await card.locator('[data-latest-report]').click();
      assert(await card.locator('[data-dk-send]').isEnabled());
    }
    await page.locator('[data-queue-filter=review]').click();
    assert.equal(await card.isVisible(), false);
    assert.equal(await page.locator('[data-dk-card]:visible').count(), 1);
    await page.locator('#dk-filter-q').fill('does-not-exist');
    await page.locator('#dk-filter-empty button').click();
    assert.equal(await card.locator('textarea').inputValue(), '保留草稿');
    assert(!stories.includes('s_old'));
    await page.keyboard.press('Control+k');
    const query = page.locator('#dk-palette-q');
    await query.fill('is:stopped');
    assert.match(await page.locator('.dk-pal-item.sel').innerText(), /Previous build/);
    await query.fill('@claude #aios 重连');
    assert.equal(await page.locator('.dk-pal-item').count(), 0, 'superseded prompt is no longer searchable');
    await query.fill('@claude #aios 新的问题');
    assert.equal(await page.locator('.dk-pal-item').count(), 1);
    await query.fill('');
    await shot('jump');
    await page.keyboard.press('Escape');
    if (width < 721) await page.locator('#dk-menu-btn').click();
    const family = page.locator('#dk-sessions [data-agent-family="s_main"]');
    const alert = family.locator('[data-helper-needs]');
    const disclosure = family.locator('.dk-agent-helpers > summary');
    await alert.scrollIntoViewIfNeeded();
    const a = await alert.boundingBox(), d = await disclosure.boundingBox();
    const touch = width <= 820, gap = d.x - a.x - a.width;
    assert(a.width >= (touch ? 36 : 28) && a.height >= (touch ? 36 : 24));
    assert(d.width >= 40 && d.height === a.height && gap >= (touch ? 4 : 3));
    assert(d.x + d.width - a.x <= (touch ? 84 : 75), 'leave room for long session titles');
    assert.equal(await disclosure.locator('button').count(), 0, 'alerts must not be inside the expand target');
    if (!touch) {
      const highlights = () => family.evaluate(el => ['[data-helper-needs]', '.dk-agent-helpers > summary']
        .map(selector => getComputedStyle(el.querySelector(selector)).backgroundColor !== 'rgba(0, 0, 0, 0)'));
      const title = family.locator('[data-agent-root] b').first();
      const before = await title.boundingBox();
      await alert.hover();
      assert.deepEqual(await highlights(), [true, false], 'only the alert lights up');
      await disclosure.hover();
      assert.deepEqual(await highlights(), [false, true], 'highlight moves immediately to the disclosure');
      assert.deepEqual(await title.boundingBox(), before, 'hover preserves the available title space');
    }
    const press = (x, y) => width <= 820 ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    await press(d.x - gap / 2, d.y + d.height / 2);
    assert.equal(await family.locator('.dk-agent-helpers').getAttribute('open'), null, 'gap is inert');
    await press(d.x + 2, d.y + d.height / 2);
    assert(await family.locator('[data-sid="s_child"]').isVisible(), 'left edge expands the helper list');
    await press(d.x + d.width - 2, d.y + d.height / 2);
    assert.equal(await family.locator('.dk-agent-helpers').getAttribute('open'), null);
    await press(a.x + a.width - 2, a.y + a.height / 2);
    await page.waitForURL('**/session?id=s_child');
    await page.locator('#session-title-value').waitFor();
    await page.locator('#workspace-add').click(); await page.locator('#peer-review').click();
    assert.match(await page.locator('#nl-heading').innerText(), /Codex/);
    assert.equal(await page.locator('#nl-device').inputValue(), '', 'unknown source must not preselect another device');
    await page.locator('#nl-go').click();
    assert.deepEqual(launches, []);
    assert.match(await page.locator('#nl-gate').innerText(), /device/);
    await page.locator('#nl-cancel').click();
    await page.keyboard.press('Control+k');
    await query.fill('@codex #aios reconnect');
    await page.evaluate(async () => {
      const { upsertSession } = await import('/aios/shell.js');
      upsertSession({ id: 's_incoming', tool: 'codex', project: 'aios', title: 'Reconnect now', status: 'waiting', unread: 1, category: 'decision', last_activity: Date.now() });
    });
    await query.press('Enter');
    await page.waitForURL('**/session?id=s_main');
    await page.locator('#story-panel .story-body').first().waitFor();
    await page.locator('#session-title-value').waitFor();
    assert.deepEqual(logs, []);
    if (width===1440 || width===390) {
      const original = page.url(), story = page.locator('#story-panel'), composer = page.locator('#message-box');
      const geometry = () => Promise.all([story.boundingBox(),composer.boundingBox()]);
      const before = await geometry();
      const menu = page.locator('#session-actions-menu');
      const snap = async (target, name) => {
        if (process.env.SCRATCH_SHOTS) await target.screenshot({path:resolve(process.env.SCRATCH_SHOTS,name+'-'+width+'.png')});
      };
      await page.locator('#session-more').click();
      const position = await menu.locator('[data-quick-clean]').boundingBox();
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('aios:story-rollup', {detail:{sessionId:'s_main',text:'30 min active'}})));
      assert.deepEqual(await menu.locator('[data-quick-clean]').boundingBox(),position);
      await snap(menu,'menu');
      await menu.locator('[data-quick-clean]').click();
      await page.locator('.scratch-note[data-busy]').waitFor();
      assert.deepEqual(await geometry(),before);
      await snap(page.locator('.scratch-note'),'busy');
      const switchSession = async target => {
        await page.evaluate(async id=>(await import('/aios/navigation.js')).navigate('session?id='+id),target);
        await page.waitForURL('**/session?id='+target);
        await page.locator('#story-panel .story-body').first().waitFor();
      };
      await switchSession('s_child');
      assert.equal(await page.locator('.scratch-note').count(),0);
      assert.equal(await page.locator('#session-more[data-cleaning]').count(),0);
      const badge = page.locator('#dk-sessions [data-dk-sess][data-sid=s_main][data-cleaning]');
      await badge.waitFor({state:'attached'});
      assert.equal(await badge.locator('.dk-dot').evaluate(el=>getComputedStyle(el,'::after').borderTopStyle),'solid');
      if (width===1440) await snap(badge,'background');
      await switchSession('s_main');
      await page.locator('#session-more[data-cleaning]').waitFor();
      await page.locator('.scratch-note[data-busy]').waitFor();
      assert.match(await page.locator('.scratch-note').innerText(),/Clearing unused caches/);
      await page.locator('.scratch-note:not([data-busy])').waitFor();
      assert.equal(await badge.count(),0);
      assert.match(await page.locator('.scratch-note').innerText(),/128.0 MiB/);
      assert.deepEqual(cleanups,[{confirm:true}]);
      assert.deepEqual(await geometry(),before);
      await page.locator('[data-note-review]').click();
      assert.match(await page.locator('.scratch-files').innerText(), /1 skipped/);
      await page.locator('[data-close-review]').click();
      await page.locator('#session-more').click();
      await menu.locator('[data-review-files]').click();
      await page.locator('.scratch-files [data-category]').waitFor();
      assert.equal(saved.scanned,true,'Review opens a new inventory even after skipped files');
      await snap(page.locator('.scratch-files'),'files');
      await page.locator('[data-category]').selectOption('profile');
      await page.locator('[data-review-confirm]').click();
      assert(await page.locator('[data-remove]').isDisabled());
      await page.locator('[data-dismiss]').click();
      await page.locator('[data-close-review]').click();
      assert.equal(page.url(),original);
      assert.deepEqual(await geometry(),before);
    }
    await page.locator('#session-more').click(); await page.locator('#session-pin').click();
    assert.equal(await page.locator('#dk-sessions [data-pinned][data-sid=s_main]').count(), 1);
    await page.locator('.story-find-toggle').click();
    await page.locator('.story-find input').fill('草稿');
    assert.equal(await page.locator('.story-find [role=status]').textContent(), '2/2');
    await page.locator('.story-find input').press('Shift+Enter');
    assert.equal(await page.locator('.story-match').getAttribute('data-kind'), 'you');
    await page.locator('.story-find input').fill('');
    await page.locator('.story-find select').selectOption('evidence');
    assert.equal(await page.locator('.story-find [role=status]').textContent(), '2/2');
    await page.locator('.story-find input').press('Escape');
    await visible();
    const identity = page.locator('#session-identity');
    const mark = page.locator('[data-rail-toggle]');
    if (width === 1440) await page.locator('#dk-side [data-dk-collapse]').click();
    assert(await mark.isVisible());
    assert(Number(await mark.getAttribute('data-count')) > 0);
    assert.equal(await identity.locator('b').textContent(), 'aios');
    await identity.click();
    assert.equal(await page.locator('#session-details :is(button, a)').count(), 6);
    assert.equal(await page.locator('[data-session-project]').getAttribute('href'), 'projects?project=p_aios');
    await page.locator('[data-session-rename]').click();
    assert.equal(await page.locator('#session-title-input').inputValue(), sessions[0].title);
    await page.locator('#session-title-input').press('Escape');
    await identity.press('ArrowDown');
    await page.keyboard.press('Escape');
    assert(await page.locator('#session-details').isHidden());
    assert(await identity.evaluate(el => document.activeElement === el));
    await identity.click();
    await page.locator('[data-session-resources]').click();
    assert(await page.locator('.rail-compare input').isChecked());
    assert.equal(await page.locator('.rail-compare tbody tr').count(), 2);
    await page.locator('.rail-compare [aria-label="Close resource comparison"]').click();
    if (width === 1440) await mark.click();
    const positions = () => page.locator('.workspace-tabs > button:not([data-optional-workspace])').evaluateAll(
      tabs => tabs.map(t => { const { x, y, width, height } = t.getBoundingClientRect(); return [x, y, width, height]; })
    );
    const initial = await positions();
    assert.equal(initial.length, 3);
    assert(initial.every(([, , w, h]) => w > 0 && h > 0));
    const split = page.locator('#workspace-split');
    assert(await split.isVisible());
    assert.equal(await page.locator('#s-badge small').textContent(), 'dev');
    await split.click();
    await page.waitForFunction(() => window.streams.includes('api/session/s_main/stream'));
    // Narrow devices start at the current PTY frame to avoid replaying old wide layouts.
    assert.deepEqual(logs, width <= 600 ? [] : ['s_main'], 'raw history is only bootstrapped on larger screens');
    const boxes = () => page.evaluate(() => ['#story-panel', '#term', '#message-box'].map(s => document.querySelector(s).getBoundingClientRect().toJSON()));
    const bounds = await boxes();
    if (width >= 820) {
      assert(bounds[0].right <= bounds[1].left + 1 && bounds[0].width > 350 && bounds[1].width > 350);
      assert(bounds[2].right <= bounds[1].left && bounds[2].bottom <= 961);
    } else assert(bounds[0].bottom <= bounds[1].top && bounds[1].bottom <= bounds[2].top);
    await shot('split');
    assert.deepEqual(await positions(), initial, 'Story to Split must keep all three targets fixed');
    await page.locator('.workspace-tabs [data-mode=terminal]').click();
    assert(await page.locator('#term-draft').isVisible());
    assert.deepEqual(await positions(), initial, 'adding the second Terminal action must not move the tabs');
    await page.locator('.workspace-tabs [data-mode=story]').click();
    assert(await page.locator('#story-find').isVisible());
    assert.deepEqual(await positions(), initial, 'returning to Story must not move the tabs');
    await split.click();
    await page.setViewportSize({ width: 500, height: 900 });
    await page.locator('#session-shell.stacked').waitFor();
    assert(await split.isVisible());
    assert(await page.locator('#term').isVisible());
    assert(await page.locator('#s-badge small').isVisible());
    const narrow = await boxes();
    assert(narrow[0].bottom <= narrow[1].top && narrow[1].bottom <= narrow[2].top);
    await page.setViewportSize({ width, height: width === 1440 ? 960 : 900 });
    await page.locator('[data-mode=story]').click();
    assert(await page.locator('#term').isHidden());
    await page.locator('#reply').fill('只检查重连逻辑');
    await page.locator('#attach-desktop').click();
    await page.locator('#composer-add-menu button').filter({ hasText:'Verify' }).click();
    assert.match(await page.locator('#reply').inputValue(), /^只检查重连逻辑[\s\S]*Verify the requested behavior/);
    const draft = await page.locator('#reply').boundingBox();
    const controls = await page.locator('#send').boundingBox();
    assert(draft.y + draft.height <= controls.y && draft.x + draft.width >= controls.x + controls.width - 2);
    await page.locator('#composer-settings-toggle').click();
    await page.locator('#composer-settings-popover [data-set=effort]').waitFor();
    const toggle = page.locator('#composer-settings-toggle');
    assert.equal(await toggle.locator('svg').count(),2);
    assert.equal(await toggle.textContent(),'reasoning');
    const settings = page.locator('#composer-settings-popover');
    assert.equal(await settings.locator('[data-set=model]').inputValue(),'codex-model');
    assert.equal(await settings.locator('[data-set=effort]').inputValue(),'high');
    assert.equal(await settings.locator('[data-set=autonomy]').inputValue(),'ask');
    assert.equal(await settings.locator('#composer-hint').innerText(),'Send with Enter');
    const preserved=await page.locator('#reply').inputValue();
    await settings.locator('.agent-option').click();
    const handoff=page.locator('dialog.agent-change');
    await handoff.locator('form').waitFor();
    assert.equal(await handoff.locator('[name=mode]').inputValue(),'resume');
    await handoff.locator('[data-tool=codex]').click();
    assert.equal(await handoff.locator('#agent-heading').innerText(),'Refresh context');
    await handoff.locator('[data-tool=claude]').click();
    await handoff.locator('[name=effort]').selectOption('medium');
    assert.equal(requested,null);
    if (process.env.AIOS_AGENT_SHOTS) await page.screenshot({path:resolve(process.env.AIOS_AGENT_SHOTS,'change-'+width+'.png')});
    await handoff.locator('[type=submit]').click();
    await handoff.locator('[data-cancel]').waitFor();
    assert.equal(requested.effort,'medium');
    assert.equal(requested.immediate,false);
    await handoff.locator('[data-cancel]').click();
    await handoff.locator('form').waitFor();
    await page.keyboard.press('Escape');
    await handoff.waitFor({state:'detached'});
    assert.equal(requested,null);
    assert.equal(await page.locator('#reply').inputValue(),preserved);
    await toggle.click();
    if (width <= 820) {
      assert.equal(await settings.locator('#composer-hint').getAttribute('aria-pressed'), 'false');
      assert.match(await settings.locator('#run-help').innerText(), /^Enter adds a line/);
      await settings.locator('#composer-hint').click();
      assert.match(await settings.locator('#run-help').innerText(), /^Enter sends/);
      await settings.locator('#composer-hint').click();
    }
    if (width === 1440) {
      const text = await page.locator('#reply').inputValue();
      await settings.locator('[data-set=effort]').selectOption('xhigh');
      await settings.locator('[data-toggle=fastMode]').click();
      await settings.locator('[data-toggle=fastMode][aria-pressed=true]').waitFor();
      await settings.locator('#composer-hint').click();
      assert.equal(writes.length,2);
      assert.deepEqual(writes,[['s_main',{effort:'xhigh'}],['s_main',{fastMode:true}]]);
      assert.equal(await page.locator('#reply').inputValue(),text);
    }
    await page.locator('#composer-settings-close').click();
    await page.locator('#workspace-add').click(); await page.locator('#peer-review').click();
    await page.locator('#nl-ref').waitFor();
    assert.equal(await page.locator('#nl-project').inputValue(), 'p_aios');
    assert.equal(await page.locator('#nl-ref').inputValue(), 'feature/reconnect');
    assert.equal(await page.locator('#nl-auto').inputValue(), 'ask');
    assert.equal(await page.locator('#nl-model').inputValue(), 'claude-model');
    await visible(); await shot('review');
    await page.locator('#nl-ref').fill('HEAD'); await page.locator('#nl-go').click();
    assert.deepEqual(launches, []);
    await page.locator('#nl-ref').fill('feature/reconnect'); await page.locator('#nl-go').click();
    await page.waitForFunction(() => document.querySelector('#nl-gate').textContent.includes('Captured'));
    assert.equal(launches.length, 1);
    assert.equal(launches[0].project_id, 'p_aios'); assert.equal(launches[0].tool, 'claude'); assert.equal(launches[0].autonomy, 'ask');
    assert.match(launches[0].task, /feature\/reconnect/);
    assert.doesNotMatch(launches[0].task, /只检查重连逻辑|检查电脑休眠/);
    await page.locator('#nl-cancel').click();
    assert.match(await page.locator('#reply').inputValue(), /只检查重连逻辑/);
    assert.deepEqual(inputs, [], 'navigation and templates must not send text or keys to the CLI');
    assert.deepEqual(errors, []);
    if (width === 1440) {
      catalogOffline = true;
      await page.reload();
      await page.locator('#composer-settings-toggle').click();
      await page.locator('#run-notice button').waitFor();
      assert.equal(await toggle.textContent(),'codex-model');
      assert.equal(await settings.locator('[data-set=autonomy]').inputValue(),'ask');
      catalogOffline = false;
      await page.locator('#run-notice button').click();
      await settings.locator('[data-set=effort]').waitFor();
      assert.equal(await settings.locator('[data-set=effort]').inputValue(),'xhigh');
      assert.equal(await settings.locator('[data-toggle=fastMode]').getAttribute('aria-pressed'),'true');
      assert.equal(await toggle.textContent(),'reasoning');
      assert.equal(writes.length,2);
    }
    await page.close();
    console.log(`workspace flow passed at ${width}: inbox, search, pin, Story, split, templates, review draft`);
  }
} finally { await browser.close(); }
