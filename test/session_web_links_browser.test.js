import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { parseSessionLog } from '../src/story.js';
import { messageToEvent } from '../src/story_spine.js';

// Exercise the actual SPA's delegated Story handler and xterm link provider,
// not a second implementation of their click logic. All API data is isolated.
const webRoot = fileURLToPath(new URL('../web/', import.meta.url));
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };
const session = { id: 's_web_links_fixture', tool: 'claude', toolLabel: 'Claude', status: 'waiting',
  title: 'Web links fixture', autonomy: 'full', effort: 'high', model: '', revision: 1,
  project: { name: 'Fixture', path: '/fixture' }, composer_history: [] };
let base, body;
const fileRequests = [], webRequests = [], mutations = [];
const htmlPath = '/Users/example/session-artifacts/s_web_links_fixture/base672/报告 + 100%20/index.html';
const attachment = '/fixture/.aios/attachments/s_web_links_fixture/123-u_abcd-iteration-49-brief.md';
const laterAttachment = '/fixture/.aios/attachments/s_web_links_fixture/456-u_abcd-iteration-49-brief.md';
const spacedAttachment = '/fixture/.aios/attachments/s_web_links_fixture/789-u_abcd-计划 (最终).md';
const manifest = (path, message = 'Read iteration-49-brief.md.') => `${message}\n\nAttached files available locally to this coding CLI:\n1. iteration-49-brief.md (MD, text/markdown): ${path}\n2. 计划 (最终).md (MD, text/markdown): ${spacedAttachment}\n\nOpen these paths directly when you need the uploaded content.`;
const zip = Buffer.from('UEsDBBQAAAgAAAAAIQBDv6ajAgAAAAIAAAAVAAAA5Y2V6aKY5aSN5rWLLzxiPi5qc29ue31QSwECFAMUAAAIAAAAACEAQ7+mowIAAAACAAAAFQAAAAAAAAAAAAAAgAEAAAAA5Y2V6aKY5aSN5rWLLzxiPi5qc29uUEsFBgAAAAABAAEAQwAAADUAAAAAAA==', 'base64');
const note = { kind: 'note', ts: 1700000001000,
  body: '[查看](sandbox:/tmp/单题复测.html) · [下载请求](sandbox:/tmp/qwen.json) · [下载复测包](sandbox:/tmp/单题复测.zip) · [再看](/tmp/单题复测.html)' };
const uploadEvents = [
  ...parseSessionLog(JSON.stringify({ type: 'user', timestamp: '2023-11-14T22:14:00Z', message: { content: manifest(attachment) } })),
  messageToEvent({ ts: 1700000100000, direction: 'in', source: 'text+attachments', text: manifest(laterAttachment) }),
];
const json = (res, value) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1'), path = url.pathname;
  if (req.method !== 'GET') mutations.push({ method: req.method, path });
  if (path === '/aios/api/session/s_web_links_fixture') return json(res, session);
  if (path === '/aios/api/session/s_web_links_fixture/story') return json(res,
    { ok: true, sessionId: session.id, events: [{ kind: 'report', ts: 1700000000000, body }, note, ...uploadEvents], status: 'waiting', meta: {} });
  if (path === '/aios/api/session/s_web_links_fixture/file') {
    const file = url.searchParams.get('path');
    if (url.searchParams.get('download') === '1' && url.searchParams.get('raw') === '1') {
      const data = file.endsWith('.zip') ? zip : Buffer.from(file);
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': data.length,
        'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.split('/').at(-1)) });
      return res.end(data);
    }
    fileRequests.push(file);
    if (file === htmlPath) return json(res, { name: 'index.html', path: file, contentKind: 'text',
      renderInline: true, renderUrl: '/aios/render-fixture/index.html', viewUrl: '/aios/fixture-source.txt' });
    if (file.endsWith('.zip')) return json(res, { path: file, contentKind: 'binary', binary: true,
      bytes: zip.length, downloadUrl: req.url + '&raw=1&download=1', viewUrl: req.url + '&raw=1' });
    return json(res, { path: 'report.md', contentKind: 'text', viewUrl: '/aios/fixture-source.txt', downloadUrl: '/aios/fixture-source.txt' });
  }
  if (path === '/aios/render-fixture/index.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<h1>Rendered report</h1>'); }
  if (path === '/aios/fixture-source.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('Local preview still works.'); }
  if (path === '/aios/api/phone/home') return json(res, { sessions: [], counts: {} });
  if (path === '/aios/api/launch-options') return json(res, { projects: [], tools: [] });
  if (path === '/aios/api/version') return json(res, { version: 'test', channel: 'every' });
  if (path.startsWith('/aios/api/')) return json(res, {});
  if (!path.startsWith('/aios')) {
    webRequests.push(req.url);
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end('<!doctype html><h1>Hosted report opened</h1>');
  }
  let name = path.replace(/^\/aios\/?/, '') || 'app.html';
  if (!extname(name)) name = 'app.html';
  const file = normalize(join(webRoot, name));
  if (!file.startsWith(webRoot)) { res.writeHead(403); return res.end(); }
  try { res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream' }); res.end(readFileSync(file)); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
base = `http://127.0.0.1:${server.address().port}`;
const report = base + '/morph-data/it41/report.html';
const fileLink = base + '/aios/api/session/' + session.id + '/file?path=' + encodeURIComponent(htmlPath);
body = `## Update

Bare: ${report}

[Markdown report](${report}?view=1#summary)

| Result | Link |
|---|---|
| Hosted | [Table report](${report}) |

> [Quoted report](${report})

- [List report](${base}/other-project/report.html)

[Reference report][report]

[report]: ${report}

<${base}/docs/plan.md>

[Local file](/tmp/report.md)

[Local file HTML](${fileLink}&raw=1) · [Local file copy](${fileLink}&open=1) · [Local file save](${fileLink}&raw=1&download=1)
`;
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 820, 390]) for (const tool of ['claude', 'codex']) {
    session.tool = tool; session.toolLabel = tool === 'claude' ? 'Claude' : 'Codex';
    fileRequests.length = 0; webRequests.length = 0; mutations.length = 0;
    // Playwright's serviceWorkers: 'block' injects navigator.serviceWorker
    // access into every frame, which throws in the opaque report sandbox.
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 1000,
      isMobile: width < 600 });
    await page.route('**/sw.js', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.route('https://fonts.**/*', route => route.abort());
    await page.addInitScript(() => {
      window.EventSource = class { addEventListener() {} close() {} };
      window.__nativeMouseUps = 0;
      document.addEventListener('mouseup', () => window.__nativeMouseUps++);
    });
    await page.goto(base + '/aios/session?id=s_web_links_fixture&debugTerminal&noTerminalHistory&noresize&desktop=1');
    await page.locator('.story-body a').first().waitFor();
    const links = page.locator('[data-kind="report"] .story-body a').filter({ hasNotText: 'Local file' });
    assert.equal(await links.count(), 7, 'all Markdown structures expose a hosted link');
    for (let n = 0; n < await links.count(); n++) {
      const link = links.nth(n), expected = await link.getAttribute('href');
      const popupPromise = page.waitForEvent('popup');
      if (width < 1000) await link.tap(); else await link.click();
      const popup = await popupPromise;
      await popup.locator('h1').waitFor();
      assert.equal(popup.url(), expected, 'preserve the hosted URL, including its query/fragment');
      assert.equal(await popup.locator('h1').textContent(), 'Hosted report opened');
      assert.equal(await popup.evaluate(() => window.opener), null, 'new tab has no opener');
      await popup.close();
    }
    assert.deepEqual(fileRequests, [], 'hosted links must never request a disk preview');
    await page.getByRole('link', { name: 'Local file', exact: true }).click();
    await page.locator('[data-file-body]').filter({ hasText: 'Local preview still works.' }).waitFor();
    assert.deepEqual(fileRequests, ['/tmp/report.md'], 'legacy local file preview is unchanged');
    if (width < 1000) await page.locator('.preview-reveal').tap();
    else await page.locator('.preview-content').hover();
    await page.locator('.asset-detail-close').click();

    const uploads = page.locator('[data-kind="you"] a').filter({ hasText: 'iteration-49-brief.md' });
    assert.equal(await uploads.count(), 2, 'one link per turn, without duplicate file chips');
    for (const [n, expected] of [attachment, laterAttachment].entries()) {
      const link = uploads.nth(n);
      const destination = new URL(await link.getAttribute('href'), base + '/aios/');
      assert.equal(destination.pathname, '/aios/api/session/s_web_links_fixture/file');
      assert.equal(destination.searchParams.get('path'), expected, 'same name retains each turn’s own upload');
      assert.equal(destination.searchParams.get('open'), '1', 'copy/open-in-new-tab has a real endpoint');
      if (width < 1000) await link.tap(); else await link.click();
      await page.locator('[data-file-body]').filter({ hasText: 'Local preview still works.' }).waitFor();
      assert.equal(fileRequests.at(-1), expected, 'in-app preview receives the stored upload path');
      if (width < 1000) await page.locator('.preview-reveal').tap();
      else await page.locator('.preview-content').hover();
      await page.locator('.asset-detail-close').click();
    }
    const spaced = page.getByRole('link', { name: '计划 (最终).md', exact: true }).first();
    await spaced.click();
    await page.locator('[data-file-body]').filter({ hasText: 'Local preview still works.' }).waitFor();
    assert.equal(fileRequests.at(-1), spacedAttachment, 'unmentioned attachment is accessible with Unicode/spaces');
    if (width < 1000) await page.locator('.preview-reveal').tap();
    else await page.locator('.preview-content').hover();
    await page.locator('.asset-detail-close').click();

    const cards = page.locator('[data-kind=note] .story-file');
    assert.deepEqual(await cards.locator('strong').allTextContents(), ['单题复测.html', 'qwen.json', '单题复测.zip']);
    assert.deepEqual(await page.locator('[data-kind=report] .story-file strong').allTextContents(),
      ['report.md', 'index.html'], 'exclude hosted links and deduplicate file URLs');
    assert.equal(await page.locator('[data-kind=note] .story-body a').count(), 4);
    assert.equal(await page.locator('[data-kind=note] .story-body a[download]').count(), 2);
    assert.ok(await cards.evaluateAll(els => els.every(el => el.getBoundingClientRect().right <= innerWidth)));
    const activate = link => width < 1000 ? link.tap() : link.click();
    const htmlCard = page.locator('[data-kind=report] .story-file').last();
    const htmlLink = page.getByRole('link', { name: 'Local file HTML', exact: true });
    for (const link of [htmlLink, htmlCard.locator('.story-file-view')]) {
      assert.equal(await link.evaluate(a => a.href), fileLink + '&open=1');
      if (tool === 'codex') {
        await activate(link);
        await page.frameLocator('.file-render-frame').getByRole('heading', { name: 'Rendered report' }).waitFor();
        assert.equal(fileRequests.pop(), htmlPath, 'one decode, one in-app preview');
        await page.keyboard.press('Escape');
      }
    }
    for (const link of [page.getByRole('link', { name: 'Local file save' }), htmlCard.locator('.story-file-save')]) {
      assert.equal(await link.evaluate(a => a.hasAttribute('download') && a.href), fileLink + '&raw=1&download=1');
    }
    await activate(cards.last().locator('.story-file-view'));
    await page.locator('[data-file-body] pre').filter({ hasText: '单题复测/<b>.json' }).waitFor();
    assert.equal(await page.locator('[data-file-body] b').count(), 0, 'archive names stay inert');
    assert.equal(fileRequests.at(-1), '/tmp/单题复测.zip');
    await page.keyboard.press('Escape');
    for (const link of [cards.nth(1).locator('a[download]'), page.locator('[data-kind=note] .story-body a[download]').first()]) {
      const [download] = await Promise.all([page.waitForEvent('download'), activate(link)]);
      assert.equal(download.suggestedFilename(), 'qwen.json');
      assert.equal(readFileSync(await download.path(), 'utf8'), '/tmp/qwen.json');
      await download.delete();
      assert.equal(await page.locator('dialog[open]').count(), 0, 'save bypasses preview');
    }

    await page.locator('.workspace-tabs [data-mode="terminal"]').click();
    await page.locator('#term .xterm-screen').waitFor({ state: 'visible' });
    await page.waitForFunction(() => window.__aiosTerminalTestWrite);
    await page.evaluate(url => {
      __aiosTerminalTestWrite('\x1b[2J\x1b[HReport: ' + url + '\r\n');
    }, report);
    await page.waitForFunction(url => document.querySelector('#term .xterm-rows')?.textContent.includes(url), report);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const point = await page.evaluate(() => {
      const rect = document.querySelector('#term .xterm-screen').getBoundingClientRect();
      const { cols, rows } = __aiosTerminalMetrics();
      return { x: rect.left + 12.5 * rect.width / cols, y: rect.top + .5 * rect.height / rows };
    });
    await page.mouse.move(point.x, point.y);
    const mouseUpsBefore = await page.evaluate(() => __nativeMouseUps);
    const reportRequestsBefore = webRequests.filter(path => path === '/morph-data/it41/report.html').length;
    const terminalPopup = page.context().waitForEvent('page', { timeout: 10000 });
    if (width < 1000) await page.touchscreen.tap(point.x, point.y);
    else {
      await page.mouse.down();
      // Deliberately invalidate the native hover-link identity mid-click. A
      // freshly rendered link is not the object cached by xterm on mouse-down.
      await page.evaluate(url => __aiosTerminalTestWrite('\x1b[HReport: ' + url), report);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.mouse.up();
    }
    const popup = await terminalPopup.catch(async error => {
      console.log(JSON.stringify({ terminalPoint: point, metrics: await page.evaluate(() => __aiosTerminalMetrics()),
        hit: await page.evaluate(p => document.elementFromPoint(p.x, p.y)?.outerHTML.slice(0,500), point),
        fileRequests, webRequests, errors }));
      throw error;
    });
    await popup.locator('h1').waitFor();
    assert.equal(popup.url(), report, 'terminal provider opens the whole hosted URL');
    await popup.close();
    assert.equal(webRequests.filter(path => path === '/morph-data/it41/report.html').length,
      reportRequestsBefore + 1, 'fallback plus native provider still opens exactly one tab');
    if (width >= 1000) assert.equal(await page.evaluate(() => __nativeMouseUps), mouseUpsBefore + 1,
      'native mouseup still reaches document-level selection cleanup');
    assert.deepEqual(fileRequests, ['/tmp/report.md', attachment, laterAttachment, spacedAttachment, '/tmp/单题复测.zip'], 'terminal web links do not open the file viewer');
    assert.deepEqual(mutations, [], 'link navigation sends no input or session mutation');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ width, tool, hostedStoryLinks: 7, hostedTerminalLink: true, fileRequests, webRequests: webRequests.length }));
    await page.close();
  }
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
console.log('session_web_links_browser: real Story/terminal click handlers, touch, web routes and local previews passed');
