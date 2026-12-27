import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

// Exercise the default button. Only the ASR transcript, voice service, and
// receipt speech are simulated. Real client routing, playback and DOM.
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(9000);
  await page.route('**/*', route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (!file) return route.fulfill({ contentType:'text/html', body:'<meta charset="utf-8"><link rel="stylesheet" href="styles.css"><button id="run">Voice</button>' });
    if (!/^[\w./-]+\.(?:m?js|css)$/.test(file) || file.includes('..')) return route.abort();
    let body = readFileSync('web/' + file, 'utf8');
    if (file === 'omni-input.js') body = 'export async function listenOmni(opts) { window.mics++; opts.installCommit(()=>{}); return new Promise((resolve,reject)=>{window.busyMic=()=>reject(Object.assign(Error("Voice stream HTTP 429"),{status:429})); window.say=async text=>{await opts.beforeRecognition(); if(window.occupied) throw Error("voice slot is occupied"); opts.onPartial(text); resolve({text})}}) }';
    if (file === 'tts-player.js') body = body.replace('export async function speakSmart(', 'export async function speakSmart(cue) { window.cues.push(cue); } async function unusedSmart(');
    return route.fulfill({ body, contentType:file.endsWith('css') ? 'text/css' : 'text/javascript' });
  });
  await page.goto('https://voice.test/');
  await page.evaluate(async () => {
    window.mics = 0; window.calls = []; window.cues = [];
    window.fetch = async (path, init) => {
      const data = JSON.parse(init?.body || '{}');
      const method = path.split('/').pop();
      calls.push({ method, ...data });
      const threads = ['first', 'second', 'third'].map(id => ({ id, project:'Example', title:id }));
      if (method === 'threads') return Response.json({ threads, agenda:threads.map(t => ({ sessionId:t.id })) });
      if (method === 'start') return Response.json({ voiceId:data.focusSessionId, current:{ reportId:45 }, confirmationRequired:true, streamInput:true });
      if (method === 'discard-draft') return Response.json({actionKey:'renewed-' + data.voiceId});
      if (method === 'action') return Response.json({ status:data.action === 'send' ? 'queued' : 'dismissed' });
      if (method === 'cancel') {
        await new Promise(resolve => setTimeout(resolve, 500));
        window.occupied = false;
        return Response.json({});
      }
      if (method !== 'converse') return Response.json({});
      const text = data.draft ? (data.edit ? 'Test continuity and memory.' : 'Test continuity.') : 'Documentation is ready for review.';
      const packet = { index:0, streaming:'ming-pcm16', engine:'ming', backend:'gb10-cuda', precision:'BF16',
        sample_rate:44100, model:'inclusionAI/Ming-3.0-tts-0.5B', voice:'灵小柔', audio:btoa('\0'.repeat(44100)) };
      const frames = [['context',{ artifacts:data.opening ? [{kind:'document',path:'findings.md'}] : [] }], ['text',{delta:text}], ['audio',packet]];
      if (data.opening && data.voiceId === 'first') {
        for (let index = 1; index < 8; index++) frames.push(['audio',{ ...packet, index }]);
      }
      if (window.hold) {
        window.occupied = true;
        window.hold = false;
        return new Response(new ReadableStream({ start(controller) {
          const events = frames.map(([evt, body]) => 'event: '+evt+'\ndata: '+JSON.stringify(body)+'\n\n').join('');
          controller.enqueue(new TextEncoder().encode(events));
          init.signal.addEventListener('abort', () => controller.close());
        }}), { headers:{'content-type':'text/event-stream'} });
      }
      frames.push(['done',{ text, actionKey:'key-' + data.voiceId }]);
      return new Response(frames.map(([evt, body],i) => 'id: '+(i+1)+'\nevent: '+evt+'\ndata: '+JSON.stringify(body)+'\n\n').join(''),
        { headers:{'content-type':'text/event-stream'} });
    };
    const { startVoiceMode } = await import('./voicemode.js');
    document.querySelector('#run').onclick = () => startVoiceMode();
  });
  await page.click('#run');
  const topic = page.locator('#va-thread'), editor = page.locator('.va-decide textarea');
  const listening = () => page.waitForSelector('.va[data-phase=listening]');
  const say = async text => {
    const count = await page.evaluate(async text => { const n = mics; await say(text); return n; }, text);
    await page.waitForFunction(n => mics > n, count);
    await listening();
  };
  const actions = () => page.evaluate(() => calls.filter(c => c.method === 'action'));
  await page.waitForFunction(() => window.mics === 1 && document.querySelector('.va[data-phase=speaking]'));
  assert.equal(await page.locator('.va-files a span').count(), 1);
  assert.equal(await page.locator('.va-files').innerText(), 'findings.md');
  assert.equal(await page.locator('[data-now]').isVisible(), false, 'narration cannot be submitted');
  await page.evaluate(() => say('Documentation is ready for review.'));
  await page.waitForFunction(() => mics === 2);
  assert.equal(await page.locator('.va').getAttribute('data-phase'), 'speaking', 'echo ignored');
  await say('Can you write a prompt and send it to this session?');
  assert.equal(await page.locator('article small').first().innerText(), 'Interrupted');
  assert.equal(await editor.inputValue(), 'Test continuity.');
  const turns = () => page.evaluate(() => calls.filter(c => c.method === 'converse').length);
  const before = await turns();
  await say("Don't discard it.");
  assert.equal(await editor.inputValue(), 'Test continuity.');
  await say('Actually discard.');
  assert.equal(await editor.isVisible(), false);
  assert.match(await page.locator('.va-feed').innerText(), /Draft discarded\. Nothing was sent/);
  assert.equal(await page.evaluate(() => calls.filter(c => c.method === 'discard-draft').length), 1);
  await say('Send it.');
  await say("Nothing needed, so we'll dismiss this one.");
  assert.equal(await page.locator('[data-confirm]').innerText(), 'Confirm dismiss');
  assert.equal(await editor.isVisible(), false);
  const shot = async name => {
    if (process.env.AIOS_VOICE_VISUAL_DIR) await page.locator('dialog.va').screenshot({ path: process.env.AIOS_VOICE_VISUAL_DIR + '/' + name + '.png' });
  };
  await shot('va-review');
  await say('Actually discard.');
  assert.equal(await page.locator('.va-decide').isVisible(), false);
  assert.match(await page.locator('.va-feed').innerText(), /Dismissal cancelled/);
  const cues = await page.evaluate(() => window.cues.length);
  await say('小进，那我们');
  assert.equal(await page.evaluate(() => window.cues.length), cues);
  assert.doesNotMatch(await page.locator('.va-feed').innerText(), /小进|Test continuity/);
  assert.equal(await turns(), before, 'review commands and fragments bypass reasoning and retrieval');
  assert.deepEqual(await actions(), []);
  await shot('va-cancelled');
  await say('Please test continuity.');
  await say('Dismiss this report.');
  assert.equal(await page.locator('[data-confirm]').innerText(), 'Confirm dismiss');
  assert.equal(await editor.inputValue(), '');
  await say('取消');
  await say('Please test continuity.');
  await say('Why?');
  assert.equal(await editor.inputValue(), 'Test continuity.');
  await say('Also include memory usage.');
  assert.equal(await page.evaluate(() => calls.filter(c => c.method === 'converse').at(-1).edit), 'Test continuity.');
  assert.equal(await editor.inputValue(), 'Test continuity and memory.');
  const atDraft = await turns();
  await say('好，不管这个了，下一个。');
  assert.equal(await turns(), atDraft + 1, 'only the new briefing should call Omni');
  assert.equal(await page.evaluate(() => calls.filter(c => c.method === 'converse').at(-1).opening), true);
  assert.equal(await topic.inputValue(), 'second');
  assert.equal(await editor.isVisible(), false);
  assert.equal(await page.locator('[data-position]').innerText(), '2 / 3');
  await shot('va-next-cn');
  await say('上一项');
  assert.equal(await topic.inputValue(), 'first');
  assert.equal(await editor.inputValue(), 'Test continuity and memory.');
  assert.deepEqual(await actions(), []);
  await say('这个 OK 了。');
  assert.equal(await topic.inputValue(), 'first');
  assert.equal(await turns(), atDraft + 1);
  await say('这个 OK 了，我想听下一个报告。');
  assert.equal(await topic.inputValue(), 'second');
  await say('上一项');
  await say('Go to the next item.');
  assert.equal(await topic.inputValue(), 'second');
  await say('上一项');
  assert.equal(await editor.inputValue(), 'Test continuity and memory.');
  assert.deepEqual(await actions(), []);
  await say('Send it.');
  await page.waitForFunction(() => document.querySelector('#va-thread').value === 'second');
  await listening();
  const sent = await actions();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].sessionId, 'first');
  assert.equal(sent[0].text, 'Test continuity and memory.');
  assert.equal(await page.locator('[data-position]').innerText(), '2 / 3');
  await say('好的，我自己晚点再验证。');
  assert.equal(await topic.inputValue(), 'third');
  await say('Dismiss this report.');
  assert.equal((await actions()).length, 1);
  await say('Confirm dismiss.');
  const result = await actions();
  assert.equal(result.length, 2);
  assert.equal(result[1].sessionId, 'third');
  assert.equal(result[1].action, 'dismiss');
  await page.click('.va-info summary');
  await page.click('[data-history]');
  assert.match(await page.locator('.va-history').innerText(), /Queued for agent/);
  await page.locator('.va-history button').first().click();
  await page.click('[data-close]');
  await page.evaluate(() => { window.hold = true; });
  await page.click('#run');
  await page.waitForFunction(() => window.occupied && document.querySelector('.va[data-phase=speaking]'));
  await say('Wait, how many documents were translated into English?');
  assert.equal(await page.evaluate(() => calls.filter(c => c.method === 'cancel').length), 1);
  assert.equal((await actions()).length, 2);
  const beforeBusy = await page.evaluate(() => ({ count: mics, questions: calls.filter(c => c.method === 'converse').length }));
  await page.evaluate(() => busyMic());
  await page.getByRole('button', { name: 'Retry mic' }).waitFor();
  assert.equal(await page.locator('.va h2').textContent(), 'Voice input busy');
  assert.doesNotMatch(await page.locator('.va').innerText(), /HTTP 429/);
  assert.equal(await page.evaluate(() => mics), beforeBusy.count, 'busy creation waits for an explicit retry');
  await page.getByRole('button', { name: 'Retry mic' }).click();
  await listening();
  assert.equal(await page.evaluate(() => mics), beforeBusy.count + 1);
  assert.equal(await page.evaluate(() => calls.filter(c => c.method === 'converse').length), beforeBusy.questions);
  await page.click('[data-close]');
  await page.evaluate(() => { window.hold = true; });
  await page.click('#run');
  await page.waitForFunction(() => window.occupied && document.querySelector('.va[data-phase=speaking]'));
  const duringBriefing = await turns();
  await say('下一个，下一个。');
  assert.equal(await topic.inputValue(), 'second');
  assert.equal(await turns(), duringBriefing + 1, 'a repeated command interrupts and advances once');
  assert.equal(await page.evaluate(() => calls.filter(c => c.method === 'cancel').length), 2);
  await say('先别跳到下一个。');
  assert.equal(await topic.inputValue(), 'second');
  await say('这个 OK 了。');
  assert.equal(await topic.inputValue(), 'third');
  assert.equal((await actions()).length, 2);
  assert.deepEqual(errors, []);
  console.log('Default hands-free interruption, revisions, defer, back, send and dismiss passed.');
} finally { await browser.close(); }
