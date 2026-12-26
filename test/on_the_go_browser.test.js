import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const webRoot = join(root, 'web');
const outDir = process.env.AIOS_VOICE_VISUAL_DIR || join(tmpdir(), 'on-the-go-' + process.pid);
mkdirSync(outDir, { recursive: true });
const subscriptions = [];
const mime = { '.mjs':'text/javascript', '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css' };
const readBody = (req) => new Promise((resolve) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => resolve(body));
});

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/aios/harness') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><meta charset="utf-8"><base href="/aios/"><link rel="stylesheet" href="styles.css"><script type="module">
      const onTheGo = await import('./on-the-go.js');
      window.__onTheGoCalls = [];
      onTheGo.setOnTheGoVoiceAdapter({
        active: () => false,
        prepare: async ({ requestMic } = {}) => ({ audio: true, mic: requestMic ? true : null }),
        prepareUpdate: async () => {
          if (window.__holdPreparation) await new Promise(resolve => { window.__releasePreparation = resolve; });
          return { summary: 'V25、V26、V27 全部实测完毕。已选定 V25 并上线，开机默认使用这一版。', preparationId: 'ready-fixture', expiresAt: Date.now() + 60000 };
        },
        start: async (options) => { window.__onTheGoCalls.push(options); },
        stop: () => {},
      });
      window.__onTheGo = onTheGo;
      window.__ready = true;
    </script>`);
    return;
  }
  if (url.pathname === '/aios/api/vapidPublicKey') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ key: 'AA' }));
    return;
  }
  if (url.pathname === '/aios/api/subscribe' && req.method === 'POST') {
    subscriptions.push(JSON.parse(await readBody(req)));
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
    return;
  }
  if (url.pathname === '/aios/api/voice/threads') {
    res.writeHead(200, { 'content-type':'application/json' });
    res.end(JSON.stringify({threads:[{id:'s_old',project:'AIOS',title:'Report readiness'}],agenda:[{sessionId:'s_old'}]})); return;
  }
  if (url.pathname === '/aios/api/voice/start') {
    const b = JSON.parse(await readBody(req));
    assert.equal(b.source, 'project-assistant');
    assert.equal(b.preparationId, 'fixture');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ voiceId: 'fixture', preparationId:'fixture', confirmationRequired:true, streamInput:true, priority:'Ready for review', say: 'The briefing is already ready. Review the new voice layout.', listen: true,
      current: { reportId:12, sessionId: 's_old', project: 'AIOS', module: 'Voice Assistant', workstream: 'Report readiness', n: 1, total: 1 } }));
    return;
  }
  if (url.pathname === '/aios/omni-input.js') {
    res.writeHead(200, { 'content-type':'text/javascript' });
    res.end('export function listenOmni({signal}) { return new Promise(resolve=>signal.addEventListener("abort",()=>resolve({text:""}))) }');
    return;
  }
  let relative = url.pathname.replace(/^\/aios\/?/, '');
  const file = normalize(join(webRoot, relative));
  if (!file.startsWith(webRoot)) { res.writeHead(403); res.end(); return; }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/aios/`;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const subscription = {
      endpoint: 'https://push.example/sub',
      expirationTime: null,
      toJSON: () => ({ endpoint: 'https://push.example/sub', expirationTime: null, keys: { p256dh: 'p', auth: 'a' } }),
    };
    const registration = {
      pushManager: {
        getSubscription: async () => subscription,
        subscribe: async () => subscription,
      },
    };
    Object.defineProperty(window, 'PushManager', { configurable: true, value: function PushManager() {} });
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: { permission: 'granted', requestPermission: async () => 'granted' },
    });
    // Keep the orchestration test independent of Chromium's user-activation rules for Web Audio;
    // the production enable tap primes audio synchronously, while this fixture observes call routing.
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: undefined });
    Object.defineProperty(window, 'webkitAudioContext', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        ready: Promise.resolve(registration),
        getRegistration: async () => registration,
        register: async () => registration,
      },
    });
  });
  await page.goto(base + 'harness', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ready);

  const result = await page.evaluate(async () => {
    window.__onTheGo.setVoiceUpdateStyle('walkie');
    const old = { id: 's_old', project: 'Old project', status: 'waiting', unread: 1, category: 'review', last_key: { id: 10 }, last_activity: Date.now() };
    window.__onTheGo.observeOnTheGoNeeds([old]); // normal-load baseline: no surprise speech
    await new Promise((resolve) => setTimeout(resolve, 20));
    const baselineCalls = window.__onTheGoCalls.length;

    await window.__onTheGo.toggleOnTheGo(); // explicit enable reads the current queue once
    await new Promise((resolve) => setTimeout(resolve, 30));
    const enabledCalls = [...window.__onTheGoCalls];

    window.__onTheGo.observeOnTheGoNeeds([old]); // same report episode: no repeat
    await new Promise((resolve) => setTimeout(resolve, 30));
    const unchangedCalls = window.__onTheGoCalls.length;

    const updated = { ...old, project: 'Changed project', last_key: { id: 11 }, last_activity: Date.now() };
    window.__onTheGo.observeOnTheGoNeeds([updated]);
    await new Promise((resolve) => setTimeout(resolve, 40));
    const updatedCalls = [...window.__onTheGoCalls];

    await window.__onTheGo.toggleOnTheGo();
    window.__onTheGo.observeOnTheGoNeeds([{ ...updated, last_key: { id: 12 } }]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    return {
      baselineCalls,
      enabledCalls,
      unchangedCalls,
      updatedCalls,
      afterOffCalls: window.__onTheGoCalls.length,
      state: window.__onTheGo.onTheGoState(),
    };
  });

  assert.equal(result.baselineCalls, 0, 'a normal launch does not read an existing queue');
  assert.deepEqual(result.enabledCalls.map((call) => call.focusSessionId), ['s_old'], 'the enable tap starts one guided pass');
  assert.equal(result.unchangedCalls, 1, 'an unchanged report is never announced twice');
  assert.deepEqual(result.updatedCalls.map((call) => call.focusSessionId), ['s_old', 's_old'],
    'a new report episode for the same project starts a new focused pass');
  assert.equal(result.afterOffCalls, 2, 'turning the on-the-go assistant off stops future foreground announcements');
  assert.equal(result.state.enabled, false);
  assert.equal(subscriptions[0]?.aios?.onTheGo, true, 'this device subscribes with on-the-go delivery enabled');
  assert.equal(subscriptions[0]?.aios?.voiceStyle, 'walkie', 'the push subscription retains the chosen walkie-talkie style');
  assert.equal(subscriptions.at(-1)?.aios?.onTheGo, false, 'turning it off clears only its on-the-go preference');

  // Call style asks before any microphone or report audio begins. Accept starts the same focused
  // assistant; Not now silences that snapshot without removing it from Needs You.
  const callOffer = await page.evaluate(async () => {
    window.__onTheGo.setVoiceUpdateStyle('call');
    window.__holdPreparation = true;
    await window.__onTheGo.toggleOnTheGo();
    await new Promise((resolve) => setTimeout(resolve, 30));
    return { beforeAccept: window.__onTheGoCalls.length, beforeReady: window.__onTheGo.onTheGoState() };
  });
  assert.equal(callOffer.beforeReady.incoming, null, 'no call interrupts the operator while its briefing or audio is still generating');
  assert.equal(await page.locator('dialog.va').count(), 0);
  await page.evaluate(() => { window.__holdPreparation = false; window.__releasePreparation(); });
  await page.waitForFunction(() => window.__onTheGo.onTheGoState().incoming);
  callOffer.offered = await page.evaluate(() => window.__onTheGo.onTheGoState());
  await page.locator('[data-voice-update-call]').waitFor();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('dialog.va-call')).backgroundColor === 'rgb(20, 26, 31)');
  await page.screenshot({ path: join(outDir, 'incoming-call-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  const callBox = await page.locator('dialog.va-call').boundingBox();
  assert.ok(callBox && callBox.x >= 0 && callBox.x + callBox.width <= 390 && callBox.y >= 0 && callBox.y + callBox.height <= 844 && callBox.height < 440,
    'the incoming call and both choices fit an iPhone PWA viewport');
  await page.screenshot({ path: join(outDir, 'incoming-call-phone.png') });
  await page.locator('[data-voice-call-accept]').click();
  await page.setViewportSize({ width: 1280, height: 720 });
  const callResult = await page.evaluate(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    const afterAccept = window.__onTheGoCalls.length;
    const latest = { id: 's_old', project: 'Another update', status: 'waiting', unread: 1, category: 'review', last_key: { id: 13 }, last_activity: Date.now() };
    window.__onTheGo.observeOnTheGoNeeds([latest]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const offeredAgain = window.__onTheGo.onTheGoState();
    document.querySelector('[data-voice-call-decline]')?.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return {
      afterAccept,
      offeredAgain,
      afterDecline: window.__onTheGo.onTheGoState(),
      callsAfterDecline: window.__onTheGoCalls.length,
    };
  });
  assert.equal(callOffer.offered.style, 'call');
  assert.equal(callOffer.offered.incoming.id, 's_old');
  assert.equal(callResult.afterAccept, callOffer.beforeAccept + 1,
    'Accept starts the same focused Voice Assistant only after consent');
  assert.equal(callResult.offeredAgain.incoming.id, 's_old', 'a genuinely new report offers another call');
  assert.equal(callResult.afterDecline.incoming, null, 'Not now closes the incoming call');
  assert.equal(callResult.callsAfterDecline, callResult.afterAccept,
    'Not now never starts speech or sends feedback');
  assert.equal(subscriptions.at(-1)?.aios?.voiceStyle, 'call', 'the device updates push delivery to call style');

  // An enabled PWA can be suspended or relaunched between two reports. Persisted report keys
  // distinguish the old queue from the genuinely new work instead of baselining both on every load.
  await page.evaluate(() => {
    localStorage.setItem('aios.on-the-go.enabled', '1');
    localStorage.setItem('aios.voice-updates.style', 'walkie');
    localStorage.setItem('aios.on-the-go.announced', JSON.stringify(['s_old:11']));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ready);
  const relaunchedCalls = await page.evaluate(async () => {
    window.__onTheGo.observeOnTheGoNeeds([{
      id: 's_old',
      project: 'Changed while suspended',
      status: 'waiting',
      unread: 1,
      category: 'review',
      last_key: { id: 12 },
      last_activity: Date.now(),
    }]);
    await new Promise((resolve) => setTimeout(resolve, 40));
    return window.__onTheGoCalls;
  });
  assert.deepEqual(relaunchedCalls.map((call) => call.focusSessionId), ['s_old'],
    'an enabled PWA announces a report that arrived while the previous page was gone');

  // Hold prepared playback open while inspecting the live briefing. Decoding the placeholder
  // blob as real audio races these assertions against the microphone retry state on CI.
  await page.evaluate(async () => {
    window.AudioContext = class { resume() { return Promise.resolve(); } };
    Object.defineProperty(window, 'Audio', { configurable: true, value: class {
      async play() { this.onplaying?.(); }
      pause() { this.onpause?.(); }
    } });
    const voice = await import('./voicemode.js');
    window.closedUpdate = false;
    window.update = voice.startVoiceMode({ focusSessionId: 's_old',
      preparedUpdate: { preparationId: 'fixture', say: 'The briefing is already ready. Review the new voice layout.', segments:[{text:'The briefing is already ready.',start:0},{text:'Review the new voice layout.',start:5}],
        audioBlob: new Blob(['audio']) } }).then(() => { window.closedUpdate = true; });
  });
  const dialog = page.locator('dialog.va[data-phase=speaking]');
  await dialog.locator('.va-feed mark').waitFor();
  assert.equal(await page.evaluate(() => window.closedUpdate), false);
  assert.match(await dialog.locator('header strong').innerText(), /Voice Assistant/);
  assert.match(await dialog.locator('#va-thread option:checked').innerText(), /AIOS.*Report readiness/);
  assert.equal(await dialog.locator('article').count(), 1);
  assert.equal(await dialog.locator('[data-start]').innerText(), 'Interrupt');
  assert.equal(await dialog.locator('[data-now]').isVisible(), false);
  for (const [name,width,height] of [['desktop',1280,820],['phone',390,844],['landscape',844,390]]) {
    await page.setViewportSize({width,height});
    await page.screenshot({path:join(outDir,name+'.png')});
    for (const selector of ['[data-close]','[data-start]','[data-stop]','form textarea']) {
      const box = await dialog.locator(selector).boundingBox();
      assert.ok(box && box.x>=0 && box.y>=0 && box.x+box.width<=width+1 && box.y+box.height<=height+1, name+' '+selector);
    }
  }
  await dialog.locator('[data-close]').click();
  await page.evaluate(() => window.update);
  assert.equal(await page.evaluate(() => window.closedUpdate), true);
  assert.equal(await page.locator('dialog.va').count(), 0);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

console.log('on_the_go_browser.test ok');
