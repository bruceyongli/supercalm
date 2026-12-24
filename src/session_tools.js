// Session launchers extend the built-in tools without changing boot configuration or updater targets.
import { TOOLS as builtins } from './config.js';
import { piArgv, piEfforts } from './pi_adapter.js';

const codex = Object.create(builtins.codex);
codex.argv = (task, options = {}) => {
  const args = builtins.codex.argv(task, options);
  if (options.studio && options.autonomy === 'ask') {
    // Keep the task last, also on resume. Never inherit an unattended CLI profile for Studio.
    args.splice(args.length - (task ? 1 : 0), 0, '-c', 'approval_policy=on-request', '-c', 'sandbox_mode=workspace-write');
  }
  return args;
};

export const TOOLS = {
  ...builtins,
  codex,
  pi: {
    label: 'Pi', color: '#70d6b0',
    get model() { return process.env.AIOS_PI_MODEL || null; },
    get modelLabel() { return this.model || 'Pi default'; },
    get models() { return this.model ? [{ id: this.model, label: this.model }] : []; },
    efforts: piEfforts, defaultEffort: 'medium', autonomies: ['full'],
    orchestrations: [], defaultOrchestration: null, live: {}, argv: piArgv,
  },
};
export const TOOL_IDS = Object.keys(TOOLS);
