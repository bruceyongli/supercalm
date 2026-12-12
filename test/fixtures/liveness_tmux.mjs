#!/usr/bin/env node
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
const args = process.argv.slice(2), stateFile = process.env.LIVENESS_STATE;
const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
const flag = name => args[args.indexOf(name) + 1];
appendFileSync(process.env.LIVENESS_TRACE, JSON.stringify(args) + '\n');
const current = state();
if (current.pause && args[0] === (current.pauseCommand || 'list-sessions')
    && (!current.pauseTarget || flag('-t') === current.pauseTarget) && !existsSync(current.pause)) {
  writeFileSync(current.pause, 'observed');
  while (state().pause) await new Promise(resolve => setTimeout(resolve, 10));
  current.pause = null;
}
if (args[0] === 'list-sessions') {
  if (current.fail) { process.stderr.write('resource temporarily unavailable'); process.exit(1); }
  process.stdout.write(current.names.join('\n'));
} else if (args[0] === 'new-session') {
  writeFileSync(stateFile, JSON.stringify({ ...current, readyAt: Date.now() + (current.delay || 0), names: [...new Set([...current.names, flag('-s')])] }));
} else if (args[0] === 'kill-session') {
  writeFileSync(stateFile, JSON.stringify({ ...current, names: current.names.filter(n => n !== flag('-t')) }));
} else if (args[0] === 'display-message') {
  process.stdout.write(current.shells?.includes(flag('-t')) ? 'zsh' : 'codex');
} else if (args[0] === 'send-keys' && current.delivery) {
  if (args.includes('-l') && args.at(-1).startsWith('\x1b[200~')) {
    if (Date.now() < current.readyAt) process.exit(1);
    current.draft = args.at(-1).slice(6, -6);
  }
  if (args.at(-1) === 'Enter' && current.draft) {
    current.accepted.push(current.draft);
    current.draft = '';
  }
  writeFileSync(stateFile, JSON.stringify(current));
} else if (args[0] === 'capture-pane' && current.delivery) {
  process.stdout.write(Date.now() < current.readyAt ? current.startupScreen || 'Loading session…' : '› ' + (current.draft || 'Ask Codex to do anything') + '\n  gpt-6.3-astra xhigh');
} else if (args[0] === 'capture-pane') {
  process.stdout.write('› Explain this codebase');
}
