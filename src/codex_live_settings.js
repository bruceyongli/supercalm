import { setTimeout as sleep } from 'node:timers/promises';
import { observeComposer } from './agent_submit.js';
import { cleanAgentScreen, codexInputOverlay } from './agent_input_ready.js';

// New Codex may render "default" briefly before its model catalog is ready.
// This identifies the composer but is never a receipt for an explicit effort.
// Codex 0.180 renders "GPT-6.3 Astra" in place of "GPT-6.3-Astra".
// Only normalize known family names in a status line, never free-form prose.
const footer = /^\s*(gpt-[a-z\d._-]+(?:[ \t]+(?:astra|sol|terra|luna|codex))?)[ \t]+(default|auto|none|minimal|low|medium|high|xhigh|max|ultra)\b/i;
const safeModel = /^gpt-[a-z\d._-]+$/i;
const safeEffort = /^(none|minimal|low|medium|high|xhigh|max|ultra)$/;

// Only the status line BELOW the latest input marker is a receipt. Previous
// commands, tips, user prose and even previous successful changes are not.
export function settingsFrame(screen) {
  if (codexInputOverlay(screen)) return {ready:false, reason:'menu'};
  const lines = cleanAgentScreen(screen).trimEnd().split('\n');
  const prompt = lines.findLastIndex(line => /^\s*›(?:\s|$)/.test(line));
  const tail = lines.slice(prompt + 1);
  const match = prompt >= 0 && tail.length <= 6 && tail.map(line => line.match(footer)).find(Boolean);
  if (!match) return {ready:false, reason: /enter select · esc back/i.test(lines.slice(-3).join(' ')) ? 'menu' : 'unknown'};
  const busy = /(?:esc|ctrl-c) to interrupt|\btab to queue\b/i.test(lines.slice(Math.max(0,prompt-12)).join('\n'));
  const draft = observeComposer(screen,{draftFooterPattern:footer});
  return {model:match[1].toLowerCase().replace(/[ \t]+/g,'-'), effort:match[2].toLowerCase(),
    ready: !busy && draft.kind === 'empty', reason: busy ? 'working' : draft.kind === 'draft' ? 'draft' : null,
    draft: draft.kind === 'draft' ? draft.text : null};
}

// Match the CLI's own rejection, not a model name mentioned by a user/assistant.
// Only look above the actual composer, after this specific command was submitted.
function rejections(screen, model) {
  const lines = cleanAgentScreen(screen).trimEnd().split('\n'), prompt = lines.findLastIndex(l=>/^\s*›(?:\s|$)/.test(l));
  const message="■ model '"+model.toLowerCase()+"' is unavailable. use /model to see available models.";
  const body=prompt<0?[]:lines.slice(0,prompt).map(l=>l.trim().toLowerCase()).filter(Boolean);
  return {count:body.filter(l=>l===message).length, last:body.at(-1)===message};
}

export const sameSettings = (frame, target) => frame.model === target.model.toLowerCase() && frame.effort === target.effort;
export function modelCommand(target) {
  if (!safeModel.test(target.model) || !safeEffort.test(target.effort)) throw Error('Unsupported native Codex settings');
  return '/model ' + target.model + ' --reasoning=' + target.effort;
}

// Never clear, interrupt, type into an unrecognised terminal, or press Enter
// twice. A busy turn/operator draft remains untouched. After dispatch, timeout
// means unconfirmed, not permission to restart or resend.
export async function applyLiveSettings(target, io) {
  const command = modelCommand(target), pause = io.pause || sleep;
  const before = await io.screen(), frame = settingsFrame(before);
  if (frame.reason === 'menu') { io.wait?.('menu'); return 'waiting'; }
  if (!frame.model) return 'unknown-screen';
  if (sameSettings(frame, target)) return 'confirmed';
  if (!frame.ready || !io.unchanged()) { io.wait?.(frame.reason || 'input'); return 'waiting'; }
  await io.start();
  await io.type(command);
  for (let i=0; i<12; i++) {
    await pause(75);
    const typed = settingsFrame(await io.screen());
    if (!io.unchanged()) return 'unconfirmed';
    if (typed.reason === 'working' || typed.reason === 'menu') return 'unconfirmed';
    if (typed.draft !== command) continue;
    await io.enter();
    for (let n=0; n<24; n++) {
      await pause(100);
      const after = await io.screen();
      if (sameSettings(settingsFrame(after), target)) return 'confirmed';
      const rejected=rejections(after,target.model);
      if (rejected.last && rejected.count>rejections(before,target.model).count) return 'unavailable';
    }
    break;
  }
  return 'unconfirmed';
}
