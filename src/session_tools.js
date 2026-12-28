// Session launchers extend the built-in tools without changing boot configuration or updater targets.
import { join } from 'node:path';
import { DATA_DIR, TOOL_PATH, TOOLS as builtins } from './config.js';
import { EXECUTION_NODE } from './execution_identity.js';
import { piArgv, piEfforts } from './pi_adapter.js';

// Only coding sessions and their capability probes use the private fallback.
// Preserve the order of configured tools and the worker's own managed PATH.
export const CONTROLLER_AGENT_BIN = join(DATA_DIR, 'agent-tools/bin');
export const SESSION_TOOL_PATH = EXECUTION_NODE === 'local' && /^\/[\w./ -]+$/.test(CONTROLLER_AGENT_BIN)
  ? TOOL_PATH + ':' + CONTROLLER_AGENT_BIN : TOOL_PATH;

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
