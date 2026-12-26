import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHistorySearch, projectLookup } from '../src/voice_history.js';
import { projectConversation } from '../src/voice_gateway_context.js';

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

const { assistantIntent } = await import('../web/assistant-intent.js');
for (const [input, pending, expected] of [
  ['把结论转成给 agent 的 prompt', '', 'draft'], ['Tell the agent to ship online first.', '', 'draft'],
  ['不要发给 agent', '', ''], ['忽略这条', '', 'dismiss'], ['下一条', '', 'next'],
  ['确认发送', '', ''], ['确认发送？', 'send', ''], ['确认发送。', 'send', 'confirm'],
  ['确认忽略', 'send', ''], ['yes', 'send', ''], ['confirm dismiss', 'dismiss', 'confirm'],
  ['Make it shorter', 'send', 'draft'], ['取消', 'send', 'cancel'],
]) assert.equal(assistantIntent(input, pending), expected, input);
console.log('voice_history.test ok');
