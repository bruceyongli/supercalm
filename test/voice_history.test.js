import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHistorySearch, projectLookup } from '../src/voice_history.js';
import { projectConversation } from '../src/voice_gateway_context.js';
import { voiceTerms, voiceTopic, repeatsVoiceAnswer, wantsReplay } from '../src/voice_focus.js';
import { isVoiceInformationQuestion } from '../web/voice-turn.js';
import { briefingArtifacts, spokenReport } from '../src/voice_artifacts.js';

const report = 'Ready. ![Chart](方案%20A.svg) [same](./方案%20A.svg) [listen](samples/take.wav) ' +
  '[video](sandbox:/mnt/data/test.mp4) [doc](report.html) [outside](https://example.org/ignore.jpg) ' +
  '[other](/Users/bb1/aios/data/local-continuations/s_other/artifacts/old.pdf) [blocked](../secret.png) ' +
  '[api](/aios/api/session/file.png) [bad](file%00name.png) example.jpg\n\n```\n[snippet](example.mp3)\n```';
const artifacts = briefingArtifacts(report, 's_test');
assert.deepEqual(artifacts, [
  { kind: 'image', path: '方案 A.svg' }, { kind: 'audio', path: 'samples/take.wav' },
  { kind: 'video', path: '/mnt/data/test.mp4' }, { kind: 'document', path: 'report.html' },
]);
assert.equal(briefingArtifacts(report, null).length, 0);
assert.equal(briefingArtifacts(Array.from({length: 20}, (_, i) => '[file](' + i + '.png)').join(' '), 's_test').length, 8);
assert.equal(spokenReport('Done. [test](<my video (2).mp4>)').trim(), 'Done.');
const opening = projectConversation({ item: { sessionId: 's_test' }, evidence: { reportContext: report },
  question: '', opening: true, history: [], sources: [], artifacts });
assert.match(opening.system, /image, audio, video, document/);
assert.doesNotMatch(opening.history[0].content, /take.wav|test.mp4|方案%20/);

// The opening follows the report, even if the owner wrote in another language.
const update = { item: { sessionId: 's_test' }, history: [], sources: [],
  evidence: { requestContext: 'Ship this release.', reportContext: '中文报告保留用户可见的变化。'.repeat(70) } };
const brief = projectConversation({ ...update, opening: true, question: '' });
assert.match(brief.text, /请用中文/);
assert.match(brief.system, /meaningful measurement/);
assert.doesNotMatch(brief.system, /under 40 words/);
const english = projectConversation({ ...update, opening: true, question: '',
  evidence: { requestContext: '请发布最新功能。', reportContext: 'The export now preserves the original dates.' } });
assert.match(english.text, /language of the selected report/);
for (const question of ['你给我说一个长一点的报告呢', 'Walk me through the full report.']) {
  const expanded = projectConversation({ ...update, opening: false, question,
    sources: [{ ts: 0, title: 'Other project history', excerpt: 'unrelated'.repeat(100) }] });
  assert.match(expanded.system, /5–7 sentences/);
  assert.ok(expanded.history[0].content.indexOf('Selected report:') < expanded.history[0].content.indexOf('Related project history'));
  assert.ok(Buffer.byteLength(expanded.text + expanded.system + expanded.history[0].content) <= 5550);
}
assert.doesNotMatch(projectConversation({ ...update, question: 'How fast?', opening: false }).system, /5–7/);

const openingText = '摄像头可以接入，当前推荐智能截帧，单张图片首字耗时0.77秒。';
const thread = [{ role: 'assistant', content: openingText, partial: true }];
const camera = { ...update, history: thread, item: { sessionId: 'a', reportTs: 60 }, evidence: {
  reportContext: '# 开场\n' + openingText.repeat(105) + '\n## 智能截帧方案\n只取清晰画面，预览保留在本机。\n## 缓存\n锁定同一张图片，六次续问命中896个缓存Token，首字快了84%。',
  taskContext: 'future status', projectContext: 'future overview',
} };
assert.equal(voiceTopic(thread), openingText);
for (const q of ['你跟我说一下，就是这个具体。', '你帮我说一下这个具体细节是什么样的？', 'Tell me more about this.', 'Could you elaborate?']) {
  assert.equal(isVoiceInformationQuestion(q), true, q);
  assert.deepEqual(voiceTerms(q), []);
  const more = projectConversation({ ...camera, question: q, canPropose: true });
  assert.match(more.history[0].content, /只取清晰画面/);
  assert.match(more.history[0].content, /Interrupted: 摄像头/);
  assert.doesNotMatch(more.system, /Draft for review/);
  assert.equal(more.text, q);
}
const precise = projectConversation({ ...camera, question: '之前这个项目的缓存实测结果具体是多少？' });
assert.match(precise.history[0].content, /896个缓存Token/);
assert.doesNotMatch(precise.history[0].content, /future/);
assert.equal(wantsReplay('请再讲一遍。'), true);
assert.ok(repeatsVoiceAnswer('摄像头可以接入。当前推荐智能截帧。', openingText));
assert.ok(!repeatsVoiceAnswer('这是一个不同的答案，预览在本地完成。', openingText));
assert.equal(voiceTopic([...thread, { role: 'assistant', content: 'Unsent draft', draft: true }]), openingText);

// Both the opening and follow-ups must keep neighbouring benchmark rows
// distinct, including when the table header falls in a previous chunk.
const benchmark = [
  '## 性能实测', '360p 和 540p 的合成画面，仅测模型。', '',
  '| 图片分辨率 | 首字耗时 | 完整短回答 | 比纯文字增加 |', '|---|---:|---:|---:|',
  '| **640×360** | **0.51s** | 0.70s | +0.33s |', '| **960×540** | **0.77s** | 0.98s | +0.59s |',
  '', '## 预计端到端', '| 场景 | 听到回答 |', '|---|---|', '| 540p | 2.5–4 秒 |',
].join('\n');
for (const question of ['', '540p 首字耗时和端到端分别是多少？']) {
  const p = projectConversation({ item: camera.item, evidence: { reportContext: benchmark }, question, opening: !question });
  const context = p.history[0].content;
  assert.match(context, /640×360 \(360p\) — 首字耗时=0\.51s, 完整短回答=0\.70s, 比纯文字增加=\+0\.33s/);
  assert.match(context, /960×540 \(540p\) — 首字耗时=0\.77s, 完整短回答=0\.98s, 比纯文字增加=\+0\.59s/);
  assert.match(context, /预计端到端[^]*540p — 听到回答=2\.5–4 秒/);
  assert.ok(Buffer.byteLength(p.text + p.system + context) <= 5550);
}
const longTable = '| Run | Median | Peak |\n|---|---:|---:|\n' +
  Array.from({ length: 120 }, (_, i) => '| sample' + i + ' | ' + i + ' ms | ' + (i + 8) + ' ms |').join('\n');
const lateRow = projectConversation({ item: camera.item, evidence: { reportContext: longTable },
  question: 'What was the peak for sample118?' });
assert.match(lateRow.history[0].content, /sample118 — Median=118 ms, Peak=126 ms/);

const folder = mkdtempSync(join(tmpdir(), 'voice-history-'));
const path = join(folder, 'history.db');
const db = new DatabaseSync(path);
const search = createHistorySearch(path);
try {
  db.exec("CREATE TABLE sessions(id TEXT, title TEXT, project_id TEXT, last_activity INTEGER, execution_dormant INTEGER);"+
    "CREATE TABLE messages(session_id TEXT, ts INTEGER, direction TEXT, source TEXT, text TEXT, delivery_state TEXT);"+
    "CREATE TABLE session_story_reports(session_id TEXT, ts INTEGER, body TEXT);"+
    "INSERT INTO sessions VALUES ('a','current','p',100,0),('b','choice','p',50,0),('c','elsewhere','q',110,0),('x','old','p',99,1);"+
    "INSERT INTO messages VALUES ('b',50,'out','agent','Mint was chosen for the Juniper panel.',null),"+
    "('b',80,'out','agent','Juniper now uses graphite.',null),('b',17,'in','text','Juniper password=secret-value',null),"+
    "('c',15,'out','agent','Juniper outside',null),('x',19,'out','agent','Juniper dormant',null),"+
    "('a',14,'out','tool','Juniper tool',null),('a',21,'in','text','Juniper unsent','queued');"+
    "INSERT INTO messages VALUES ('a',18,'out','agent','We are ready to implement the mobile workspace.',null),"+
    "('b',54,'out','agent','Final decision for the dashboard color is dark teal.',null);"+
    "INSERT INTO session_story_reports VALUES ('b',42,'报表最终选用深灰青配色。');");
  const scope = { sessionId: 'a', projectId: 'p', before: 60 };
  const calls = [];
  const lookup = projectLookup({ query(...args) { calls.push(args[1]); return search.query(...args); } },
    { ...scope, reportTs: scope.before });
  await lookup.warm();
  lookup.preview('wrong words', '');
  lookup.preview('Juniper', '');
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual(calls, ['', 'Juniper'], 'local lookup starts while ASR is still drafting');
  const result = await lookup.final('Juniper', '');
  assert.equal(calls.length, 2, 'an unchanged final reuses the in-flight lookup');
  assert.equal(result.threads, 2);
  assert.deepEqual(result.sources.map(s => s.excerpt), ['Mint was chosen for the Juniper panel.']);
  lookup.preview('mobile workspace', '');
  await new Promise(resolve => setTimeout(resolve, 150));
  const revised = await lookup.final('What color did we choose for the dashboard?', '');
  assert.deepEqual(revised.sources.map(s => s.ts), [54], 'final replaces an earlier draft and ignores filler words');
  assert.equal((await lookup.final('What did we decide last time?', '')).sources[0].ts, 54);
  assert.deepEqual((await lookup.final('Is the API on?', '')).sources, []);
  const chinese = await lookup.final('报表选了什么颜色？', '');
  assert.match(chinese.sources[0].excerpt, /深灰青/);
  assert.equal((await lookup.final('And why?', 'Juniper')).sources[0].sessionId, 'b');
  assert.equal((await lookup.final('你跟我说一下，就是这个具体。', 'Juniper')).sources[0].sessionId, 'b');
  assert.equal((await search.query({ ...scope, projectId: 'q' }, 'Juniper')), null);
  assert.equal((await search.query({ ...scope, before: null }, 'Juniper')).sources[0].ts, 80);
  const payload = projectConversation({ item: { project: 'Test' }, evidence: { reportContext: '长'.repeat(4500) },
    history: [], question: 'Juniper?', opening: false, sources: result.sources });
  assert.match(payload.history[0].content, /Mint was chosen/);
  assert.equal(payload.llm_route, 'local-only');
  assert.ok(Buffer.byteLength(payload.text + payload.system + payload.history[0].content) < 6000);
  lookup.dispose();
} finally {
  await search.close(); db.close(); rmSync(folder, { recursive: true, force: true });
}

const { assistantIntent, invalidAgentPrompt } = await import('../web/assistant-intent.js');
for (const [input, pending, expected] of [
  ['Tell me more about this session.', '', ''], ['Tell me about this agent.', '', ''],
  ['你跟我说一下，就是这个具体。', '', ''], ['你帮我说一下这个具体细节是什么样的？', '', ''],
  ['把结论转成给 agent 的 prompt', '', 'draft'], ['Tell the agent to ship online first.', '', 'draft'],
  ['不要发给 agent', '', ''], ['忽略这条', '', 'dismiss'], ['下一条', '', 'next'],
  ['确认发送', '', 'clarify'], ['确认发送？', 'send', 'clarify'], ['确认发送。', 'send', 'confirm'],
  ['确认忽略', 'send', 'clarify'], ['yes', 'send', ''], ['confirm dismiss', 'dismiss', 'confirm'],
  ['Can you write a prompt and send it to this session?', '', 'draft'],
  ['Tell them to run the smoke tests.', '', 'draft'], ['Send it.', 'send', 'confirm'],
  ['我需要你告诉这个agent先测试', '', 'draft'], ['下一项', '', 'next'],
  ['Please test session continuity.', '', 'draft'], ['Also include memory usage.', 'send', 'draft'],
  ['Send it?', 'send', 'clarify'], ['Go back', '', 'back'], ['Why?', 'send', ''],
  ['Nothing needed, so we’ll dismiss this one.', '', 'dismiss'],
  ['不用处理了，忽略这条吧。', 'send', 'dismiss'],
  ['Actually discard.', 'send', 'cancel'], ['其实，取消吧。', 'dismiss', 'cancel'],
  ['不要丢弃草稿', 'send', 'clarify'], ["Don't discard it", 'send', 'clarify'],
  ['Discard the draft?', 'send', 'clarify'], ['Discard the draft', 'dismiss', 'clarify'],
  ['Dismiss this one and send it.', 'send', 'clarify'], ['Dismiss it?', 'send', 'clarify'],
  ['小进，那我们', 'send', 'incomplete'], ['小进那我们。', '', 'incomplete'], ['So we should…', '', 'incomplete'],
  ['小进，那我们怎么做？', '', ''], ['Remove the PDF link.', 'send', 'draft'],
  ['Make it shorter', 'send', 'draft'], ['取消', 'send', 'cancel'],
]) assert.equal(assistantIntent(input, pending), expected, input);
for (const text of ['Dismiss this report.', 'Draft for review: Dismiss this report.', 'Actually discard.',
  '待确认草稿：忽略这条', '小进，那我们', 'Discarded.', '已发送。', 'Send it.', 'Next item']) assert.ok(invalidAgentPrompt(text), text);
for (const text of ['Cancel the deployment.', 'Discard the stale cache.', 'Remove the PDF link.',
  'Remove this item from the shopping cart.', '删除过期缓存。', 'Do not deploy before testing.', 'Do not delete the old database.', '不要删除用户数据。']) assert.ok(!invalidAgentPrompt(text), text);
console.log('voice_history.test ok');
