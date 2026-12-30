// The staged pane is deliberately outside the live session registry. Only
// handle the known Codex startup gate here. No task, plan or goal approvals.
import { realpath } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { agentInputReady, pendingComposerDraft } from './agent_input_ready.js';
import { terminalTrustPrompt, terminalQuestionPrompt } from './detect_classify.js';
import { confirmTerminalChoice } from './terminal_confirm.js';

function stop(detail) {
  throw Error(detail + ' Original agent kept.');
}

function folderChoice(screen, paths) {
  const menu = terminalTrustPrompt(screen);
  if (!menu || menu.options.length !== 2 || menu.affirmative !== 0 ||
      menu.options[0].label !== 'Trust and continue' || !['Quit','Back to Agent Command Center'].includes(menu.options[1].label) ||
      menu.options.filter(o => o.selected).length !== 1) return null;
  // The shared parser extracts known choices. Reject extra or relabelled
  // rows as well, even when the two expected choices are still visible.
  if (!/^ *(?:› *)?1\. Trust and continue *\n+ *(?:› *)?2\. (?:Quit|Back to Agent Command Center)\s+enter continue · esc (?:quit|back · ⌃c quit)\s*$/m.test(screen)) return null;
  // Codex hard-wraps long paths, including inside a directory name.
  const match = screen.match(/^\s*Folder access *\n([\s\S]+?)\n\s*Trust this folder\? Codex can read, edit, and run files here,/);
  if (!match || !paths.has(match[1].split('\n').map(line=>line.trim()).join(''))) stop('Codex requested trust for an unverified folder.');
  return menu.options[0].keys;
}

export async function waitForAgentStartup({ target, cwd, autonomy, guard, readScreen, tmux, pause = sleep, now = Date.now }) {
  const paths = new Set([cwd, await realpath(cwd)]);
  let deadline = now() + 15000, confirmed = false, readyAt = null;
  let screen;
  while (now() < deadline) {
    guard();
    screen = await readScreen();
    guard();
    const menu = terminalTrustPrompt(screen);
    if (menu && !confirmed && target.tool === 'codex') {
      if (!['auto','full'].includes(autonomy))
        stop('Review and trust this workspace in Codex on the execution device before retrying.');
      const keys = folderChoice(screen, paths);
      if (!keys) stop('Could not verify the Codex folder trust menu.');
      const identify = async () => {
        const info = (await tmux('display-message','-p','-t',target.tmux,
          '#{session_name}|#{pane_id}|#{pane_pid}|#{pane_current_command}|#{pane_current_path}')).trimEnd();
        const [name, pane, pid, cmd, ...dir] = info.split('|');
        if (name !== target.tmux || !/^%\d+$/.test(pane) || !/^\d+$/.test(pid) ||
            !/^codex(?:-[\w.-]+)?$/i.test(cmd) || !paths.has(dir.join('|')))
          stop('Could not verify the new Codex terminal and workspace.');
        return { info, pane };
      };
      const owner = await identify();
      confirmed = await confirmTerminalChoice({ screen, keys, pause,
        isCurrent() { guard(); return true; },
        async readScreen() {
          const frame = await readScreen();
          return folderChoice(frame, paths) ? frame : '';
        },
        async sendKey(key) {
          if ((await identify()).info !== owner.info) stop('The new Codex terminal changed during startup.');
          // The identity lookup yields to the event loop. Check the actual
          // selection again before sending the single irreversible key.
          if (key === 'enter' && folderChoice(await readScreen(), paths)?.length !== 1)
            stop('The Codex trust selection changed before confirmation.');
          guard();
          await tmux('send-keys','-t',owner.pane, {enter:'Enter',up:'Up',down:'Down'}[key]);
        },
      });
      if (!confirmed) stop('The Codex folder trust menu changed during startup.');
      deadline = now() + 15000;
      readyAt = null;
    } else if (!menu && agentInputReady(screen) && !terminalQuestionPrompt(screen)
        && !pendingComposerDraft(screen,{requireFooter:true})) {
      readyAt ??= now();
      if (now() - readyAt >= 350) return;
    } else readyAt = null;
    await pause(200);
  }
  if (terminalTrustPrompt(screen)) stop('Workspace trust is still pending on the execution device.');
  if (/not logged in|please sign in|sign in with chatgpt/i.test(screen)) stop('Sign in to the CLI on the execution device and retry.');
  if (terminalQuestionPrompt(screen)) stop('The new CLI requires a startup choice on the execution device.');
  stop('The new terminal did not reach an idle input prompt.');
}
