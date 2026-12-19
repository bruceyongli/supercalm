import assert from 'node:assert/strict';
import { confirmGoalReplacement, prepareCodexComposer, goalObjective, goalReplacementSelected, terminalGoalObjective } from '../src/codex_goal.js';

import { agentInputReady, operatorInputPlan } from '../src/agent_input_ready.js';
import { submitAgentComposer } from '../src/agent_submit.js';
import { settingsFrame } from '../src/codex_live_settings.js';

const goal = '整理目标 第二步';
const wide = [
  '• Working   Replace goal?',
  '            New objective: 整理目标 第二步',
  '',
  '› Ask Code',
  '          › 1. Replace current goal  Set the new objective and start it now',
  '  GPT-6.1-  2. Cancel                Keep the current goal',
  '  input-aa',
  '            enter select · esc back',
].join('\n');
const narrow = [
  '•   Replace goal?', '    New objective:', '    整理目', '    标 第二步',
  '›', '', '  › 1. Replace current goal', '    2. Cancel', '',
  '    enter select · esc back',
].join('\n');
for (const command of ['/goal', '/goal clear', '/goal pause', '/goal edit', '/goal resume', 'describe /goal hello', '/goalpost hello', '/goal  ']) {
  assert.equal(goalObjective(command), '');
}
assert.equal(goalObjective('/goal  整理目标 第二步'), goal);
assert.equal(terminalGoalObjective('› /goal 整理目标 第二步\n\n  GPT-6.1-Sol default\n  tab to queue  Pursuing goal (5s)'), goal);
assert.equal(terminalGoalObjective('› /goal old\n\n› Ask Codex to do anything\n  GPT-6.1-Sol default'), '');
assert.equal(terminalGoalObjective('› /goal old'), '');
assert.equal(terminalGoalObjective('› /goal old\n  gpt-6.1 default\n\n'+narrow), '');
assert.ok(goalReplacementSelected(wide, goal));
assert.ok(goalReplacementSelected(narrow, goal));
assert.equal(goalReplacementSelected(wide, '整理目标第二步'), false);
assert.equal(goalReplacementSelected(wide.replace('第二步', '…'), goal), false);
const cancel = narrow.replace('› 1.', '  1.').replace('  2.', '› 2.');
for (const invalid of [wide.replace('第二步', '其他'), narrow.replace('Replace goal?', 'Resume paused goal?'),
  wide + '\n› Ask Codex to do anything\n  gpt-6.1', cancel, '', narrow.replace('2. Cancel', '2. Approve')]) {
  assert.equal(goalReplacementSelected(invalid, goal), false);
}
async function presses(frames, invalidateAt = -1) {
  let count = 0, reads = 0;
  const result = await confirmGoalReplacement({
    objective: goal, pause: async () => {}, isCurrent: () => reads !== invalidateAt,
    readScreen: async () => frames[reads++] || '', pressEnter: async () => { count++; },
  });
  assert.equal(result, count === 1);
  return count;
}
assert.equal(await presses(['', wide, wide, wide]), 1);
assert.equal(await presses([wide, wide], 2), 0);
assert.equal(await presses([wide, cancel, wide, wide]), 0);
assert.equal(await presses([narrow, 'Other menu']), 0);
assert.equal(await presses([]), 0);

const idle = '› Ask Codex to do anything\n  GPT-6.3-Astra high\n  Goal paused (/goal resume)';
const browsing = idle + '\n  Browsing transcript · ↑↓/jk scroll · ←→/hl prompts · ⌃t details · ↵ rewind · esc back';
const resume = [
  '            Resume paused goal?', '› Ask Code  Goal: old goal', '',
  '  GPT-6.3-', '  previous› 1. Resume goal   Mark it active and continue when idle',
  '            2. Leave paused  Keep it paused; use /goal resume later', '',
  '            enter select · esc back',
].join('\n');
const short = ['    Resume paused goal?', '    Goal:', '    old goal',
  '    1. Resume goal', '  › 2. Leave paused', '', '    enter select · esc back'].join('\n');
const clipped = ['    Resume paused goal?', '›   Goal:', '    性能测试', '    [… 26 lines]',
  '  › 1. Resume goal   Mark it active and', '                     continue when idle',
  '    2. Leave paused  Keep it paused; use /goal', '    enter select · esc back'].join('\n');
async function prepare(screen, next = screen, changed = false) {
  let escapes = 0;
  const frames = [next, screen, 'Loading session…', idle];
  const result = await prepareCodexComposer({ screen, readScreen: async () => frames.shift() || idle,
    inputUnchanged: () => !changed, pressEscape: async () => { escapes++; }, pause: async () => {} });
  return { ...result, escapes };
}
for (const screen of [resume, short, clipped, browsing, wide, cancel, resume.replace('Leave paused', 'Delete files')]) {
  assert.equal(agentInputReady(screen), false);
  assert.equal(settingsFrame(screen).ready, false);
  assert.equal(operatorInputPlan(screen, 'next', { allowActive: true, replacePendingDraft: true }).ready, false);
  const result = await submitAgentComposer({ pasteCompleted: true, readScreen: async () => screen,
    pause: async () => {}, pressEnter: async () => assert.fail('unexpected Enter on popup') });
  assert.equal(result.attempts, 0);
  assert.equal(result.accepted, false);
}
for (const screen of [resume, short, clipped, browsing]) assert.deepEqual(await prepare(screen), { screen: idle, escapes: 1 });
for (const screen of [wide, cancel, resume.replace('Leave paused', 'Delete files'), resume + '\n' + idle, idle]) {
  assert.equal((await prepare(screen)).escapes, 0);
}
assert.equal((await prepare(resume, wide)).escapes, 0);
assert.equal((await prepare(resume, resume, true)).escapes, 0);
console.log('codex_goal.test ok');
