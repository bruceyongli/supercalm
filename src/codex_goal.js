import { setTimeout as sleep } from 'node:timers/promises';
import { cleanAgentScreen, pendingComposerDraft, pendingDraftMatches } from './agent_input_ready.js';

export function goalObjective(text) {
  const value = /^\/goal\s+([\s\S]+)$/.exec(String(text || '').trim())?.[1].trim();
  if (!value || /^(?:pause|resume|clear|edit|status|help|cancel|stop)$/i.test(value)) return '';
  return value;
}

export function terminalGoalObjective(screen) {
  const tail = cleanAgentScreen(screen).trimEnd().split('\n');
  const lastPrompt = tail.findLastIndex(line => /^\s*›/.test(line));
  if (!/^\s*›\s+\/goal\s/.test(tail[lastPrompt] || '') || /enter select · esc back/i.test(tail.at(-1))) return '';
  return goalObjective(pendingComposerDraft(tail.slice(lastPrompt).join('\n'), { requireFooter: true, maxLines: 120,
    footerPattern: /^\s*(?:gpt-[\w.-]+|\d+% context left)/i })?.text);
}

// Codex draws a centered overlay. Text from the terminal behind the dialog can
// remain visible on either side, and narrow terminals drop both descriptions.
export function goalReplacementSelected(screen, objective) {
  if (!objective) return false;
  const rows = cleanAgentScreen(screen).trimEnd().split('\n');
  const footer = rows.at(-1).indexOf('enter select · esc back');
  if (footer < 2) return false;
  const start = rows.findLastIndex(line => line.includes('Replace goal?'));
  if (start < 0) return false;
  // The menu spans up to 72 cells with two columns of padding.
  const panel = rows.slice(start).map(row => row.slice(footer - 2, footer + 68).trim());
  if (panel[0] !== 'Replace goal?' || !panel[1]?.startsWith('New objective:')) return false;
  const selected = panel.findLastIndex(line => /^› 1\. Replace current goal(?:\s+Set the new objective and start it now)?$/.test(line));
  if (selected < 2 || !/^2\. Cancel(?:\s+Keep the current goal)?$/.test(panel[selected + 1])) return false;
  if (panel.at(-1) !== 'enter select · esc back' || selected + 2 >= panel.length ||
      panel.slice(selected + 2, -1).some(line => line && line !== '…')) return false;
  const lines = [panel[1].slice('New objective:'.length).trim(), ...panel.slice(2, selected)].filter(Boolean);
  const visible = lines.join(' ');
  // Only breaks introduced by wrapping may disappear. A clipped objective
  // cannot prove ownership, even when the visible prefix matches.
  if (visible.endsWith('…') && !objective.endsWith('…')) return false;
  return pendingDraftMatches(visible, objective, lines);
}

// One bounded observation per operator submission. Require two matching frames
// and the same input owner right up to Enter. Never navigate or retry a choice.
export async function confirmGoalReplacement({ objective, readScreen, isCurrent, pressEnter, pause = sleep }) {
  if (!objective) return false;
  const deadline = Date.now() + 2600;
  let seen = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    await pause(100);
    if (Date.now() > deadline || !isCurrent()) return false;
    const screen = await readScreen();
    if (Date.now() > deadline || !isCurrent()) return false;
    if (!goalReplacementSelected(screen, objective)) {
      if (/› 2\. Cancel/.test(cleanAgentScreen(screen).split('\n').slice(-6).join('\n'))) return false;
      seen = false;
      continue;
    }
    if (!seen) { seen = true; continue; }
    await pressEnter();
    return true;
  }
  return false;
}
