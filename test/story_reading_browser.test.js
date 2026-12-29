import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Everything is served by page.route, including the Story endpoint. No local
// listener, microphone or real session is required to exercise the controls.
const report = [
  '## Reconnect', '', 'The **offline draft** survived.', '', '> Replayed the update.',
  '', '| Step | Time |', '| --- | --- |', '| Open | 2 s |', '| Sync | 10 s |',
  '', '```js', 'const value = "<script>bad()</script>";', '```',
].join('\n');
const events = [
  { kind: 'you', ts: 1, body: 'Preserve drafts.', delivery: 'read' },
  { kind: 'note', ts: 2, body: 'Replaying the reconnect.' },
  { kind: 'check', ts: 3, title: 'Ran the checks', steps: [{ human: 'Run tests', cmd: 'node --test' }] },
  { kind: 'report', ts: 4, body: report, reportKey: 'first' },
  { kind: 'you', ts: 5, body: '> **Agent**\n> The offline draft survived.\n\nHow?', delivery: 'queued' },
];
const payload = { sessionId: 's_reading', events, status: 'working', meta: { source: 'transcript' } };
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 1100 } });
  const errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'POST') {
      writes.push([path,route.request().postDataJSON()]);
      return route.fulfill({json:{ok:true}});
    }
    if (path === '/api/session/s_reading/story') return route.fulfill({ json: payload });
    if (/^\/[\w-]+\.(js|css)$/.test(path)) return route.fulfill({
      body: await readFile(new URL('../web' + path, import.meta.url)),
      contentType: path.endsWith('.js') ? 'text/javascript' : 'text/css',
    });
    if (path !== '/') return route.abort();
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en">
      <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/story-reading.css">
      <style>body{margin:0;display:block}#story-panel{height:95vh;width:100%}</style>
      <button id="story-find">Find</button><section class="story-panel" id="story-panel" data-agent="Codex"></section>
      <script type="module">
        window.story = await import('/story-view.js');
        window.actions = [];
        window.addEventListener('aios:story-action', e => actions.push(e.detail));
        Object.defineProperty(navigator, 'clipboard', {value: {writeText: async text => window.copied = text}});
        const sessionId = 's_reading';
        document.querySelector('#story-find').onclick = () => dispatchEvent(new CustomEvent('aios:story-find', {detail:{sessionId}}));
        await story.initStoryView({sessionId,panel: document.querySelector('#story-panel')});
      </script></html>` });
  });
  await page.goto('https://workspace.test/');
  const user = page.locator('[data-kind=you]').first();
  const answer = page.locator('[data-kind=report]');
  await answer.waitFor();
  assert.equal(await page.locator('.story-feed > [data-story-status-slot]:last-child [data-story-working]').count(), 1);
  await page.locator('[data-interrupt]').click();
  await page.waitForFunction(() => document.querySelector('[data-interrupt]:enabled'));
  assert.deepEqual(writes, [['/api/session/s_reading/key',{key:'esc'}]]);
  assert.equal(await page.locator('[data-story-sendstate=read] svg').count(), 1);
  assert.equal(await page.locator('[data-story-action=resend]').count(), 1);
  assert.equal(await page.locator('.story-quoted').count(), 1);
  assert.equal(await user.locator('time').isVisible(), false);
  const measure = row => row.evaluate(el => {
    const rect = selector => el.querySelector(selector).getBoundingClientRect();
    const main = rect('.story-main'), tools = rect('.story-tools');
    return { top: main.top, left: main.left, width: main.width, height: main.height,
      below: tools.top >= main.bottom && tools.bottom <= el.getBoundingClientRect().bottom,
      aligned: el.dataset.kind === 'you' ? Math.abs(tools.right - main.right) <= 1 : Math.abs(tools.left - main.left) <= 1,
      shadow: getComputedStyle(el.querySelector('.story-tools')).boxShadow };
  });
  for (const row of [user, page.locator('[data-kind=note]'), answer]) {
    await row.scrollIntoViewIfNeeded();
    const before = await measure(row);
    await row.hover();
    const after = await measure(row);
    assert.deepEqual(after, before, 'hover must not shift any content');
    assert.ok(after.below && after.aligned && after.shadow === 'none');
    assert.ok(await row.locator('.story-tools').isVisible());
  }
  await user.hover();
  assert.equal(await user.locator('time').isVisible(), true);
  await user.locator('[data-story-action=resend]').click();
  assert.equal(await page.evaluate(() => actions.at(-1).text), 'Preserve drafts.');
  await answer.hover();
  await answer.locator('[data-story-action=copy]').click();
  assert.match(await page.evaluate(() => copied), /The offline draft survived/);
  await answer.locator('[data-story-action=markdown]').click();
  assert.equal(await page.evaluate(() => copied), report);
  await answer.locator('[data-story-action=quote]').click();
  assert.equal(await page.evaluate(() => actions.at(-1).action), 'quote');
  await answer.locator('p strong').evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.locator('.story-selection [data-story-action=fork]').click();
  const fork = await page.evaluate(() => actions.at(-1));
  assert.equal(fork.text, 'offline draft');
  assert.equal(fork.question, 'Preserve drafts.');
  assert.equal(fork.author, 'Codex');
  assert.equal(await page.locator('.codexIcon').count(),1);
  assert.match(await page.locator('.story-activity').innerText(), /1 step completed/);
  await page.locator('.story-activity').click();
  await page.locator('[data-story-steps-toggle]').click();
  assert.match(await page.locator('.story-steps').innerText(),/node --test/);
  await page.locator('.story-activity').click();
  assert.equal(await answer.locator('[data-report-action=checks]').textContent(),'Checks');
  assert.equal(await answer.locator('.story-document').count(), 0);
  assert.equal(await answer.locator('[data-report-document] + .story-export').count(), 1);
  await answer.locator('[data-report-document]').click();
  const codeStyle = el => {
    const style = getComputedStyle(el);
    return [style.backgroundColor, style.paddingLeft, style.borderLeftWidth];
  };
  for (const code of [answer.locator('pre code'),page.locator('dialog pre code')]) {
    assert.deepEqual(await code.evaluate(codeStyle), ['rgba(0, 0, 0, 0)','0px','0px']);
  }
  await page.locator('dialog .story-body').hover();
  await page.locator('dialog [data-source]').click();
  assert.equal(await page.locator('dialog .preview-content > pre').textContent(),report);
  await page.locator('dialog .preview-content > pre').click();
  assert.equal(await page.locator('dialog[open]').count(), 1);
  await page.mouse.click(8, 8);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await answer.locator('[data-expand-chart]').click();
  await page.locator('dialog [data-table-view=table]').click();
  assert(await page.locator('dialog table').isVisible());
  await page.keyboard.press('Escape');
  assert.equal(await answer.locator('.story-chart-line').count(), 2);
  await answer.locator('[data-table-view=table]').click();
  assert.equal(await answer.locator('table').isVisible(), true);
  assert.equal(await answer.locator('script').count(), 0);
  await answer.locator('[data-copy-code]').click();
  assert.equal(await page.evaluate(() => copied), 'const value = "<script>bad()</script>";');
  await answer.locator('[data-report-action=checks]').click();
  assert.match(await answer.locator('.story-report-details').textContent(), /node --test/);
  await answer.locator('[data-report-action=code]').click();
  assert.equal(await answer.locator('.story-report-details code').count(), 1);
  await page.locator('#story-find').click();
  await page.locator('.story-find input').fill('preserve');
  assert.equal(await page.locator('.story-find [role=status]').textContent(), '1/1');
  await page.locator('.story-find input').press('Escape');
  assert.equal(await page.locator('#story-find').getAttribute('aria-expanded'), 'false');
  payload.status = 'waiting';
  await page.evaluate(() => story.refreshStory());
  assert.equal(await page.locator('[data-story-status-slot]').textContent(), '');
  assert.equal(await answer.locator('.story-report-details code').count(), 1, 'status updates preserve opened details');
  for (const width of [760, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    assert.equal(await page.locator('.story-feed').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  }
  const echo = await page.evaluateHandle(() => story.noteComposerSend('Check wrapping on a narrow screen.', {clientMessageId:'stable-input'}));
  const last = page.locator('[data-kind=you]').last();
  const original = await measure(last);
  const element = await last.elementHandle();
  await page.evaluate(e => story.uncertainComposerSend(e), echo);
  assert.deepEqual(await measure(last), original);
  await page.evaluate(e => story.confirmComposerSend(e, {ok:true,queued:true}), echo);
  assert.deepEqual(await measure(last), original);
  const receipt = {kind:'you',ts:Date.now(),body:'Check wrapping on a narrow screen.',clientMessageId:'stable-input',inputMessageId:42};
  for (const delivery of ['sent','read']) {
    payload.events = [...events,{...receipt,delivery}];
    payload.status = 'working';
    await page.evaluate(() => story.refreshStory({priority:true}));
    assert.equal(await last.locator('[data-story-sendstate]').getAttribute('data-story-sendstate'),delivery);
    assert.ok(await element.evaluate(el => el.isConnected), 'delivery changes preserve the original node');
    assert.deepEqual(await measure(last), original);
  }
  payload.status = 'waiting';
  payload.events = events;
  payload.events.push({kind:'fail', ts:6, title:'Build failed',body:'Missing dependency'},
    {kind:'check', ts:7, steps:[{human:'Run tests',output:'8 passed'}]},
    {kind:'report', ts:8, body:'Tests passed. Build still needs attention.'});
  await page.evaluate(() => story.refreshStory({priority:true}));
  assert.ok(await page.locator('[data-kind=fail] [data-story-evidence]').isVisible());
  assert.equal(await page.locator('[data-report-action=checks]').last().textContent(),'Checks');
  payload.events.push({kind:'report', ts:9, body:'[Old](out/old.mp4)'},
    {kind:'report', ts:10, body:'[Current](out/current.mp4)'},
    {kind:'report', ts:11, body:'[Helper](out/helper.mp4)', indent:true});
  await page.evaluate(() => story.refreshStory({priority:true}));
  assert.deepEqual(await page.locator('video[data-story-video]').evaluateAll(v => v.map(el => el.dataset.storyVideo)),
    ['out/current.mp4'], 'only the latest parent report loads video, even with a newer helper result');
  payload.status = 'working';
  payload.liveStatus = {verb:'Background', bg:'2 shells', backgroundOnly:true};
  await page.evaluate(() => {
    document.querySelector('#story-panel').dataset.agent = 'Claude Code';
    window.addEventListener('aios:story-terminal', e => window.openedTerminal = e.detail.sessionId);
    return story.refreshStory({priority:true});
  });
  assert.equal(await page.locator('.story-working-verb').innerText(), 'Background');
  assert.equal(await page.locator('.story-working-bg').innerText(), '2 shells');
  assert.equal(await page.locator('.story-working-dots, [data-interrupt]').count(), 0);
  await page.locator('[data-story-terminal]').click();
  assert.equal(await page.evaluate(() => window.openedTerminal), 's_reading');
  payload.liveStatus = {verb:'Brewing…', bg:'2 shells'};
  await page.evaluate(() => story.refreshStory({priority:true}));
  assert.equal(await page.locator('.story-working-verb').innerText(), 'Brewing…');
  assert.equal(await page.locator('[data-interrupt]').count(), 1);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
console.log('Story reading controls passed');
