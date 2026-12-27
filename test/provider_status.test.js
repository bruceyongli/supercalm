import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { sessionsByStatus } from '../web/session-indicator.js';
import { detectProviderIssue, providerIssue, providerIssueMessage } from '../src/provider_status.js';
import { classify, clearHookState } from '../src/detect_classify.js';
import { sessionIndicator, railIndicator } from '../web/session-indicator.js';

const message = 'Selected model is at capacity. Please try a different model.';
const blocked = { code: 'capacity', phase: 'blocked' };
const retrying = { code: 'capacity', phase: 'retrying' };
const disconnect = '■ stream disconnected before completion: stream closed before response.completed';
const codexFooter = '\n─────────────────\n› Ask Codex to do anything\n─────────────────\n  GPT-6.3 Astra medium';
const codex = {id:'s_stream',tool:'codex',status:'waiting'};
const wrapped = disconnect.replace('before response', 'before\nresponse');
for (const error of [wrapped, disconnect.replace('before completion', 'before\ncompletion').replace('response.', 'response.\n')]) {
  const snap = [error,'› continue',error,codexFooter].join('\n\n');
  const result = classify({session:codex,snap,idleMs:60000});
  assert.deepEqual(result.providerIssue,{code:'transient',phase:'blocked'});
  assert.equal(result.status,'waiting');
  assert.equal(result.confirm,undefined);
  assert.deepEqual(detectProviderIssue(error+'\nReconnecting... 2/5'+codexFooter,codex),{code:'transient',phase:'retrying'});
  for (const cleared of [error+'\n• Recovered', error+'\nWorking… (2s · esc to interrupt)', '> '+error, '\x60\x60\x60\n'+error+'\n\x60\x60\x60']) {
    assert.equal(detectProviderIssue(cleared+codexFooter,codex),null);
  }
  assert.equal(detectProviderIssue('› Here is the log:\n'+error,codex),null);
}
for (const tool of ['codex', 'claude', 'agy']) {
  const session = { id: `s_capacity_${tool}`, tool, status: 'waiting', autonomy: 'ask' };
  clearHookState(session.id);
  for (const screen of [message, `■ ${message}`, `\x1b[31m■ ${message}\x1b[0m`,
    '■ Selected model is at capacity. Please try a\n  different model.',
    `Edited test.js (+1 -1)\n+ Show details\n■ ${message}\nAsk Codex to do anything`,
    `■ ${message}\n\n› my unsent message\n  must stay intact\n? for shortcuts`,
  ]) {
    assert.deepEqual(detectProviderIssue(screen, { tool }), blocked, `${tool}: ${screen}`);
    const result = classify({ session, snap: screen, idleMs: 10000 });
    assert.deepEqual(result.providerIssue, blocked);
    assert.equal(result.status, 'waiting', 'the process stays alive; provider state distinguishes the blocker');
    assert.equal(result.question, providerIssueMessage(blocked));
    assert.equal(result.confirm, undefined, 'no synthetic keys, retry or model switch');
  }
}
for (const tail of ['Retrying in 10 seconds…', 'Retrying 1/5…', 'Reconnecting... 2/5']) {
  const screen = `■ ${message}\n${tail}\n› \n? for shortcuts`;
  assert.deepEqual(detectProviderIssue(screen), retrying, tail);
  assert.equal(classify({ session: { id: 's_retry', tool: 'codex' }, snap: screen, idleMs: 10000 }).status, 'working');
}
for (const screen of [
  `The error was: "${message}"`, `> ■ ${message}`, `"${message}"`,
  `const fixture = "${message}"`, `| Error | ${message} |`,
  `\`\`\`text\n■ ${message}\n\`\`\``,
  `› ${message}\n? for shortcuts`, `› Please investigate:\n  ${message}\n? for shortcuts`,
  `■ ${message}\n• Fixed the issue; all changes are ready.`,
  `■ ${message}\n⏺ Updated the implementation.`,
  `■ ${message}\nWorking… (10s · esc to interrupt)`,
  `■ ${message}\n› Retry\n• Working… (10s · esc to interrupt)`,
  `■ ${message}\n› Retry\n• Completed the requested update.`,
]) {
  const tool = screen.includes('⏵') ? 'claude' : 'codex';
  assert.equal(detectProviderIssue(screen, { tool }), null, `not a live capacity failure: ${screen}`);
}
const claude = `⏺ ${message}\n────────\n❯ please retry\n────────\n⏵⏵ bypass permissions on (shift+tab to cycle)`;
assert.deepEqual(detectProviderIssue(claude, { tool: 'claude' }), blocked);
assert.equal(detectProviderIssue(`⏺ Normal report\n────────\n❯ ${message}\n────────\n⏵⏵ bypass permissions on`, { tool: 'claude' }), null);
assert.deepEqual(providerIssue(JSON.stringify(blocked)), blocked);
assert.equal(providerIssue('{broken'), null);
assert.equal(providerIssue({ code: 'arbitrary', phase: 'blocked' }), null);
assert.equal(sessionIndicator({ status: 'waiting', provider_issue: blocked }).dot, 'error');
assert.equal(sessionIndicator({ status: 'waiting', provider_issue: blocked }).label, 'Model at capacity');
assert.equal(sessionIndicator({ status: 'working', provider_issue: retrying }).label, 'Retrying');
assert.equal(sessionIndicator({ status: 'waiting' }).dot, 'warn');
assert.equal(sessionIndicator({ status: 'working' }).dot, 'ok pulse');
assert.equal(sessionIndicator({ status: 'exited', provider_issue: blocked }).label, 'Stopped');
const filterRows = [
  { id: 'old-blocked', status: 'waiting', provider_issue: blocked, last_activity: 1, dismissed: true, unread: 0 },
  { id: 'waiting', status: 'waiting' },
  { id: 'retrying', status: 'working', provider_issue: retrying },
  { id: 'stopped', status: 'exited', provider_issue: blocked },
];
assert.deepEqual(sessionsByStatus(filterRows, 'blocked').map(s => s.id), ['old-blocked']);
assert.deepEqual(sessionsByStatus(filterRows, 'waiting').map(s => s.id), ['waiting']);
assert.deepEqual(sessionsByStatus(filterRows, 'working').map(s => s.id), ['retrying']);
assert.deepEqual(sessionsByStatus(filterRows, 'anything'), []);
assert.equal(filterRows[0].dismissed, true, 'finding a blocked session never restores its report');
const phoneEntry = readFileSync(new URL('../web/app.html', import.meta.url), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
const phoneRedirect = search => {
  let redirect;
  runInNewContext(phoneEntry, { URLSearchParams, screen: { width: 390 }, innerWidth: 390,
    location: { pathname: '/aios/', search, replace: path => { redirect = path; } } });
  return redirect;
};
for (const status of ['blocked', 'waiting', 'working']) assert.equal(phoneRedirect(`?status=${status}`), undefined, 'explicit status deep links stay on their destination');
assert.equal(phoneRedirect(''), '/aios/phone#home', 'ordinary phone/PWA home still uses the phone inbox');
assert.equal(phoneRedirect('?status=invalid'), '/aios/phone#home', 'unknown filters do not change phone defaults');
console.log('provider_status.test ok');

const waiting = {status:'waiting', unread:1};
for (const [session, kind] of [
  [{...waiting, category:'decision', unread:0}, 'decision'],
  [{...waiting, category:'review', stage:'awaiting_approval'}, 'decision'],
  [{...waiting, category:'review', stage:'blocked'}, 'action'],
  [{...waiting, category:'action', provider_issue:blocked}, 'blocked'],
  [{...waiting, category:'decision', pending_input:true, dismissed:true, unread:0,
    provider_issue:JSON.stringify({code:'transient',phase:'blocked'})}, 'blocked'],
  [{...waiting, category:'decision', provider_issue:JSON.stringify(retrying)}, 'retrying'],
  [{...waiting, category:'decision', provider_issue:'{broken'}, 'decision'],
  [{...waiting, category:'action', provider_issue:retrying}, 'retrying'],
  [{...waiting, category:'decision', dismissed:true}, 'quiet'],
  [{...waiting, category:'review'}, 'review'],
  [{...waiting, category:'review', unread:0}, 'quiet'],
  [{status:'working', pending_input:true}, 'decision'],
  [{status:'working', category:'decision'}, 'working'],
  [{status:'starting'}, 'starting'],
  [{status:'exited', category:'action'}, 'exited'],
  [{status:'error', category:'decision'}, 'error'],
]) assert.equal(railIndicator(session).kind, kind);
