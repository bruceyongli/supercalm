import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { parseSessionLog } from '../src/story.js';
import { questionAnswers, asyncAnswerText } from '../src/codex_question.js';

const root = new URL('../', import.meta.url);
const assets = new Map(['story-view.js', 'story-request.js', 'common.js', 'session-indicator.js', 'provider-issue.js', 'markdown-inline.js', 'file-reference.js', 'tts-player.js', 'styles.css', 'story-reading.css']
  .map(name => ['/' + name, readFileSync(new URL('web/' + name, root))]));
let multi = false, fail = false, mixed = false, delivered = null, revision = null;
const received = [];
const nativeEvents = () => {
  const questions = [{ title: 'Which runtime?', options: ['Node', 'Bun'] },
    { title: 'Which checks?', options: ['Focused', 'Full'], multiSelect: multi }];
  if (mixed) questions[1] = { title: 'Which device?' };
  const row = payload => JSON.stringify({ type: 'response_item', timestamp: '2026-10-03T16:30:49.160Z', payload });
  return parseSessionLog([row({ type: 'function_call', name: 'request_user_input_async', call_id: 'call_async_browser', arguments: JSON.stringify({ questions }) }),
    row({ type: 'function_call_output', call_id: 'call_async_browser', output: '{"accepted":true}' }),
    ...[delivered, revision].filter(Boolean).map(text => row({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }))].join('\n'));
};
const fixture = `<!doctype html><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="story-reading.css">
<style>#story {height: 90vh}</style><div id="story" class="story-panel"></div><textarea id="reply">Existing draft</textarea>
<script type="module">window.story=await import('/story-view.js');await story.initStoryView({sessionId:'s_async_browser',panel:document.querySelector('#story')});window.ready=true;</script>`;
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  if (assets.has(path)) { res.writeHead(200, { 'content-type': path.endsWith('.css') ? 'text/css' : 'text/javascript' }); return res.end(assets.get(path)); }
  if (path.endsWith('/story')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, sessionId: 's_async_browser', events: nativeEvents(), status: 'working', meta: { source: 'transcript', file: 'private-native.jsonl' } }));
  }
  if (req.method === 'POST') {
    let raw = ''; for await (const chunk of req) raw += chunk;
    received.push({ path, body: JSON.parse(raw) });
    res.writeHead(fail ? 409 : 200, { 'content-type': 'application/json' });
    if (path.endsWith('/input')) {
      return res.end(JSON.stringify(fail ? { error: 'Try again.' } : { ok: true, message: { ts: Date.parse('2026-10-03T16:30:49.160Z') } }));
    }
    const questions = nativeEvents().filter(e => e.kind === 'ask').map(e => ({ ...e, id: e.questionId, question: e.body }));
    const text = asyncAnswerText({ id: 'call_async_browser', questions }, received.at(-1).body.answers);
    const replyAnswers = questionAnswers(questions, text);
    return res.end(JSON.stringify(fail ? { error: 'The agent is busy; nothing was delivered.' }
      : { ok: true, text, replyAnswers, clientMessageId: 'question-call_async_browser', message: { ts: Date.parse('2026-10-03T16:30:49.160Z') } }));
  }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(fixture);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [1440, 820, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    multi = false; fail = false;
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => window.ready);
    assert.equal(await page.locator('[data-kind="ask"]').count(), 2, 'both title-based questions render despite immediate ack');
    const baseline = received.length;
    await page.locator('[data-story-async-opt]').filter({ hasText: 'Node' }).click();
    assert.equal(received.length, baseline, 'the first choice does not prematurely send a multi-question prompt');
    await page.evaluate(() => window.story.refreshStory({ quiet: false }));
    assert.equal(await page.locator('[data-story-async-opt][aria-pressed="true"]').count(), 1, 'live refresh preserves the selection');
    await page.locator('[data-story-async-opt]').filter({ hasText: 'Full' }).click();
    assert.equal(received.length, baseline, 'both answers remain editable until submission');
    await page.locator('[data-story-async-send]').click();
    await page.waitForFunction(() => document.querySelectorAll('.story-reply-line').length === 2);
    assert.equal(received.length, baseline + 1);
    assert.equal(received.at(-1).path, '/api/session/s_async_browser/answers');
    assert.deepEqual(received.at(-1).body.answers.map(a => a.values[0].label), ['Node', 'Full']);
    assert.deepEqual(await page.locator('.story-reply-question').allTextContents(), ['Which runtime?', 'Which checks?']);
    assert.equal(await page.locator('[data-kind=ask]').count(), 0, 'no repeated card during immediate receipt');
    assert.equal(received.at(-1).body.answers[0].ask_id, 'call_async_browser');
    await page.evaluate(() => window.story.refreshStory({ quiet: false }));
    assert.equal(await page.locator('[data-story-async-opt]').count(), 0, 'accepted choice does not reappear on a stale native ack');
    await page.close();
    console.log(JSON.stringify({ viewport: width, native: 'request_user_input_async', questions: 2, handler: '/answers', completeSubmissions: 1 }));
  }
  multi = true; fail = true;
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.ready);
  const baseline = received.length;
  await page.locator('[data-story-async-opt]').filter({ hasText: 'Bun' }).click();
  await page.locator('[data-story-async-opt]').filter({ hasText: 'Focused' }).click();
  await page.locator('[data-story-async-opt]').filter({ hasText: 'Full' }).click();
  assert.equal(received.length, baseline, 'multi-select waits for explicit submit');
  await page.locator('[data-story-async-send]').click();
  await page.locator('[role="alert"]').first().waitFor();
  assert.equal(await page.locator('.story-answered').count(), 0, 'failed delivery never dismisses the questions');
  assert.equal(await page.locator('[data-story-async-opt][aria-pressed="true"]').count(), 3, 'failed delivery preserves all choices');
  fail = false;
  await page.locator('[data-story-async-send]').click();
  await page.waitForFunction(() => document.querySelectorAll('.story-reply-line').length === 2);
  assert.deepEqual(received.at(-1).body.answers[1].values.map(v => v.label), ['Focused', 'Full']);
  await page.close();
  mixed = true;
  const mobile = await browser.newPage({ viewport: { width: 390, height: 850 } });
  await mobile.goto(`http://127.0.0.1:${server.address().port}/`);
  const count = received.length;
  const submit = mobile.locator('[data-story-async-send]');
  await mobile.getByRole('button', { name: 'Node', exact: true }).click();
  assert.ok(await submit.isDisabled());
  const field = mobile.getByLabel('Answer question 2');
  await field.fill('macbook air m4');
  await mobile.reload();
  await mobile.waitForFunction(() => window.ready);
  assert.equal(await field.inputValue(), 'macbook air m4');
  assert.equal(await mobile.locator('[aria-pressed=true]').count(), 1);
  assert.equal(received.length, count);
  await submit.click();
  await mobile.locator('.story-reply-line').last().waitFor();
  assert.deepEqual(received.at(-1).body.answers.map(a => [a.question_id, a.text || a.values[0].label]), [['0', 'Node'], ['1', 'macbook air m4']]);
  assert.equal(received.length, count + 1);
  delivered = 'Which runtime?: Node\nWhich device?: macbook air m4';
  await mobile.evaluate(() => window.story.refreshStory({ quiet: false }));
  for (const refresh of [false, true]) {
    if (refresh) { await mobile.reload(); await mobile.waitForFunction(() => window.ready); }
    assert.equal(await mobile.locator('[data-kind=you]').count(), 1);
    assert.equal(await mobile.locator('[data-kind=ask]').count(), 0);
    assert.equal((await mobile.locator('body').innerText()).match(/Which device\?/g)?.length, 1);
    assert.equal((await mobile.locator('body').innerText()).match(/macbook air m4/g)?.length, 1);
    assert.deepEqual(await mobile.locator('.story-reply-line > span:last-child').allTextContents(), ['Node', 'macbook air m4']);
  }
  const bubble = mobile.locator('[data-kind=you] .story-main').first();
  assert.equal(await bubble.locator('[data-story-action=resend]').count(), 0, 'cannot accidentally resend a group');
  const before = await bubble.boundingBox();
  await bubble.hover();
  assert.deepEqual(await bubble.boundingBox(), before);
  await mobile.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: text => { window.copied = text; } } }));
  await bubble.locator('[data-story-action=copy]').click();
  assert.equal(await mobile.evaluate(() => window.copied), '1. Which runtime?\nNode\n2. Which device?\nmacbook air m4');
  assert.ok(await bubble.locator('.story-reply-line').evaluateAll(lines => lines.every(line => {
    const q = line.querySelector('.story-reply-question'), a = line.querySelector('.story-reply-answer');
    return q.getBoundingClientRect().bottom <= a.getBoundingClientRect().top &&
      parseFloat(getComputedStyle(q).fontSize) < parseFloat(getComputedStyle(a).fontSize) &&
      getComputedStyle(q).color !== getComputedStyle(a).color;
  })));
  const revise = mobile.getByLabel('Revised answer');
  await bubble.getByRole('button', { name: 'Change answer 1' }).click();
  assert.equal(await revise.inputValue(), 'Node');
  await revise.fill('Bun');
  await revise.press('Escape');
  assert.equal(await revise.count(), 0);
  await bubble.getByRole('button', { name: 'Change answer 2' }).click();
  assert.equal(await revise.inputValue(), 'macbook air m4');
  assert.equal(await bubble.locator('.story-tools').isVisible(), false);
  const update = mobile.getByRole('button', { name: 'Send update' });
  assert.ok(await update.isDisabled());
  await revise.fill('iPad\nSafari');
  await mobile.evaluate(() => window.story.refreshStory());
  assert.equal(await revise.inputValue(), 'iPad\nSafari');
  assert.equal(received.length, count + 1, 'no update until explicit confirmation');
  fail = true;
  await update.click();
  await mobile.locator('.story-answer-edit [role=alert]').waitFor();
  assert.equal(await revise.inputValue(), 'iPad\nSafari');
  const prior = received.at(-1);
  fail = false;
  await update.click();
  await mobile.locator('[data-kind=you]').nth(1).waitFor();
  assert.equal(received.length, count + 3);
  assert.deepEqual(received.at(-1), prior, 'retry uses one receipt identity');
  assert.equal(prior.path, '/api/session/s_async_browser/input');
  assert.match(prior.body.client_message_id, /^question-update-/);
  assert.equal(prior.body.text, '> **Question 2**\n> Which device?\n\nUpdated answer: iPad\nSafari');
  assert.equal(await mobile.locator('#reply').inputValue(), 'Existing draft');
  revision = prior.body.text;
  await mobile.evaluate(() => window.story.refreshStory());
  await mobile.reload();
  await mobile.waitForFunction(() => window.ready);
  assert.deepEqual(await mobile.locator('.story-reply-answer').allTextContents(), ['Node', 'macbook air m4', 'iPad\nSafari']);
  assert.equal(await mobile.locator('.story-reply-question').last().innerText(), 'Updated Which device?');
  await mobile.locator('[data-kind=you]').last().getByRole('button', { name: 'Change answer 2' }).click();
  assert.equal(await revise.inputValue(), 'iPad\nSafari');
  await mobile.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(received.length, count + 3);
  await mobile.close();
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
console.log('codex_async_question_browser.test ok');
