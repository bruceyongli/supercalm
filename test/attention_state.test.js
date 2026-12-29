import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.AIOS_DATA = await mkdtemp(join(tmpdir(), 'aios-attention-'));

const { db, addMessage } = await import('../src/store.js');
const {
  attentionUnreadCount,
  clearAttentionDismissal,
  createAttentionReport,
  dismissAttention,
  getAttentionDismissal,
  restoreAttention,
} = await import('../src/attention_store.js');
const { initialMonitorLastChange, observeMonitorSnapshot } = await import('../src/session_monitor_state.js');
const { completionText, completionAttention } = await import('../src/summarize.js');
const { railIndicator } = await import('../web/session-indicator.js');

const inferred = { category:'decision', stage:'awaiting_approval', ask:'Can I proceed?', summary:'Approval requested.' };
const attention = (body, model = inferred) => completionAttention(completionText(body), model);
for (const body of [
  'Release verified. A second session is blocked. I recommend restoring its checkout.',
  'A different session is waiting for your approval. This review is complete.',
  '另一个会话正在等待你确认。本次排查已完成。',
  '已上线。另一个会话缺少配置，建议先恢复工作区。不需要你确认。',
  'Done.\n> Can I proceed?\n```text\nApprove the change?\n```\n[Preview](https://example.test/?choice=1)',
  '已验证。如果需要，我可以再做一轮。'
]) {
  for (const model of [inferred, { ...inferred, category:'review' }, { ...inferred, category:'action', stage:'blocked' }, null]) {
    const result = attention(body, model);
    assert.equal(result.category, 'review');
    assert.equal(result.stage, 'review');
    assert.equal(result.ask, '');
    assert.doesNotMatch(result.summary, /Approval requested/);
    assert.equal(railIndicator({ ...result, status:'waiting', unread:1 }).kind, 'review');
    assert.equal(railIndicator({ ...result, status:'waiting', unread:0 }).kind, 'quiet');
  }
}
assert.equal(attention('Package ready. May I publish it?').ask, 'May I publish it?');
assert.equal(attention('检查已完成。请确认是否继续发布。').ask, '请确认是否继续发布。');
assert.equal(attention('Waiting for your approval before publishing.', null).category, 'decision');
assert.equal(attention('请先登录，然后我才能继续。', null).category, 'action');
assert.equal(attention('Please sign in before I can proceed.', {category:'action',stage:'blocked'}).stage, 'blocked');

db.prepare(`
  INSERT INTO sessions
    (id, project_id, tool, tmux, title, status, category, started_at, last_activity)
  VALUES ('s_attention', NULL, 'codex', 'tmx_attention', 'Attention test', 'waiting', 'review', 1, 100)
`).run();

const first = createAttentionReport('s_attention', 'Choose a deployment window');
assert.equal(first.created, true);
assert.equal(attentionUnreadCount('s_attention'), 1);

const dismissal = dismissAttention('s_attention', first.message.id, 200);
assert.equal(dismissal.dismissed, true);
assert.equal(attentionUnreadCount('s_attention'), 0);
assert.equal(getAttentionDismissal('s_attention').report_id, first.message.id);

const duplicate = createAttentionReport('s_attention', '  Choose a deployment   window ');
assert.equal(duplicate.created, false, 'an identical report with no operator input is the same episode');
assert.equal(getAttentionDismissal('s_attention').report_id, first.message.id, 'a restart duplicate cannot reopen a dismissal');

addMessage('s_attention', 'in', 'text', 'Tomorrow at 9');
const genuinelyNew = createAttentionReport('s_attention', 'Choose a deployment window');
assert.equal(genuinelyNew.created, true, 'operator input creates an episode boundary even when wording repeats');
clearAttentionDismissal('s_attention');
assert.equal(getAttentionDismissal('s_attention'), null);
assert.equal(attentionUnreadCount('s_attention'), 1);

dismissAttention('s_attention', genuinelyNew.message.id, 300);
const restored = restoreAttention('s_attention');
assert.equal(restored.reopened, true);
assert.equal(restored.unread, 1);
assert.equal(getAttentionDismissal('s_attention'), null);

// A waiting row keeps its persisted idle clock on first observation. Subsequent pane movement is real.
const entry = { lastHash: null, lastChange: initialMonitorLastChange({ status: 'waiting', last_activity: 123 }, 1000) };
assert.equal(entry.lastChange, 123);
assert.equal(observeMonitorSnapshot(entry, 'pane-a', 'waiting', 1000), false);
assert.equal(entry.lastChange, 123, 'boot hydration never fabricates activity');
assert.equal(observeMonitorSnapshot(entry, 'pane-b', 'waiting', 1100), true);
assert.equal(entry.lastChange, 1100);

console.log('attention_state.test ok');
