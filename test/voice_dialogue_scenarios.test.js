import { assistantIntent } from '../web/assistant-intent.js';
import assert from 'node:assert/strict';
import {
  createVoiceDialogueState,
  reduceVoiceDialogue,
  resolveVoiceTurn,
  scopedVoicePending,
} from '../src/voice_turn.js';

const staged = (text = 'Make the report shorter.', sessionId = 's_current') => reduceVoiceDialogue(
  createVoiceDialogueState(),
  {
    sessionId,
    userText: text,
    reply: { action: 'await', say: `I understood: ${text} Should I send that?`, message: text },
  },
);

async function resolve(userText, { dialogue = createVoiceDialogueState(), sessionId = 's_current', brainReply = null } = {}) {
  let brainCalls = 0;
  const result = await resolveVoiceTurn({
    dialogue,
    sessionId,
    userText,
    brain: async () => {
      brainCalls++;
      return brainReply || { action: 'await', say: 'Tell me what you would like to do.', message: '' };
    },
  });
  return { ...result, brainCalls };
}

// A completed ASR turn can combine acknowledgement, deferral and navigation.
for (const utterance of [
  '好，不管这个了，下一个。', '好不管这个了下一个', '嗯，好，这个先不管了，听下一条吧。',
  '这个 OK 了，我想听下一个报告。', '当前这个OK了，想听下份报告', '下 一 个？', '下1个', '下一份汇报',
  '這個沒問題了，請繼續下一條。', '好，这条就这样，我们来听下一份报告吧。',
  '这条先过', '跳过这个报告，讲下一个', '好，换一个吧。', '可以给我讲下一个报告吗？',
  '这条先跳过，继续下一个', '这个没问题了，下一条', '好啦，那就下一个', '先不管这个了，我们继续吧',
  '这个就可以了，继续吧', '我想听下一个报告', '好，下一条', '下一个', '下一个报告？',
  'OK，下一条。', 'This one looks good, play the next report.', 'Can we hear the next update?',
]) {
  for (const card of ['', 'send', 'dismiss']) assert.equal(assistantIntent(utterance, card), 'next', utterance);
  const result = await resolve(utterance, { dialogue: staged() });
  assert.equal(result.reply.action, 'next', utterance);
  assert.equal(result.reply.message, '');
  assert.equal(result.brainCalls, 0);
}
for (const utterance of ['这个 OK 了。', '这个就先这样吧', '这个没问题了', '这条我听完了', '这份报告我已经听完了', '这份报告我明白了']) {
  assert.equal(assistantIntent(utterance), 'next', utterance);
  assert.equal(assistantIntent(utterance, 'send'), 'wait', utterance);
  assert.equal(assistantIntent(utterance, 'dismiss'), 'wait', utterance);
  const held = await resolve(utterance, { dialogue: staged() });
  assert.equal(held.reply.action, 'await', utterance);
  assert.equal(scopedVoicePending(held.dialogue, 's_current'), 'Make the report shorter.');
}
for (const utterance of [
  '先别跳到下一个', '我不想听下一个', '不听下一个', '请不要换下一条', '下一步是什么？',
  '别跳过这个，下一个是什么', '不要听下一个', '这个OK了，但请先改界面', '过了', '下一步', '这个OK了吗？',
  '下一个报告什么时候好？', '下一个版本会解决吗？', '下一个报告里有这个数据吗？',
  '好，不管这个了，下一个。等一下，先别换。', '这个可以了，但是先改一下界面', '告诉代理修改下一个报告',
  '为什么我说下一个没有用？', 'Do not play the next report.', 'What is the next report about?',
]) {
  for (const card of ['', 'send', 'dismiss']) {
    assert.ok(!['next','confirm'].includes(assistantIntent(utterance, card)), utterance);
  }
}

for (const utterance of [
  "Just leave it. I'll do a review later.",
  "I'll later do a review myself so nothing need the agent to do right now.",
  'Moving on.',
  'Okay, moving on.',
  'Skip this one.',
  'Go to the next item.',
]) {
  assert.equal(assistantIntent(utterance, 'send'), 'next', utterance);
  const result = await resolve(utterance, { dialogue: staged() });
  assert.equal(result.reply.action, 'next', `${utterance} advances the pass`);
  assert.equal(result.reply.message, '', `${utterance} never becomes agent feedback`);
  assert.equal(result.brainCalls, 0, `${utterance} does not depend on a model interpretation`);
  assert.equal(scopedVoicePending(result.dialogue, 's_current'), '', `${utterance} clears the old draft`);
}

{
  const result = await resolve("Don't send that.", { dialogue: staged() });
  assert.equal(result.reply.action, 'cancel');
  assert.equal(result.reply.message, '');
  assert.equal(result.brainCalls, 0);
  assert.equal(scopedVoicePending(result.dialogue, 's_current'), '');
}

{
  const result = await resolve('Okay.', { dialogue: staged() });
  assert.equal(result.reply.action, 'send', 'bare okay confirms only because the state is explicitly confirming');
  assert.equal(result.reply.message, 'Make the report shorter.');
}

{
  const result = await resolve('Yes, and also keep the current voice.', { dialogue: staged() });
  assert.equal(result.reply.action, 'send');
  assert.match(result.reply.message, /Make the report shorter/);
  assert.match(result.reply.message, /keep the current voice/);
}

{
  const result = await resolve('Yes, move on.', { dialogue: staged() });
  assert.equal(result.reply.action, 'send');
  assert.equal(result.reply.message, 'Make the report shorter.', 'navigation language is not appended to the coding-agent message');
}

{
  const pending = staged();
  const result = await resolve('Okay, tell me what is currently too long?', {
    dialogue: pending,
    brainReply: { action: 'await', say: 'The project preamble is repeated before the actual update.', message: '' },
  });
  assert.equal(result.reply.action, 'await');
  assert.equal(result.brainCalls, 1, 'a follow-up question reaches contextual reasoning');
  assert.equal(scopedVoicePending(result.dialogue, 's_current'), 'Make the report shorter.',
    'a follow-up question neither sends nor erases the draft');
}

{
  const result = await resolve('No, make it shorter but keep the cause.', {
    dialogue: staged(),
    brainReply: {
      action: 'await',
      say: 'I understood: shorten it but retain the cause. Should I send that?',
      message: 'Shorten the report but retain the cause.',
    },
  });
  assert.equal(result.reply.action, 'await');
  assert.equal(scopedVoicePending(result.dialogue, 's_current'), 'Shorten the report but retain the cause.',
    'a one-step correction replaces the pending draft instead of appending to it');
}

{
  const result = await resolve('people nearby are discussing dinner', {
    dialogue: staged(),
    brainReply: { action: 'ignore', say: '', message: '' },
  });
  assert.equal(result.reply.action, 'ignore');
  assert.equal(scopedVoicePending(result.dialogue, 's_current'), 'Make the report shorter.',
    'ambient speech cannot approve or mutate the draft');
}

assert.equal(scopedVoicePending(staged('Change session one.', 's_one'), 's_two'), '',
  'a pending instruction is unusable after the conversation advances to another session');

// Exact bilingual live failure: the transcript reached /turn, but the old English-only navigation
// vocabulary rejected the model's correct next action as an "incomplete instruction".
for (const utterance of [
  'OK,非常棒,我待会儿会测试一下。',
  'OK，非常棒，我待会儿会测试一下。',
  '非常棒我待会儿会测试一下',
  '好的，我自己晚点再验证。',
  '收到，我稍后再看一下。谢谢。',
  '太好了，我会测试一下。',
  "Sounds good, I'll try it out later.",
  "Great. I'll test the update myself later. Thanks!",
  'Okay, I will review this tomorrow.',
]) {
  assert.equal(assistantIntent(utterance), 'next', utterance);
  assert.equal(assistantIntent(utterance, 'send'), 'next', utterance);
  for (const dialogue of [createVoiceDialogueState(), staged()]) {
    const result = await resolve(utterance, { dialogue });
    assert.equal(result.reply.action, 'next', utterance);
    assert.equal(result.reply.control, 'review-later', utterance);
    assert.equal(result.reply.message, '', 'owner review is never agent feedback');
    assert.equal(result.brainCalls, 0, 'an acknowledgement must not need a model round-trip');
    assert.equal(result.dialogue.phase, 'listening');
    assert.equal(scopedVoicePending(result.dialogue, 's_current'), '', 'deferral discards, never sends, a pending draft');
  }
}

for (const utterance of ['好的，谢谢。', '非常棒', 'Great, thanks!', 'Okay.']) {
  const result = await resolve(utterance);
  assert.equal(result.reply.action, 'next'); assert.equal(result.reply.control, 'report-acknowledged');
  assert.equal(result.reply.message, ''); assert.equal(result.brainCalls, 0);
}
{
  const result = await resolve('Great, thanks!', { dialogue: staged() });
  assert.equal(result.reply.action, 'await');
  assert.equal(scopedVoicePending(result.dialogue, 's_current'), 'Make the report shorter.',
    'thanks alone cannot send or erase an unconfirmed instruction');
  assert.equal(result.brainCalls, 0);
}

for (const utterance of [
  'OK,非常棒,我待会儿会测试一下，但请先修复输入框。',
  '我稍后再看，不过需要你现在修复这个错误',
  "Great, I'll test it later, but first fix the UI.",
  'Okay, I will test it after you deploy the fix.',
  "I'll review later and run the migration now.",
  '非常棒，可以解释一下怎么修复的吗？',
  '我待会儿会测试一下吗？',
]) {
  const result = await resolve(utterance);
  assert.equal(result.reply.action, 'await', 'mixed instructions/questions cannot be discarded as navigation: ' + utterance);
  assert.equal(result.brainCalls, 1, 'substantive feedback still reaches reasoning');
}

{
  const instruction = 'approve D-002 and run the decisive split';
  const result = await resolve(instruction, {
    brainReply: { action: 'next', say: 'Okay, moving on.', message: '' },
  });
  assert.equal(result.reply.action, 'await', 'a model cannot interpret an instruction as queue navigation');
  assert.equal(result.reply.message, instruction);
  assert.equal(scopedVoicePending(result.dialogue, 's_current'), instruction,
    'the misclassified instruction remains available for explicit confirmation');
}

console.log('voice_dialogue_scenarios.test ok');
