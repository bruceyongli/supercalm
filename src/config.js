import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { piArgv, piEfforts } from './pi_adapter.js';
import { codexProviderArgs, defaultToolModel, isNativeModel, modelDisplayLabel, modelSupportsFast, toolEnv, toolModels } from './model_catalog.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(__dirname, '..');

// Load a gitignored local env file (data/aios.env, or AIOS_ENV_FILE) into process.env BEFORE anything
// reads config. This keeps machine-specific values — device IPs, your tailnet host, keys — OUT of the
// repo while the code ships generic defaults. Simple KEY=VALUE lines (# comments ok); a value already in
// the real environment always wins, so it never overrides an explicit export.
(() => {
  const envFile = process.env.AIOS_ENV_FILE || join(ROOT, 'data', 'aios.env');
  try {
    for (const raw of readFileSync(envFile, 'utf8').split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq < 1) continue;
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (k && process.env[k] === undefined) process.env[k] = v;
    }
  } catch { /* no local env file — use built-in defaults */ }
})();

// Single source of truth for the release version: package.json. Everything else (the /api/version
// endpoint, /healthz, /api/state, the bottom-left new-version toast) derives from this at runtime —
// nothing else hardcodes the version. `bin/version` (run by `bin/deploy`) is the ONLY thing that
// edits it. Read once at boot; never let a bad/missing package.json crash the daemon (resilience).
export const VERSION = (() => {
  try { return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version || 'dev'; }
  catch { return 'dev'; }
})();

export const PORT = Number(process.env.AIOS_PORT || 8793);
export const HOST = process.env.AIOS_HOST || '127.0.0.1';

export const DATA_DIR = process.env.AIOS_DATA || join(ROOT, 'data');
export const LOG_DIR = join(DATA_DIR, 'logs');
export const DB_PATH = join(DATA_DIR, 'aios.db');
export const WEB_DIR = join(ROOT, 'web');

// Release channel of the CURRENTLY-RUNNING version, for the new-version toast's channel filter. A release
// is 'stable' only if bin/release blessed THIS exact version (it writes data/release_channel.json); routine
// bin/deploy every-releases leave it 'every'. Read once at boot (every deploy restarts the server). Future:
// the auto-deploy health system can promote a soaked-green release to 'stable' by writing the same marker.
// Falls back to 'every' on any missing/mismatched/unreadable marker (so a stable-only user is never starved
// by a bad file — worst case they see a routine-release toast).
export const RELEASE_CHANNEL = (() => {
  try {
    const m = JSON.parse(readFileSync(join(DATA_DIR, 'release_channel.json'), 'utf8'));
    return m && m.version === VERSION && m.channel === 'stable' ? 'stable' : 'every';
  } catch { return 'every'; }
})();

// LIVE channel (cached ~5s), so an autonomous deploy that soaks GREEN can promote ITSELF to 'stable' by
// writing the marker WITHOUT a second restart — the boot constant above can't reflect a marker written after
// boot. /api/version serves this. Same fallback: 'every' on any missing/mismatched/unreadable marker.
let _chan = { at: 0, val: RELEASE_CHANNEL };
export function releaseChannel() {
  const t = Date.now();
  if (t - _chan.at < 5000) return _chan.val;
  let val = 'every';
  try {
    const m = JSON.parse(readFileSync(join(DATA_DIR, 'release_channel.json'), 'utf8'));
    if (m && m.version === VERSION && m.channel === 'stable') val = 'stable';
  } catch { /* every */ }
  _chan = { at: t, val };
  return val;
}

// The exact git commit the running server was built from — served at /healthz + /api/version so an
// autonomous deploy can PROVE "the server is now serving exactly the candidate SHA" (build provenance,
// step 1 of docs/specs/autonomous-deploy-plan.md). Resolved once at boot via a bounded git call; null if
// not a git checkout / git unavailable (never blocks boot).
export const COMMIT_SHA = (() => {
  try { return execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; }
  catch { return null; }
})();

// A unique id per PROCESS start. The autonomous-deploy health check confirms a real restart by seeing a NEW
// boot_id at /healthz (a config change that didn't restart the process keeps the old one), and boot recovery
// stamps it as the new fence owner. Random + time-based; changes on every boot.
export const BOOT_ID = `boot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

// Resolve a system binary to an ABSOLUTE path (Supercalm may run under launchd/systemd with a minimal
// PATH where a bare name won't resolve). Checks the common install locations across macOS-ARM (homebrew),
// macOS-Intel/Linux (/usr/local, /usr/bin), then falls back to the bare name for a PATH lookup at exec
// time. AIOS_TMUX / AIOS_FFMPEG override this for anything unusual — see docs/CONFIGURATION.md.
function resolveBin(name, extra = []) {
  for (const p of [...extra, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`, `/bin/${name}`]) {
    try { if (existsSync(p)) return p; } catch { /* keep looking */ }
  }
  return name; // let the shell resolve it on PATH
}
export const TMUX = process.env.AIOS_TMUX || resolveBin('tmux');
// ffmpeg normalizes browser audio (webm/mp4) into WAV that Spark's libsndfile accepts.
export const FFMPEG = process.env.AIOS_FFMPEG || resolveBin('ffmpeg');
// Prepended to the tool launch line inside tmux so claude/codex/agy resolve regardless of the login
// shell's rc. Covers homebrew (ARM/Intel) + system dirs + the common per-user bin. $HOME is expanded by
// the pane shell.
export const TOOL_PATH = process.env.AIOS_TOOL_PATH || '/opt/homebrew/bin:/usr/local/bin:/usr/bin:$HOME/.local/bin';

// URL the CLI hooks use to reach Supercalm (loopback on host).
export const SELF_URL = process.env.AIOS_SELF_URL || `http://127.0.0.1:${PORT}`;

// Optional Spark dictation/TTS device (voice features). MagicDNS often doesn't resolve on the server, so
// we connect by IP and override SNI + Host so the device's Tailscale-Serve TLS cert + vhost routing match.
// Set SPARK_IP + SPARK_HOST (in data/aios.env or the environment) to your device; unset = voice disabled.
export const SPARK = {
  ip: process.env.SPARK_IP || '',
  host: process.env.SPARK_HOST || '',
  port: Number(process.env.SPARK_PORT || 443),
};

// Per-session launch defaults (overridable in the New-Session UI / API).
export const DEFAULT_AUTONOMY = process.env.AIOS_AUTONOMY || 'full'; // ask | auto | full
export const AUTONOMY_LEVELS = ['ask', 'auto', 'full'];

// Per-session "orchestration" (claude only). ultracode/workflow are NOT claude CLI flags — they're
// keyword/standing-mode behaviors of the agent harness. We apply them with the real, confirmed
// `--append-system-prompt` flag (survives resume since it's rebuilt from the stored row, like
// --effort/--model) and, on first launch, also seed the literal "ultracode" keyword into the task.
export const ORCHESTRATION_LEVELS = ['off', 'workflow', 'ultracode'];
// Tool default models are LIVE: they follow the scanned catalog (model_scan.js rescans the fleet),
// so a newly-released flagship becomes the default for fresh sessions without a code change. An
// env pin (AIOS_CODEX_MODEL / AIOS_CLAUDE_MODEL / AIOS_AGY_MODEL) wins; the literal fallbacks only
// matter if the catalog somehow yields nothing. Must stay lazy — the first scan lands after boot.
const codexDefaultModel = () => process.env.AIOS_CODEX_MODEL || defaultToolModel('codex') || 'gpt-5.5';
const toolModelLabel = (tool, id) => {
  const m = toolModels(tool).find((x) => x.id === id);
  return m?.modelLabel || m?.label || modelDisplayLabel(id) || String(id || '');
};
const ORCH_PROMPT = {
  workflow:
    'Orchestration preference: when a task genuinely benefits from multi-agent work — broad search/fan-out, parallel review across dimensions, a large migration, or independent/adversarial verification — author and run a dynamic workflow (spawn subagents) instead of doing everything in one context. For simple or conversational turns, just work directly.',
  ultracode:
    'Ultracode mode (standing): default to authoring and running a multi-agent workflow for every substantial task — fan out subagents for breadth, and adversarially verify findings before committing to them. Be maximally thorough and exhaustive; token cost is not a constraint. Work solo only on trivial or conversational turns.',
};

// Tools Supercalm can launch. `argv(task, {effort, autonomy, model, resume})` returns the raw argv
// (no shell quoting); sessions.js shell-quotes + prefixes env when sending into tmux.
// Effort levels + default are per-tool (claude tops out at "max", codex at "xhigh").
// resume=true continues the tool's most recent conversation in the project dir.
// claude SESSION auth is resolved per-launch in authmode.js (auto-detect): external proxy
// fleet if reachable, else Supercalm's own dashboard login via the local shim, else the CLI's own
// ~/.claude login — one auth to manage, no ~8h token-expiry surprises, portable across machines
// with or without the proxy. AIOS_CLAUDE_BASE_URL pins a URL; '' forces the CLI login.

export const TOOLS = {
  claude: {
    label: 'Claude Code',
    color: '#d08770',
    get model() { return process.env.AIOS_CLAUDE_MODEL || defaultToolModel('claude') || 'opus'; },
    get modelLabel() { return toolModelLabel('claude', this.model); },
    // getter: the catalog is live (model_scan.js rescans the proxy fleet), so each
    // /api/state read sees newly-discovered models without a restart
    get models() { return toolModels('claude'); },
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'max',
    orchestrations: ORCHESTRATION_LEVELS, // off | workflow | ultracode
    defaultOrchestration: 'off',
    // live (no-restart) setters; anything not here is applied by relaunch-continuing-conversation
    live: { effort: (v) => `/effort ${v}` },
    argv: (task, { effort, autonomy, model, resume, orchestration, settingsPath, appendPrompt, mcpConfigPath } = {}) => {
      const a = ['claude'];
      if (resume) a.push('--continue');
      if (model) a.push('--model', model);
      if (effort && (!model || isNativeModel('claude', model))) a.push('--effort', effort);
      if (autonomy === 'full') a.push('--dangerously-skip-permissions');
      else if (autonomy === 'auto') a.push('--permission-mode', 'acceptEdits');
      // Supercalm-managed hooks (lifecycle + optional git-guardrails), scoped to this launch only. Caller
      // passes a path only when the flag + preconditions are satisfied (else launch is unchanged).
      if (settingsPath) a.push('--settings', settingsPath);
      // ONE --append-system-prompt combining orchestration directive + project context (avoids
      // multiple-flag ambiguity). appendPrompt is the data-wrapped CONTEXT block, gated by contextInject.
      const sys = [orchestration && ORCH_PROMPT[orchestration], appendPrompt].filter(Boolean).join('\n\n');
      if (sys) a.push('--append-system-prompt', sys);
      // seed the literal keyword on a fresh launch (the harness's recognized trigger; resume has no task)
      if (task && !resume && orchestration === 'ultracode') task = 'ultracode\n\n' + task;
      if (task) a.push(task);
      // --mcp-config is VARIADIC (`<configs...>`): keep it LAST so it consumes only its own value and
      // never swallows the trailing task positional (else claude treats the task as a 2nd config file).
      if (mcpConfigPath) a.push('--mcp-config', mcpConfigPath);
      return a;
    },
  },
  codex: {
    label: 'Codex',
    color: '#88c0d0',
    get model() { return codexDefaultModel(); },
    get modelLabel() { return toolModelLabel('codex', this.model); },
    get models() { return toolModels('codex'); },
    efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'xhigh',
    orchestrations: [], // ultracode/workflow are claude-only -> no-op for codex
    defaultOrchestration: null,
    fastMode: true,
    live: { fast_mode: () => '/fast' }, // Codex exposes fast inference as an interactive slash toggle.
    env: ({ model, viaProxy } = {}) => toolEnv('codex', model, viaProxy),
    argv: (task, { effort, autonomy, model, resume, resumeId, fastMode, notifyArg, appendPrompt, mcpUrl, viaProxy, nativeCwd, studio } = {}) => {
      const a = resume ? ['codex', 'resume', resumeId || '--last'] : ['codex'];
      if (nativeCwd) a.push('--cd', nativeCwd);
      // viaProxy forces the proxy bridge even for native gpt-5.x (then an explicit model is required so the
      // bridge knows what to route). Foreign models bridge regardless.
      const m = model || (viaProxy ? codexDefaultModel() : null);
      if (m) a.push(...codexProviderArgs(m, viaProxy));
      if (m) a.push('-c', `model=${m}`);
      if (effort) a.push('-c', `model_reasoning_effort=${effort}`);
      if (fastMode && modelSupportsFast(model || codexDefaultModel())) a.push('-c', 'service_tier=fast');
      // Supercalm notify program (turn-complete reporting), scoped to this launch. Gated + precondition-checked
      // by the caller (codexNotify flag); null when not ready, leaving the launch unchanged.
      if (notifyArg) a.push('-c', notifyArg);
      // Supercalm wiki MCP server (read-only project knowledge) as a streamable-HTTP MCP server.
      if (mcpUrl) a.push('-c', `mcp_servers.aios_wiki.url="${mcpUrl}"`);
      // Full means FULL — no approvals AND no filesystem sandbox, worktree or not (operator
      // directive 2026-08-11). The old isolated→workspace-write downgrade made codex start its own
      // seatbelt, which macOS refuses to nest under any outer profile (`sandbox_apply: Operation
      // not permitted`) — every isolated full session died on its first command. `auto` remains
      // the no-approval, workspace-confined tier; worktree escape risk for `full` is handled by
      // supervision + the AIOS_NO_DEPLOY interlock, not a write jail.
      if (resume) {
        // the resume subcommand takes autonomy via -c overrides (the launch flags differ there)
        if (autonomy === 'full') a.push('-c', 'approval_policy=never', '-c', 'sandbox_mode=danger-full-access');
        else if (autonomy === 'auto') a.push('-c', 'approval_policy=never', '-c', 'sandbox_mode=workspace-write');
      } else {
        if (autonomy === 'full') a.push('--dangerously-bypass-approvals-and-sandbox');
        else if (autonomy === 'auto') a.push('-a', 'never', '-s', 'workspace-write');
      }
      // Parallel work requests an explicit approval policy; don't inherit an unattended CLI profile.
      if (studio && autonomy === 'ask') a.push('-c', 'approval_policy=on-request', '-c', 'sandbox_mode=workspace-write');
      // codex has no --append-system-prompt; on a fresh launch, prefix the data-wrapped project context
      // to the task as a clearly-delimited preamble (resume has no task to prefix).
      if (appendPrompt && task && !resume) task = `${appendPrompt}\n\n---\n\n${task}`;
      if (task) a.push(task);
      return a;
    },
  },
  pi: {
    label: 'Pi', color: '#70d6b0',
    get model() { return process.env.AIOS_PI_MODEL || null; },
    get modelLabel() { return this.model || 'Pi default'; },
    get models() { return this.model ? [{ id: this.model, label: this.model }] : []; },
    efforts: piEfforts, defaultEffort: 'medium', autonomies: ['full'],
    orchestrations: [], defaultOrchestration: null, live: {}, argv: piArgv,
  },
  agy: {
    label: 'Antigravity',
    color: '#b48ead',
    get model() { return process.env.AIOS_AGY_MODEL || defaultToolModel('agy') || 'gemini-pro-agent'; },
    get modelLabel() { return toolModelLabel('agy', this.model); },
    get models() { return toolModels('agy'); },
    efforts: [], // agy exposes no effort flag
    defaultEffort: null,
    orchestrations: [], // claude-only -> no-op for agy
    defaultOrchestration: null,
    live: {},
    argv: (task, { autonomy, model, resume } = {}) => {
      const a = ['agy'];
      if (resume) a.push('--continue');
      if (model) a.push('--model', model);
      if (autonomy === 'full' || autonomy === 'auto') a.push('--dangerously-skip-permissions');
      if (task) a.push('-i', task); // -i = prompt-interactive
      return a;
    },
  },
};

export const TOOL_IDS = Object.keys(TOOLS);
