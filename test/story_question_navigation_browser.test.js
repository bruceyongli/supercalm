import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

const question = (index, extra = {}) => ({
  kind: 'ask', askMode: 'async', ts: 100 + index, askId: 'current', questionId: String(index),
  questionIndex: index, body: index ? 'Choose the deployment window.' : 'Which device should run the checks?',
  options: (index ? ['Today', 'Tomorrow'] : ['Laptop', 'Desktop']).map(label => ({label})), ...extra,
});
const history = [
  ...['answered', 'closed', 'cancelled', 'historical', 'indent'].map((flag, i) =>
    question(0, { ts: i + 1, [flag]: true, askId: 'old-' + i, body: 'Previous question ' + i })),
  { kind: 'note', ts: 20, body: 'Review of the previous turn.\n\n'.repeat(16) },
];
const later = [{kind: 'report', ts: 200, body: 'Progress while waiting for the operator.\n\n'.repeat(22)}];
const active = [question(0), question(1)];
const fixture = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
  '<link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/story-reading.css">' +
  '<style>body{margin:0;display:block}#story-panel{height:590px;width:100%}</style>' +
  '<div id="session-shell"><section class="story-panel" id="story-panel" data-agent="Codex"></section><textarea id="reply">My draft</textarea></div>' +
  '<script type="module">window.story=await import("/story-view.js");' +
  'window.mount=sessionId=>story.initStoryView({sessionId,panel:document.querySelector("#story-panel")});' +
  'await mount("s_test");window.ready=true;</script>';

for (const [engine, width] of [[chromium, 1280], [webkit, 390]]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport:{width, height:790}, hasTouch: width === 390 });
    const errors = [], writes = [];
    let questions = active, terminal = null, status = 'working', hold;
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (path === '/') return route.fulfill({ contentType:'text/html', body:fixture });
      if (path.endsWith('/story')) {
        const id = path.split('/')[3];
        if (hold) await hold;
        return route.fulfill({ json: { sessionId:id, status, pendingQuestion:terminal,
          liveStatus:status === 'working' ? {verb:'Checking the workspace',detail:'12m 43s · ↓ 6.9k tokens'} : null,
          events: [...history, ...questions, ...later], meta: {source:'transcript', file:id} } });
      }
      if (route.request().method() === 'POST') writes.push(path);
      if (/^\/[\w-]+\.(js|css)$/.test(path)) return route.fulfill({
        body:await readFile(new URL('../web' + path, import.meta.url)),
        contentType:path.endsWith('.js') ? 'text/javascript' : 'text/css',
      });
      return route.abort();
    });
    const refresh = () => page.evaluate(() => story.refreshStory());
    const feed = page.locator('.story-feed'), jump = page.locator('[data-story-questions]');
    const latest = page.locator('[data-story-latest]');
    const position = index => page.locator('[data-story-key="ask|current|' + index + '"]').evaluate(el =>
      el.getBoundingClientRect().top - document.querySelector('.story-feed').getBoundingClientRect().top);
    const located = async index => {
      const y = await position(index);
      assert.ok(y >= -1 && y < 90, 'expected question near the top, got ' + y);
    };
    const draft = page.locator('#reply');
    await page.goto('http://localhost/');
    await page.waitForFunction(() => window.ready);
    await settle();
    await located(0);
    assert.equal(await jump.isVisible(), false);
    assert.equal(await page.locator('[data-question-call]').count(), 2);
    await feed.locator('[data-kind=note]').evaluate(el => { el.style.paddingBottom = '195px'; });
    await settle(); await located(0);
    await latest.click();
    assert.equal(await jump.innerText(), '2 questions');
    assert.equal(await jump.getAttribute('data-direction'), 'up');
    const stop = await page.locator('[data-interrupt]').boundingBox();
    assert.ok(stop.y + stop.height <= (await jump.boundingBox()).y, 'the shortcut must not cover Stop');
    const feedSize = await feed.boundingBox();
    await refresh();
    assert.equal(await latest.isVisible(), false, 'refresh respects Latest');
    await jump.click(); await located(0);
    await page.getByRole('button', {name:'Laptop'}).click();
    assert.deepEqual(await feed.boundingBox(), feedSize, 'changing the target never resizes the feed');
    await latest.click();
    assert.equal(await jump.innerText(), '1 question');
    await page.reload(); await page.waitForFunction(() => window.ready);
    await settle(); await located(1);
    assert.equal(await page.getByRole('button', {name:'Laptop'}).getAttribute('aria-pressed'), 'true');
    await feed.evaluate(el => { el.scrollTop = 160; });
    await settle();
    assert.equal(await jump.getAttribute('data-direction'), 'down');
    await jump.click(); await located(1);
    await page.getByRole('button', {name:'Tomorrow'}).click();
    await latest.click();
    assert.equal(await jump.innerText(), 'Review answers');
    await jump.click();
    await page.locator('[data-story-async-send]').waitFor();
    assert.equal(await draft.inputValue(), 'My draft');
    assert.deepEqual(writes, [], 'navigation never sends a draft or an answer');

    // Merging retains older rows, but absent questions cannot survive as live controls.
    questions = [];
    await refresh();
    assert.equal(await page.locator('[data-question-call]').count(), 0);
    assert.equal(await jump.isVisible(), false);
    await feed.evaluate(el => { el.scrollTop = 160; }); await settle();
    status = 'waiting';
    terminal = {ts:300,body:'Allow this tool?',options:[{label:'Allow'}, {label:'Cancel'}]};
    await refresh(); await settle();
    assert.equal(await feed.evaluate(el => el.scrollTop), 160, 'a live prompt never steals a reading position');
    assert.equal(await jump.getAttribute('data-direction'), 'down');
    await jump.click();
    const bottom = await feed.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    assert.ok(bottom < 2);
    assert.equal(await jump.isVisible(), false);
    terminal = null;
    await refresh();
    assert.equal(await jump.isVisible(), false);

    // An intentional gesture on a cached paint wins over a late first response.
    await page.evaluate(() => mount('s_other'));
    let release;
    hold = new Promise(resolve => { release = resolve; });
    questions = active;
    await page.evaluate(() => { window.loading = mount('s_test'); });
    await feed.waitFor();
    assert.equal(await page.locator('[data-question-call]').count(), 0, 'cache has no live controls');
    await feed.evaluate(el => { el.scrollTop = 180; });
    await settle();
    release();
    await page.evaluate(() => window.loading);
    await settle();
    assert.equal(await feed.evaluate(el => el.scrollTop), 180);
    assert.equal(await jump.isVisible(), true);

    // This time the cache itself says both questions are open. Wait for fresh
    // confirmation before offering controls, without interrupting a new draft.
    await latest.click();
    await page.evaluate(() => mount('s_other'));
    hold = new Promise(resolve => { release = resolve; });
    await page.evaluate(() => { window.loading = mount('s_test'); });
    await feed.waitFor();
    assert.equal(await feed.locator('[data-story-key^="ask|current|"]').count(), 2);
    assert.equal(await page.locator('[data-question-call]').count(), 0);
    assert.equal(await jump.isVisible(), false);
    await draft.fill('A follow-up I have not sent');
    release();
    await page.evaluate(() => window.loading);
    await settle();
    assert.equal(await latest.isVisible(), false, 'typing during initial load keeps Latest');
    assert.equal(await jump.innerText(), 'Review answers');
    assert.ok(await draft.evaluate(el => document.activeElement === el));

    // Another device answered the group. Old selections must not bring back
    // an actionable question on refresh or on the next visit.
    questions = active.map(q => ({...q, answered:true}));
    await refresh();
    assert.equal(await jump.isVisible(), false);
    await page.evaluate(async () => { await mount('s_other'); await mount('s_test'); });
    assert.equal(await page.locator('[data-question-call]').count(), 0);
    assert.equal(await jump.isVisible(), false);
    assert.equal(await draft.inputValue(), 'A follow-up I have not sent');
    assert.deepEqual(writes, []);
    questions = active;
    for (status of ['exited', 'error']) {
      await refresh();
      assert.equal(await page.locator('[data-question-call]').count(), 0);
      assert.equal(await jump.isVisible(), false);
    }
    assert.deepEqual(errors, []);
    console.log(engine.name(), width, 'live-only questions, draft navigation, cache, manual reading and terminal prompts passed');
  } finally { await browser.close(); }
}
