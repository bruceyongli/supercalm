import { agentInputReady } from './agent_input_ready.js';
import { stripAnsi } from './util.js';
import { claudeTerminalFrame, claudeBackgroundWork, claudeHasBackgroundWork, getClaudeLifecycle } from './claude_lifecycle.js';
import { detectProviderIssue, providerIssueMessage, providerIssueFromError } from './provider_status.js';
import { codexUpdatePrompt } from './codex_update_prompt.js';

// PURE terminal-pattern classifier — no store/sessions/server imports, so it is unit-testable without
// booting the service. The poll-loop wiring (setClassifier) lives in detect.js, which re-exports this.
//
// Two-layer "waiting for input" detection:
//   1) typed Claude lifecycle / existing Codex notify overrides — set by hooks.js
//   2) idle + terminal-pattern heuristics (universal; the only signal for agy)
// classify() returns { status, question }.

const IDLE_WAIT_MS = Number(process.env.AIOS_IDLE_WAIT || 4500);
const HOOK_TTL_MS = Number(process.env.AIOS_HOOK_TTL || 9000);

// hook overrides set by hooks.js: sessionId -> { status, question, ts }
const hookState = new Map();
export function setHookState(id, status, question = null, extra = {}) {
  hookState.set(id, { status, question, ts: Date.now(), ...extra });
}
export function clearHookState(id) {
  hookState.delete(id);
}

// The agent is actively processing (do NOT mark waiting even if the screen is static).
// Kept specific so prose like "Working with untrusted contents…" does NOT match — the
// common active case is already caught by output changing (low idle) regardless.
const WORKING_RX = [
  /esc(ape)? to interrupt/i,
  /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷◐◓◑◒]/, // braille/circle spinners
  /\b(thinking|generating|working|running|searching|reading|editing|applying|planning|compacting|summarizing|loading)\b\s*…/i, // "Working…"
];
// NB: codex's live elapsed timer ("(12s · Esc to interrupt)") is intentionally NOT a WORKING_RX pattern.
// As a static regex, `/\(\s*\d+\s*s\b/` matched ANY parenthetical "(<n>s" the agent merely PRINTED — a
// session analysing this very detector had "(9s TTL) …" in its own transcript and stuck at `working` for
// minutes while idle (operator report, s_f54892ae6d, 2026-07-12). Per this block's own rule above, a real
// timer TICKS, so a genuinely-working pane changes every second → idleMs stays < IDLE_WAIT_MS and the
// step-4 default already returns `working`. A live timer is thus caught by "output changing (low idle)"; a
// stale "(<n>s" on a long-idle pane is prose, not work, and must fall through to waiting. (esc-to-interrupt
// and the spinner glyph stay: they appear ONLY while an agent is live, even on a stabilized-static pane.)

// Background work is LIVE: the agent's footer reports one or more background terminals still running
// ("· 2 background terminals running · /ps to view"). This is ongoing work even when the FOREGROUND
// composer is idle, so the session must read as `working`, not settle to `waiting` and wrongly enter
// the needs-you queue (operator report). Deliberately NARROW: it must NOT match the always-present
// "ctrl+b to run in background" hint, nor the Bash tool-result line "Command running in background
// with ID …" (there "running" precedes "background").
//
// The hold is BOUNDED by BG_HOLD_MS of total pane stillness. The original "the footer clears when
// the bg process exits, so this is self-limiting" assumption is FALSE: an agent that finishes and
// deliberately leaves dev servers running ("No active task remains; awaiting the operator" + "5
// background terminals running") keeps the footer up forever, and the unbounded rule pinned that
// session `working` for ~20h — never surfacing in the needs-you queue, never getting supervisor
// stop-reviews (incident s_8ea0dbf260, 2026-07-12). After BG_HOLD_MS with no pane change the idle
// fall-through applies; the →waiting summarizer (which hides `working`-category false positives)
// is the second-layer filter for a genuinely-busy quiet session, so long silent bg work still does
// not spam the operator.
const BACKGROUND_RX = /\b\d+\s+background\s+(?:terminal|process|task|shell|bash|command)s?\s+running\b|\/ps\s+to\s+view\b/i;
const BG_HOLD_MS = Number(process.env.AIOS_BG_HOLD_MS || 10 * 60_000);

// The agent is explicitly blocked on a decision (approval / confirmation / menu).
const PROMPT_RX = [
  /do you want to (proceed|continue|allow)/i,
  /do you trust/i,
  /press enter to continue/i,
  /\(y\/n\)/i,
  /\[y\/n\]/i,
  /\by\/n\b/i,
  /❯?\s*1\.\s*(yes|allow|approve|proceed)/i,
  /\ballow\b[^?\n]{0,40}\?/i,
  /\bapprove\b/i,
  /waiting for (your )?(input|response|confirmation|approval)/i,
  /\bconfirm\b[^?\n]{0,30}\?/i,
];

// The session can't reach the model because its auth/token expired (claude OAuth, codex login,
// etc.). A relaunch (continuing the conversation) reloads the refreshed credentials and fixes it.
const AUTH_RX = /please run [`'"]*\/?(login|codex login)|please sign in|launch the cli without arguments to sign in|you are (currently )?not signed in|not logged into antigravity|invalid authentication credentials|api error:\s*401|authentication_error|oauth token (has )?expired|your (access|auth) token (has )?expired|session (has )?expired,?\s*please (re-?)?login/i;
// A login just completed in this pane -> signal Supercalm to refresh the provider's other stuck sessions.
const LOGIN_OK_RX = /login success|logged in success|successfully (logged in|authenticated)|authentication success|you('re| are) now logged in/i;
// A healthy agent-output line (claude's ⏺ response bullet / ⎿ tool-result). If one of these is more
// recent than any auth error in the tail, the model is currently reachable — the 401s above it are
// replayed `--continue` history, NOT a live failure. (AUTH_RX is tested first each iteration, so a
// "⏺ …API Error: 401" line never counts as healthy.)
const HEALTHY_RX = /^[⏺⎿]/;

// Tool chrome lines to ignore when extracting the question shown to the user.
const CHROME_RX =
  /^(>_ |model:|directory:|tip:|learn more:|to continue this session|token usage|gpt-[\d.]|claude-|antigravity|\? for shortcuts|\/\w+ to|esc |⏎|ctrl\b|press )/i;
// codex/claude rotating composer placeholders (template markers) — noise, not real questions.
const PLACEHOLDER_RX = /\{[a-z_]+\}|@filename|@dir\b/i;
const BORDERS = /[│╭╮╰╯─━┃┏┓┗┛▌▐•·]/g;

function lines(text) {
  return text
    .split('\n')
    .map((l) => l.replace(BORDERS, ' ').replace(/^\s*[›>⏎]+\s*/, '').replace(/\s+$/, '').trim())
    .filter(Boolean);
}
function meaningfulTail(text, n) {
  return lines(text)
    .filter((l) => l.length > 1 && !CHROME_RX.test(l) && !PLACEHOLDER_RX.test(l))
    .slice(-n);
}

const TRUST_PROMPT_RX = /do you trust|trust (?:this folder|the (?:files|contents|folder))|one you trust/i;

// Claude changed its first-run trust screen so the highlighted default is now "No, exit". Blindly
// pressing Enter (the old behaviour) exits the CLI with code 0, which looks like a clean process exit
// even though the project task never started. Parse the visible choices and their ACTUAL highlight so
// autonomous sessions select the affirmative choice, while Story can render the same prompt/options.
// Fail closed when the menu shape is unknown: the normal prompt detector then asks the operator.
export function terminalTrustPrompt(text) {
  const screen = stripAnsi(String(text || '')).replace(/\r/g, '');
  const raw = screen.split('\n');
  if (!TRUST_PROMPT_RX.test(screen.replace(/\s+/g, ' '))) return null;
  let promptAt = -1;
  for (let i = raw.length - 1; i >= 0; i--) {
    // Prefer the actual interrogative. Choice labels also contain "trust this folder" and must not
    // become the block start (doing so loses the highlighted option immediately above them).
    const possiblePrompt = raw.slice(i, i + 5).join(' ');
    if (TRUST_PROMPT_RX.test(possiblePrompt) && (/\?/.test(possiblePrompt) || /quick safety check/i.test(raw[i]))) { promptAt = i; break; }
  }
  if (promptAt < 0) {
    for (let i = raw.length - 1; i >= 0; i--) {
      if (TRUST_PROMPT_RX.test(raw[i]) && !/^\s*(?:[❯›>]\s*)?(?:\d+[.)]\s*)?(?:yes|no)\b/i.test(raw[i])) { promptAt = i; break; }
    }
  }
  if (promptAt < 0) return null;

  const clean = (line) => line.replace(BORDERS, ' ').replace(/\s+$/, '').trim();
  const end = Math.min(raw.length, promptAt + 24);
  const options = [];
  let footerAt = -1;
  for (let i = promptAt; i < end; i++) {
    if (/Enter to (?:confirm|select)|press enter to continue|^\s*enter continue\s*·\s*esc (?:quit|back\s*·\s*⌃c quit)\s*$/i.test(raw[i])) { footerAt = i; break; }
    const m = clean(raw[i]).match(/^([❯›>])?\s*(?:\d+[.)]\s*)?((?:Yes\b.*\btrust\b.*)|(?:No\b.*\bexit\b.*)|Trust and continue|Quit|Back to Agent Command Center)$/i);
    if (m) options.push({ line: i, label: m[2].replace(/\s+/g, ' ').trim(), selected: !!m[1] });
  }
  // The footer must be the final visible UI. A report can quote this entire menu above its live
  // composer; matching that quote would type navigation keys into an unrelated session (the same
  // failure class as the historical quoted feedback-survey incident).
  if (!options.length || footerAt < 0 || raw.slice(footerAt + 1).map(clean).some(Boolean)) return null;
  if (/esc back/i.test(raw[footerAt]) && (options.length !== 2 || options[0].label !== 'Trust and continue'
      || options[1].label !== 'Back to Agent Command Center')) return null;
  const selected = options.findIndex((option) => option.selected);
  const affirmative = options.findIndex((option) => /^trust and continue$/i.test(option.label) || /^yes\b/i.test(option.label) && /\btrust\b/i.test(option.label));

  const firstOptionLine = Math.min(...options.map((option) => option.line));
  const question = raw.slice(promptAt, firstOptionLine).map(clean).filter(Boolean).join('\n').trim();
  return {
    question: question || 'Do you trust this project folder?',
    options: options.map((option, index) => {
      const distance = selected < 0 ? null : index - selected;
      const keys = distance == null ? null : [
        ...Array.from({ length: Math.abs(distance) }, () => distance > 0 ? 'down' : 'up'),
        'enter',
      ];
      return { label: option.label, selected: option.selected, keys };
    }),
    affirmative,
    footer: footerAt >= 0 ? clean(raw[footerAt]) : '',
  };
}

export function trustConfirmKeys(text) {
  const prompt = terminalTrustPrompt(text);
  if (!prompt || prompt.affirmative < 0) return null;
  return prompt.options[prompt.affirmative]?.keys || null;
}

// Structured projection for terminal-native questions that never appear as AskUserQuestion calls in
// the model transcript. Story uses this to mirror the prompt and offer controls that operate the same
// live selector. The parser stays deliberately narrow: an uncertain screen falls back to a text reply,
// never speculative keys.
export function terminalQuestionPrompt(text) {
  const update = codexUpdatePrompt(text);
  if (update) return update;
  const trust = terminalTrustPrompt(text);
  if (trust) return trust;

  const raw = stripAnsi(String(text || '')).replace(/\r/g, '').trimEnd().split('\n').slice(-32);
  const clean = (line) => line.replace(BORDERS, ' ').replace(/\s+$/, '').trim();

  // Claude 2.1.316 removed numbers from its first-use bypass disclaimer. Keep
  // this narrowly tied to the literal warning, exact choices and final footer;
  // a quoted disclaimer above a live composer must remain inert.
  const warningAt = raw.findLastIndex(line => /^\s*WARNING: Claude Code running in Bypass Permissions mode\s*$/.test(line));
  const warningFooter = raw.findLastIndex(line => /^\s*Enter to confirm\s*·\s*Esc to cancel\s*$/i.test(line));
  if (warningAt >= 0 && warningFooter > warningAt && !raw.slice(warningFooter + 1).map(clean).some(Boolean)) {
    const choices = raw.slice(warningAt + 1, warningFooter).map(clean)
      .map(line => line.match(/^([❯›>])?\s*(?:\d+[.)]\s*)?(No, exit|Yes, I accept)$/)).filter(Boolean);
    const selected = choices.findIndex(choice => choice[1]);
    if (choices.length === 2 && new Set(choices.map(choice => choice[2])).size === 2 && selected >= 0) {
      return { question: raw.slice(warningAt, warningFooter).map(clean)
        .filter(line => line && !/^(?:[❯›>]\s*)?(?:\d+[.)]\s*)?(?:No, exit|Yes, I accept)$/.test(line)).join('\n'),
        options: choices.map((choice,index) => ({label:choice[2],selected:index===selected,
          keys:[...Array.from({length:Math.abs(index-selected)},()=>index>selected?'down':'up'),'enter']})) };
    }
  }

  // Conventional shell confirmation.
  for (let i = raw.length - 1; i >= 0; i--) {
    if (!/(?:\(y\s*\/\s*n\)|\[y\s*\/\s*n\]|\by\s*\/\s*n\b)/i.test(raw[i])) continue;
    if (raw.slice(i + 1).map(clean).some(Boolean)) continue;
    return {
      question: clean(raw[i]),
      options: [
        { label: 'Yes', selected: false, keys: ['y', 'enter'] },
        { label: 'No', selected: false, keys: ['n', 'enter'] },
      ],
    };
  }

  // Arrow-key numbered selector. Require both a footer and at least two numbered choices so prose or
  // a report quoting "1. ..." cannot become an actionable UI.
  const footerAt = raw.findLastIndex((line) => /Enter to (?:confirm|select)/i.test(line));
  if (footerAt >= 0 && !raw.slice(footerAt + 1).map(clean).some(Boolean)) {
    const candidates = [];
    for (let i = Math.max(0, footerAt - 16); i < footerAt; i++) {
      const m = clean(raw[i]).match(/^([❯›>])?\s*(\d+)[.)]\s+(.+)$/);
      if (m) candidates.push({ line: i, number: m[2], label: m[3].trim(), selected: !!m[1] });
    }
    if (candidates.length >= 2 && candidates.some((choice) => choice.selected)) {
      const selected = candidates.findIndex((choice) => choice.selected);
      const questionLines = raw.slice(Math.max(0, candidates[0].line - 6), candidates[0].line).map(clean).filter(Boolean);
      const lastQuestion = questionLines.findLastIndex((line) => /\?|:$/.test(line));
      const question = questionLines.slice(lastQuestion >= 0 ? lastQuestion : -1).join('\n').trim();
      return {
        question: question || 'Choose an option to continue.',
        options: candidates.map((choice, index) => {
          const distance = index - selected;
          return {
            label: choice.label,
            key: choice.number,
            selected: choice.selected,
            keys: [
              ...Array.from({ length: Math.abs(distance) }, () => distance > 0 ? 'down' : 'up'),
              'enter',
            ],
          };
        }),
      };
    }
  }

  // A terminal pause with one unambiguous action.
  for (let i = raw.length - 1; i >= 0; i--) {
    if (!/press enter to continue/i.test(raw[i])) continue;
    if (raw.slice(i + 1).map(clean).some(Boolean)) continue;
    return { question: clean(raw[i]), options: [{ label: 'Continue', selected: true, keys: ['enter'] }] };
  }
  return null;
}

function questionFrom(text, claude = false) {
  const terminal = terminalQuestionPrompt(text);
  if (terminal) return [terminal.question, ...terminal.options.map((option) => option.label)].join('\n').slice(0, 2000);
  // The composer is UNSENT operator text, never an agent question. Its footer and turn-end timer
  // also have no attention value. Claude's new footer can otherwise become the entire Needs You card.
  const frame = claude ? claudeTerminalFrame(text) : null;
  const tail = claude ? meaningfulTail(frame?.body ?? text, 8)
    .filter(line => !/^[✻✢✽✶✳✼*─━]*\s*[A-Z][a-z]+ for \d/.test(line)).slice(-5)
    : meaningfulTail(text, 5);
  const q = tail.join('\n').slice(0, 500).trim();
  return q || 'Waiting for your input';
}

// claude's session-feedback survey ("● How is Claude doing this session? … 0: Dismiss") — used ONLY by
// sendText()'s pre-dismiss, where a false match self-heals (the '0' is C-u'd away before the real text
// is typed). It must NEVER be an ambient CONFIRM_RULES gate: gates key the pane on mere screen text, so
// a session that merely DISPLAYS the survey wording — a report quoting it, a captured screen pasted into
// a transcript — gets keys typed into it. The session that shipped that gate received 258 stray '0's
// from its own quoted text (2026-07-13). Ambient auto-keying is reserved for prompts whose wording
// cannot plausibly appear as displayed content (trust/bypass screens).
export const CLAUDE_SURVEY_RX = /How is Claude doing this session\?[\s\S]{0,200}0:\s*Dismiss/i;

// Multi-question AskUserQuestion: after the LAST answer the TUI parks on a final "✔ Submit" step —
// nothing is delivered until it's confirmed. True only on the exact all-answered shape: the tab bar
// shows answered marks (☒/✔), NO pending ☐ tab, a Submit tab, and the selection footer is still up.
// sendText() confirms it with one Enter after answering via a menu (operator report 2026-07-17,
// s_07814eddc4: answers picked through AIOS sat "waiting on the submit confirm step" while the
// story claimed the session resumed). Codex menus have no tab bar → never matches (no-op).
export function askSubmitStepPending(screen) {
  const tail = stripAnsi(String(screen || '')).split('\n').slice(-16).join('\n');
  return /Enter to select/.test(tail) && /Submit/.test(tail) && /[☒✔]/.test(tail) && !/☐/.test(tail);
}

// Legacy rules retained for other CLIs: this update changes only Claude's gate handling.
// Keys are tmux key names; the bypass warning defaults to "No" so it needs Down first.
const CONFIRM_RULES = [
  // claude ExitPlanMode: "Claude has written up a plan and is ready to execute. Would you like to proceed?
  // ❯1. Yes, and bypass permissions  2. Yes, manually approve edits  3. Tell Claude what to change". Claude
  // now ALWAYS shows this after planning, even when the session launched with --dangerously-skip-permissions.
  // For an autonomous session the operator already granted permission at launch, so accept option 1 (the
  // highlighted default → Enter) and keep moving — option 2 would stall the agent on every edit.
  { rx: /written up a plan and is ready to execute/i, keys: ['enter'] },
  { rx: /bypass permissions mode/i, keys: ['down', 'enter'] }, // claude: select "2. Yes, I accept"
  // claude legacy API-key proxy path: "Detected a custom API key … Do you want to use this
  // API key? 1. Yes  ❯2. No". Pick "1. Yes" (Up + Enter).
  { rx: /detected a custom api key|do you want to use this api key/i, keys: ['up', 'enter'] },
];
function autoConfirmKeys(text, autonomy, claude) {
  const trust = trustConfirmKeys(text);
  if (trust) return trust;
  if (!claude) {
    for (const r of CONFIRM_RULES) if (r.rx.test(text)) return r.keys;
    return null;
  }
  const prompt = terminalQuestionPrompt(text);
  if (!prompt) return null; // never act on a gate quoted in a report above the live composer
  const body = prompt.question;
  if (/written up a plan and is ready to execute/i.test(body)) {
    // Preserve conversation context and the launch permission tier; never silently upgrade auto to
    // bypass permissions, or choose the newer "clear context" option because it happens to be first.
    return prompt.options.find(option => /^yes\b/i.test(option.label) && !/clear context/i.test(option.label)
      && (autonomy === 'full' ? /bypass permissions/i.test(option.label) : !/bypass permissions/i.test(option.label)))?.keys || null;
  }
  if (/bypass permissions mode/i.test(body) && autonomy !== 'full') return null;
  if (/bypass permissions mode|detected a custom api key|do you want to use this api key/i.test(body)) {
    return prompt.options.find(option => /^yes\b/i.test(option.label))?.keys || null;
  }
  return null;
}

// Only a live progress line immediately above the composer (or at the very end)
// outranks permission words printed by an earlier tool, diff or quoted report.
function codexRunningFooter(text) {
  const tail = text.trimEnd().split('\n').slice(-20).map(line => line.trim());
  const input = tail.findLastIndex(line => /^›(?:\s|$)/.test(line) && !/^›\s*\d+[.)]\s/.test(line));
  const progress = tail.findLastIndex(line => /^(?:[•⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*)?(?:Working|Thinking|Running|Generating|Compacting|Summarizing)…?\s*\([^)]*\besc(?:ape)? to interrupt\)/i.test(line));
  if (progress < 0) return false;
  const end = input > progress ? input : tail.length;
  return tail.slice(progress + 1, end).every(line => !line || /^(?:[─━]{3,}$|└\s*Tip:)/.test(line));
}

export function classify({ session, snap, idleMs, authGraceUntil, claudeActivity }) {
  const hs = hookState.get(session.id);
  // A completion hook has no question of its own. Keep the actual sentence from
  // the completed reply through an empty hook and later idle composer polls.
  const codexAsk = session.tool === 'codex' && session.status === 'waiting' && session.status_reason === 'hook'
    && ['decision', 'action'].includes(session.category) ? session.question : null;
  // Preserve Codex/other CLI hook precedence; Claude has separate foreground/background semantics.
  if (session.tool !== 'claude' && hs && Date.now() - hs.ts < HOOK_TTL_MS)
    return { status: hs.status, question: hs.question || (hs.status === 'waiting' ? codexAsk : null) };
  const text = stripAnsi(snap || '');
  const frame = session.tool === 'claude' ? claudeTerminalFrame(text) : null;
  const tailLines = meaningfulTail(frame?.body ?? text, 16);
  const tailStr = tailLines.join('\n');
  const autonomous = session.autonomy === 'auto' || session.autonomy === 'full';

  // Optional native updates must be visible in Story even immediately after a device move. Do not
  // auto-key from polling: only an explicit send skips this modal, under the input ownership fence.
  const update = session.tool === 'codex' ? codexUpdatePrompt(text) : null;
  if (update) return { status: 'waiting', question: update.question };

  // 1) known one-time gates (trust / bypass warning) — checked first, before the fuzzy
  //    "working" words, since these screens contain prose like "Working with untrusted…".
  const gate = autoConfirmKeys(text, session.autonomy, session.tool === 'claude');
  if (gate) return autonomous ? { status: 'working', question: null, confirm: gate } : { status: 'waiting', question: questionFrom(text, session.tool === 'claude') };
  if (session.tool === 'codex' && codexRunningFooter(text) && !terminalQuestionPrompt(text))
    return { status: 'working', question: null };

  // 2) auth state — scan bottom-up for the MOST RECENT auth signal so a stale "Login successful"
  //    higher in the scrollback can't mask a fresh 401 below it (and vice-versa). Newest line wins.
  //    authNeeded -> clear waiting state Supercalm auto-recovers (relaunch --continue once creds are
  //    refreshed via a detected login or the Re-auth button); loginOk -> trigger that recovery.
  //    Two guards stop a RECOVERED session from re-flagging on replayed `--continue` history:
  //    (a) during the post-relaunch grace window skip the scan entirely (the pane is still
  //    reprinting old 401s before the first new exchange); (b) once a healthy ⏺/⎿ line appears
  //    below the newest error, the model is reachable now -> stop (the errors are history).
  const inAuthGrace = authGraceUntil && Date.now() < authGraceUntil;
  if (!inAuthGrace) {
    for (let i = tailLines.length - 1; i >= 0; i--) {
      const ln = tailLines[i];
      if (AUTH_RX.test(ln)) return { status: 'waiting', question: 'Re-login required (auth/token expired)', authNeeded: true };
      if (LOGIN_OK_RX.test(ln)) return { status: 'working', question: null, loginOk: true };
      if (HEALTHY_RX.test(ln)) break; // recent successful model output -> older 401s are replayed history
    }
  }

  // 2) explicit approval / menu prompts -> waiting
  const terminal = session.tool === 'claude' ? terminalQuestionPrompt(text) : null;
  if (terminal) return { status: 'waiting', question: questionFrom(text, true) };
  const providerIssue = detectProviderIssue(text, { tool: session.tool });
  if (providerIssue) return {
    status: providerIssue.phase === 'retrying' ? 'working' : 'waiting',
    question: providerIssue.phase === 'retrying' ? null : providerIssueMessage(providerIssue),
    providerIssue,
  };
  const recentHook = hs && Date.now() - hs.ts < HOOK_TTL_MS;
  if (recentHook && (hs.attention || hs.error)) return { status: hs.status, question: hs.question, authNeeded: hs.authNeeded,
    ...(hs.error ? { providerIssue: providerIssueFromError(`${hs.error} ${hs.question || ''}`) } : {}) };
  // A completed Claude response can quote approval prompts or spinner glyphs. The live menu/footer
  // and typed hooks are authoritative; prose ABOVE an idle composer is not an actionable selector.
  if (!frame && PROMPT_RX.some((rx) => rx.test(tailStr))) return { status: 'waiting', question:
    codexAsk && !terminalQuestionPrompt(text) ? codexAsk : questionFrom(text, session.tool === 'claude') };

  // The initial Codex logo contains several spinner glyphs on each row.
  // Ignore only the artwork when checking for activity. A separate spinner,
  // a running footer and background terminals still take precedence.
  const welcome = session.tool === 'codex' && /^\s*>_ OpenAI Codex \(v[\d.]+\)/m.test(text)
    && agentInputReady(text) && /^[ \t]*[\u2800-\u28ff]{4,}/m.test(text);
  const activity = welcome ? tailLines.filter(line=>!/^([\u2800-\u28ff] *){3,}$/.test(line)).join('\n') : tailStr;
  // 3) active-processing indicators -> working
  if (frame ? frame.processing : WORKING_RX.some((rx) => rx.test(activity))) {
    return { status: 'working', question: null };
  }

  const lifecycle = session.tool === 'claude' ? getClaudeLifecycle(session.id) : null;
  if ((lifecycle?.attention || lifecycle?.failure) && session.status === 'waiting') return {
    status: 'waiting', question: session.question || lifecycle.message || lifecycle.last_assistant_message || null,
    ...(lifecycle.failure ? { authNeeded: /^(?:authentication_failed|cloud_credential_error)$/.test(lifecycle.failure),
      providerIssue: providerIssueFromError(`${lifecycle.failure} ${lifecycle.error_details || ''}`) } : {}),
  };
  const bg = claudeBackgroundWork(lifecycle);
  // A live native task count has no ten-minute inactivity limit: quiet acceptance runs can take
  // hours. Known standalone dev servers are not unfinished work. A footer showing zero retires an
  // old task snapshot rather than letting an old Stop hook pin the session indefinitely.
  if (claudeHasBackgroundWork(bg, frame)) return { status: 'working', question: null };
  if (recentHook && !(frame?.done && frame.count === 0 && bg.work > 0)) return { status: hs.status, question: hs.question };
  if (session.tool === 'claude' && claudeActivity?.phase === 'working'
      && (!lifecycle || claudeActivity.lastAt > lifecycle.sent_at)) return { status: 'working', question: null };

  // 3b) background work still running -> working (checked AFTER PROMPT_RX so a genuine approval
  //     prompt shown alongside a bg terminal still surfaces as waiting, but BEFORE the idle fall-through
  //     so a quiet composer with live background terminals is not miscounted as needs-you). Bounded:
  //     past BG_HOLD_MS of stillness the footer is servers-left-running, not work — fall through.
  if (!frame && BACKGROUND_RX.test(tailStr) && !(idleMs > BG_HOLD_MS)) return { status: 'working', question: null };

  // A fresh handoff has no report or question until the first real turn.
  if (welcome && session.agent_since && !session.codex_uuid && idleMs > IDLE_WAIT_MS)
    return { status: 'waiting', question: null };
  // 4) quiet for a while -> waiting
  if (idleMs > IDLE_WAIT_MS && codexAsk && !terminalQuestionPrompt(text)) return { status: 'waiting', question: codexAsk };
  if (idleMs > IDLE_WAIT_MS) return { status: 'waiting', question:
    (claudeActivity?.phase === 'waiting' && claudeActivity?.report?.ts === claudeActivity?.lastAt ? claudeActivity.report.text : '')
    || questionFrom(text, session.tool === 'claude') };
  return { status: 'working', question: null };
}
