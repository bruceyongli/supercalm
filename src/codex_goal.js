import { setTimeout as sleep } from 'node:timers/promises';
import { agentInputReady, cleanAgentScreen, codexInputOverlay, pendingComposerDraft, pendingDraftMatches } from './agent_input_ready.js';

// Only these two native views have a known, non-committing Escape action.
// In particular a Replace goal or permission menu belongs to the operator.
function dismissibleOverlay(screen) {
  const rows = cleanAgentScreen(screen).trimEnd().split('\n');
  const footer = rows.at(-1);
  if (/^\s*Browsing transcript · .*↵ rewind · esc back$/.test(footer)) return 'transcript';
  const column = footer.indexOf('enter select · esc back');
  if (column < 2) return null;
  const start = rows.findLastIndex(row => row.includes('Resume paused goal?'));
  if (start < 0) return null;
  const panel = rows.slice(start).map(row => row.slice(column - 2, column + 68).trim());
  if (panel[0] !== 'Resume paused goal?' || !panel[1]?.startsWith('Goal:') ||
      panel.at(-1) !== 'enter select · esc back') return null;
  // Descriptions wrap on phones and the second one can be clipped by the footer.
  const choice = panel.findLastIndex(row => /^(?:› )?1\. Resume goal\b/.test(row));
  if (choice < 2) return null;
  const choices = panel.slice(choice, -1).filter(row => row !== '…').join(' ').replace(/\s+/g, ' ').trim();
  const match = /^(› )?1\. Resume goal(?: Mark it active and continue when idle)? (› )?2\. Leave paused(.*)$/.exec(choices);
  if (!match || !!match[1] === !!match[2] || !' Keep it paused; use /goal resume later'.startsWith(match[3])) return null;
  return 'paused-goal';
}

// Run only on an explicit send. Escape leaves the old goal paused. Never use
// Enter to dismiss a startup prompt, and never paste during the redraw.
export async function prepareCodexComposer({ screen, readScreen, inputUnchanged, pressEscape, pause = sleep }) {
  const reason = codexInputOverlay(screen);
  if (!reason) return { screen };
  const kind = dismissibleOverlay(screen);
  if (!kind) return { screen, reason };
  await pause(80);
  screen = await readScreen();
  if (!inputUnchanged() || dismissibleOverlay(screen) !== kind) return { screen, reason: 'input-changed' };
  await pressEscape();
  for (let n = 0; n < 40; n++) {
    await pause(100);
    if (!inputUnchanged()) return { screen, reason: 'input-changed' };
    screen = await readScreen();
    if (!inputUnchanged()) return { screen, reason: 'input-changed' };
    if (codexInputOverlay(screen)) continue;
    if (agentInputReady(screen) || pendingComposerDraft(screen, { requireFooter: true })) return { screen };
  }
  return { screen, reason: codexInputOverlay(screen) || 'agent-loading' };
}

export function goalObjective(text) {
  const value = /^\/goal\s+([\s\S]+)$/.exec(String(text || '').trim())?.[1].trim();
  if (!value || /^(?:pause|resume|clear|edit|status|help|cancel|stop)$/i.test(value)) return '';
  return value;
}

export function terminalGoalObjective(screen) {
  if (codexInputOverlay(screen)) return '';
  const tail = cleanAgentScreen(screen).trimEnd().split('\n');
  const lastPrompt = tail.findLastIndex(line => /^\s*›/.test(line));
  if (!/^\s*›\s+\/goal\s/.test(tail[lastPrompt] || '')) return '';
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
