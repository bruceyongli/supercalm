import assert from 'node:assert/strict';
import { confirmGoalReplacement, goalObjective, goalReplacementSelected, terminalGoalObjective } from '../src/codex_goal.js';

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
console.log('codex_goal.test ok');
