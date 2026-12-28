// A bounded, on-demand inventory on the actual executor. Never run a login, an MCP server or a
// project script just to render a picker. Only project-independent CLI metadata leaves the device.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { SESSION_TOOL_PATH, TOOLS } from './session_tools.js';
import { piFlagsSupported } from './pi_adapter.js';
import { EXECUTION_NODE, migrationError } from './execution_identity.js';
import { executionNode, nodeRequest } from './execution_transport.js';

const run = promisify(execFile);
const path = SESSION_TOOL_PATH.replaceAll('$HOME', homedir()).split(':').filter(isAbsolute).join(':') + ':/bin';
const piSafety = ['--offline', '--no-approve', '--no-extensions', '--no-mcp'];
const roots = { claude: ['.claude/skills'], codex: ['.agents/skills', '.codex/skills'], pi: ['.pi/agent/skills', '.agents/skills'] };
async function readSkills(tool) {
  const names = new Set();
  for (const folder of roots[tool] || []) {
    let scanned = 0;
    const root = join(homedir(), folder);
    try {
      if (!(await lstat(root)).isDirectory() || await realpath(root) !== root) continue;
      for await (const entry of await opendir(root)) {
        if (++scanned > 120 || names.size >= 40) break;
        if (!entry.isDirectory() || !/^[a-z0-9][a-z0-9_-]{0,64}$/i.test(entry.name)) continue;
        const file = await lstat(join(root, entry.name, 'SKILL.md')).catch(() => null);
        if (file?.isFile()) names.add(entry.name);
      }
    } catch { /* No accessible skill directories on this host. */ }
  }
  return [...names].sort();
}
async function inspect(tool, args) {
  const result = await run(tool, args, { cwd: '/', timeout: 5500, maxBuffer: 160000, killSignal: 'SIGKILL',
    env: { PATH: path, NO_COLOR: '1', PI_OFFLINE: '1', DISABLE_AUTOUPDATER: '1' } });
  return result.stdout || result.stderr;
}
export async function probeAgent(id, execute = inspect, skills = readSkills) {
  if (!Object.hasOwn(TOOLS, id)) throw migrationError('Unknown coding agent.', 'agent-unknown', 400);
  const prefix = id === 'pi' ? piSafety : [];
  let version = null, state = 'unknown', flags = [], installedSkills = [];
  try {
    const output = await execute(id, [...prefix, '--version']);
    version = output.match(/\b\d+\.\d+\.\d+(?:[-+][\w.]+)?\b/)?.[0] || null;
    if (version) {
      const help = await execute(id, [...prefix, '--help']);
      const advertised = new Set(help.match(/--[a-z][a-z-]*/g));
      flags = ['--model','--effort','--thinking','--resume','--session','--session-id','--mcp-config','--permission-mode','--sandbox','--skills','--skill'].filter(f => advertised.has(f));
      state = id === 'pi' && !piFlagsSupported(help) ? 'incompatible' : 'installed';
      if (state === 'installed') installedSkills = await skills(id);
    }
  } catch (e) { if (e.code === 'ENOENT' && !version) state = 'missing'; }
  return { id, version, state, flags, skills: installedSkills };
}
let cache = null, flight = null;
export function invalidateInventory() { cache=null; }
export async function localInventory() {
  if (cache && Date.now() - cache.checkedAt < 30000) return cache;
  if (!flight) flight = Promise.all(Object.keys(TOOLS).map(id => probeAgent(id)))
    .then(agents => (cache = { device: EXECUTION_NODE, checkedAt: Date.now(), agents }))
    .finally(() => { flight = null; });
  return flight;
}
export async function deviceInventory(device) {
  if (device === EXECUTION_NODE) return localInventory();
  const data = await nodeRequest(executionNode(device), '/api/execution/studio-inventory', { timeout: 13500 });
  if (data.device !== device || !Array.isArray(data.agents)) throw migrationError('Cannot verify this device inventory.', 'inventory-mismatch', 503);
  return data;
}
export async function requireTools(device, tools) {
  const inventory = await deviceInventory(device);
  for (const id of tools) {
    const entry = inventory.agents.find(agent => agent.id === id);
    if (entry?.state !== 'installed') throw migrationError(`${TOOLS[id]?.label || 'Agent'} is not confirmed on this device. Check Agent Studio.`, 'agent-unavailable', 409);
  }
}
