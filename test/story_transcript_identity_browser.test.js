import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const root = new URL('../', import.meta.url);
const assets = new Map([
  ['/story-view.js', readFileSync(new URL('web/story-view.js', root))],
  ['/story-request.js', readFileSync(new URL('web/story-request.js', root))],
  ['/common.js', readFileSync(new URL('web/common.js', root))],
  ['/session-indicator.js', readFileSync(new URL('web/session-indicator.js', root))],
  ['/provider-issue.js', readFileSync(new URL('web/provider-issue.js', root))],
  ['/markdown-inline.js', readFileSync(new URL('web/markdown-inline.js', root))],
  ['/file-reference.js', readFileSync(new URL('web/file-reference.js', root))],
  ['/tts-player.js', readFileSync(new URL('web/tts-player.js', root))],
]);
let version = 0;
const videoPath = '/Users/example/Downloads/中文目录-1234/math.mp4';
const videoReport = [
  '录屏已放到这台 Mac 的「下载 → 小进-讲题与重做-1219 → 打开看前后对比.html」，目前是候选版。',
  'Episode finished — `out/ep01/final.mp4`.',
  '视频 ' + videoPath + '。',
  '[完整录屏](' + encodeURI(videoPath) + ')',
  '[other](https://elsewhere.test/remote.mp4)',
  '```', '/tmp/ignored.mp4', '```',
].join('\n');
const fixture = `<!doctype html><meta charset="utf-8"><body><div id="story"></div>
<script type="module">
  const story = await import('/story-view.js');
  window.__story = story;
  story.initStoryView({ sessionId: 's_concurrent', panel: document.querySelector('#story') });
  window.__storyReady = true;
</script>`;
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  if (assets.has(path)) { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(assets.get(path)); return; }
  if (path === '/advance') { version++; res.writeHead(204); res.end(); return; }
  if (path === '/api/session/s_concurrent/story') {
    const body = version
      ? { ok: true, status: version >= 3 ? 'waiting' : 'working', events: [
        { kind: 'you', ts: 2, body: 'FRESH SESSION TASK' },
        ...(version >= 2 ? [{ kind: version === 2 ? 'note' : 'report', ts: 3,
          body: 'A recovered assistant response with the same stable opening text. ' + (version >= 4 ? 'Updated complete report.' : 'Initial response.') }] : []),
      ], meta: { source: 'transcript', file: '/rollouts/fresh.jsonl' } }
      : { ok: true, status: 'working', events: [
        { kind: 'you', ts: 1, body: 'OLDER SIBLING SECRET' },
        { kind: 'report', ts: 1.5, body: videoReport },
      ], meta: { source: 'transcript', file: '/rollouts/older.jsonl' } };
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ...body, sessionId: 's_concurrent' })); return;
  }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(fixture);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.__storyReady && document.body.textContent.includes('OLDER SIBLING SECRET'));
  const link = page.locator('#story a').filter({ hasText: '打开看前后对比.html' });
  assert.equal(await link.count(), 1);
  assert.equal(await link.evaluate(a => new URL(a.href).searchParams.get('path')),
    '~/Downloads/小进-讲题与重做-1219/打开看前后对比.html');
  const video = page.locator('video[data-story-video="out/ep01/final.mp4"]');
  await video.waitFor();
  assert.equal(await video.getAttribute('preload'), 'metadata');
  assert.notEqual(await video.getAttribute('playsinline'), null);
  assert.notEqual(await video.getAttribute('controls'), null);
  const paths = await page.locator('video[data-story-video]').evaluateAll(videos =>
    videos.map(v => new URL(v.src).searchParams.get('path')));
  assert.deepEqual(paths, ['out/ep01/final.mp4', videoPath], 'plain Unicode paths and encoded Markdown links resolve to one full video path');
  assert.equal(await page.locator('button[data-story-file]').last().getAttribute('data-story-file'), videoPath);
  await page.evaluate(async () => {
    await fetch('/advance');
    await window.__story.refreshStory({ quiet: false });
  });
  await page.waitForFunction(() => document.body.textContent.includes('FRESH SESSION TASK'));
  const text = await page.locator('#story').innerText();
  assert.match(text, /FRESH SESSION TASK/);
  assert.doesNotMatch(text, /OLDER SIBLING SECRET/, 'a different transcript file replaces rather than merges the sibling conversation');
  const advance = () => page.evaluate(async () => { await fetch('/advance'); await window.__story.refreshStory({ quiet: false }); });
  await advance();
  assert.equal(await page.locator('[data-kind="note"]').count(), 1, 'an intermediate update appears');
  await advance();
  assert.equal(await page.locator('[data-kind="report"]').count(), 1, 'a completed report replaces its note rather than duplicating it');
  assert.equal(await page.locator('[data-kind="note"]').count(), 0);
  await advance();
  assert.match(await page.locator('[data-kind="report"]').innerText(), /Updated complete report/, 'body changes render even when count, timestamp and prefix stay the same');
  assert.equal(await page.locator('[data-kind="report"]').count(), 1);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

console.log('story_transcript_identity_browser.test ok');
