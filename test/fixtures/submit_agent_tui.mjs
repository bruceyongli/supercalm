// Deterministic raw-mode agent for the private-tmux delivery regression. No model/network calls.
import { appendFileSync } from 'node:fs';
const [trace, mode = 'ignore-first', family = 'codex', nativeFile = '', nativeId = ''] = process.argv.slice(2);
const longDraft = Array.from({ length: 33 }, (_, i) => `Old request line ${i}: 保留之前输入，不要拼进新问题。`).join('\n');
let input = mode.startsWith('claude-long') || mode === 'claude-stash-blocked' ? longDraft : '';
let stashed = '';
let attempts = 0;
let last = '';
let pasteNumber = 0;
let updateStage = mode === 'codex-update' || mode === 'codex-paused' ? 'prompt' : null;
const folded = mode === 'claude-folded-paste' || mode === 'claude-image-paste';
const foldedDisplay = () => mode === 'claude-image-paste'
  ? `[Image #${pasteNumber * 3 + 11}] [Image #${pasteNumber * 3 + 12}][Pasted text #${pasteNumber * 3 + 13} +4 lines]`
  : `[Pasted text #${pasteNumber} +${input.split('\n').length - 1} lines]`;
const marker = family === 'claude' ? '❯' : '›';
const hint = mode === 'claude-long-ghost' || mode === 'claude-ghost'
  ? '\x1b[2mkeep iterating, report iteration 15 when it\'s done\x1b[0m'
  : family === 'claude' ? '' : 'Ask Codex to do anything';
const footer = family === 'claude' ? '⏵⏵ bypass permissions on (shift+tab to cycle)' : 'GPT-6-Astra xhigh · /tmp/delivery-test';
const render = (display = input) => process.stdout.write(updateStage === 'prompt' && mode === 'codex-paused'
  ? '\x1b[2J\x1b[1;1H            Resume paused goal?\r\n            Goal: previous goal\r\n› Ask Codex to do anything\r\n'
    + '  GPT-6-Astra high\r\n          › 1. Resume goal   Mark it active and continue when idle\r\n'
    + '            2. Leave paused  Keep it paused; use /goal resume later\r\n\r\n            enter select · esc back\r\n'
  : updateStage === 'prompt'
  ? '\x1b[2J\x1b[1;1H  Update available · 0.164.0 → 0.167.0\r\n  Release notes: https://github.com/openai/codex/releases/latest\r\n\r\n› 1. Update now (runs `npm install -g @openai/codex`)\r\n  2. Skip\r\n  3. Skip until next version\r\n\r\n  enter continue · esc skip\r\n'
  : updateStage === 'loading' ? '\x1b[2J\x1b[1;1HLoading session…\r\n'
  : mode === 'question'
  ? '\x1b[2J\x1b[1;1HChoose a recovery path:\r\n❯ 1. Resume from summary\r\n  2. Resume full session as-is\r\nEnter to confirm\r\n'
  : folded && input
    ? `\x1b[2J\x1b[1;1H${'─'.repeat(60)}\r\n❯ ${foldedDisplay()}\r\n${'─'.repeat(60)}\r\n  paste again to expand\r\n`
    : folded && pasteNumber
      ? `\x1b[2J\x1b[1;1H${'─'.repeat(60)}\r\n❯\r\n${'─'.repeat(60)}\r\n  paste again to expand\r\n`
    : mode === 'presentation-mismatch' && input
      ? `\x1b[2J\x1b[3;1H${marker} 渲染被裁切，路径发生折行，特殊字符显示不同\r\n  只有最后一段 /fixture/图\r\n  片.png\r\n${footer}\r\n`
    : mode === 'codex-cropped' && input
      ? `\x1b[2J\x1b[3;1H› ${input.split('\n').slice(-24).join('\r\n  ')}\r\n\r\n${footer}\r\n`
    : `\x1b[2J\x1b[${mode === 'claude-long-ghost' || mode === 'claude-ghost' ? 1 : Math.max(1, (process.stdout.rows || 30) - 12)};1H${last ? `${marker} ${last}\r\n• Completed\r\n\r\n` : ''}${marker} ${display || hint}\r\n\r\n${footer}\r\n`);
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
// Model the terminal's bracketed-paste protocol across arbitrary PTY chunks.
// Newlines inside a paste are text, never a premature submission.
function onInput(receive) {
  let pending = '', pasted = '', inPaste = false;
  process.stdin.on('data', data => {
    if (updateStage === 'prompt' || updateStage === 'loading') {
      appendFileSync(trace, JSON.stringify({ event: 'update-key', stage: updateStage, data }) + '\n');
      if (updateStage === 'prompt' && data === '\x1b') {
        updateStage = 'loading'; render();
        setTimeout(() => { updateStage = 'ready'; render(); }, 450);
      }
      return;
    }
    pending += data;
    while (pending) {
      const marker = inPaste ? '\x1b[201~' : '\x1b[200~';
      const at = pending.indexOf(marker);
      if (at >= 0) {
        const part = pending.slice(0, at);
        pending = pending.slice(at + marker.length);
        if (inPaste) {
          input += pasted + part; pasted = ''; inPaste = false; pasteNumber++;
          appendFileSync(trace, JSON.stringify({ event: 'paste', text: input }) + '\n');
          render();
        } else { if (part) receive(part); inPaste = true; }
      } else {
        let keep = 0;
        for (let n = 1; n < marker.length; n++) if (pending.endsWith(marker.slice(0, n))) keep = n;
        const part = pending.slice(0, pending.length - keep);
        pending = pending.slice(pending.length - keep);
        if (inPaste) pasted += part; else if (part) receive(part);
        break;
      }
    }
  });
}
let partialTimer;
if (mode === 'partial-paste' || mode === 'redraw-paste') {
  onInput(data => {
    if (data === '\x15') { input = ''; render(); return; }
    if (/^[\r\n]+$/.test(data)) {
      appendFileSync(trace, JSON.stringify({ event: 'enter', input }) + '\n');
      if (partialTimer) { appendFileSync(trace, JSON.stringify({ event: 'premature', input }) + '\n'); return; }
      if (mode === 'redraw-paste' && ++attempts === 1) return;
      appendFileSync(trace, JSON.stringify({ event: 'accepted', text: input }) + '\n');
      if (family === 'codex' && nativeFile) appendFileSync(nativeFile, JSON.stringify({ session_id: nativeId, ts: Date.now() / 1000, text: input }) + '\n');
      last = input; input = ''; render(); return;
    }
    if (mode === 'redraw-paste') {
      input += data;
      render(input.replace(/2\. other\.png[^\n]*/, '1. screenshot.png duplicated stale row'));
      partialTimer = setTimeout(() => { partialTimer = null; render(); }, 240);
    } else {
      const prefix = data.slice(0, Math.max(1, Math.floor(data.length / 2)));
      input += prefix; render();
      partialTimer = setTimeout(() => { input += data.slice(prefix.length); partialTimer = null; render(); }, 1000);
    }
  });
} else {
onInput(data => {
  for (const char of data) {
    if (char === '\x13' && family === 'claude') {
      appendFileSync(trace, JSON.stringify({ event: 'stash', text: input }) + '\n');
      if (mode === 'claude-stash-blocked') continue;
      if (input) { stashed = input; input = ''; }
      else { input = stashed; stashed = ''; }
    }
    else if (char === '\x15') {
      // Current Claude Ctrl-U is a logical-line edit, NOT a whole-buffer reset.
      if (family === 'claude') input = input.slice(0, Math.max(0, input.lastIndexOf('\n')));
      else input = '';
      attempts = 0;
    }
    else if (char === '\r' || char === '\n') {
      attempts++;
      appendFileSync(trace, JSON.stringify({ event: 'enter', attempts, input }) + '\n');
      if (mode === 'ignore-all' || mode === 'claude-long-fail' || (mode === 'ignore-first' && attempts === 1)
          || (mode === 'manual-seventh' && attempts <= 6)) continue;
      if (input) {
        appendFileSync(trace, JSON.stringify({ event: 'accepted', text: input }) + '\n');
        if (family === 'codex' && nativeFile) appendFileSync(nativeFile, JSON.stringify({ session_id: nativeId, ts: Date.now() / 1000, text: input }) + '\n');
        if (family === 'claude' && nativeFile) appendFileSync(nativeFile, JSON.stringify({ type: 'queue-operation', operation: 'enqueue', sessionId: nativeId, content: input }) + '\n');
        if (mode === 'claude-queued' && nativeFile) {
          last = input; input = 'busy redraw, not a new operator draft';
          setTimeout(() => { input = ''; render(); appendFileSync(trace, JSON.stringify({ event: 'ready' }) + '\n'); }, 1200);
          render(); return;
        }
        last = input; input = '';
      }
    } else input += char;
  }
  render();
});
}
appendFileSync(trace, JSON.stringify({ event: 'ready', input }) + '\n');
render();
