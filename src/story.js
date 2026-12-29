// src/story.js — normalize agent session logs (Codex rollout JSONL + Claude Code project JSONL)
// into "story" events for the non-technical session view.  FIXPACK r4 — full replacement.
//
// r3 fixes (verified against the real files in data/):
//  F1  Codex user turns: rollouts log them as response_item {type:"message",role:"user",
//      content:[{type:"input_text"}]} — previously unhandled, so Codex stories had NO "You said"
//      events and answered questions kept resurrecting their buttons (S7 depended on `you` events).
//  F2  Injected-context stripping: <project_context>/<relevant_lessons>/<user_instructions>/
//      <environment_context>/<system-reminder> walls and TUI scrollback echo are cut; a long turn
//      keeps its last human-written paragraph (that's where the real message lives).
//  F3  exec_command args use {cmd:"..."} (string) — kept; ALSO tolerate {command:[...]} array
//      shapes (shell/local_shell variants) so other codex builds parse too.
//  F4  Benign non-zero exits are no longer red FAIL cards: exit 1 from rg/grep/fd/find/diff/test
//      is a no-match, not an error (callId→cmd map consulted).
//  F5  function_call_output exit codes: parse JSON {metadata:{exit_code}} / {exit_code} first,
//      fall back to the "exited with code N" regex.
//  F6  request_user_input → ask event (question + options); first turn_context → one sys line
//      (model · effort).
//  F7  Claude user messages with array {type:"text"} content parts are no longer dropped.
//  F8  Gap events carry a human title ("quiet for 25m — parked until you answer" when they follow
//      an unanswered ask).
//  F9  event_msg/user_message deduped against F1 (same text within 5s).
//  r4 (from production screenshots, 2026-07-11):
//  F10 fail events get a human title ("Hit a snag") and XML/HTML tags are stripped from ALL
//      bodies (<tool_use_error> was rendering verbatim).
//  F11 (superseded 2026-07-15): note/report bodies now KEEP their markdown — the story view renders
//      it as rich content (tables/headings/code, cleanRich + web renderMarkdown); deMd remains for
//      fail/sub one-liners only.
//  F12 Claude tool-name steps humanized (Read/Grep/Edit + trailing filename) — no more "Ran: Read".
//  F13 1-step clusters stop saying "1 step" twice (meta carries duration only).
//
// Output: array of story events, chronological:
//   { kind, ts, title, body, meta, steps: [{human, cmd}], chips: [], options: [],
//     shot, indent, durationMs, exitCode, answered, answeredWith }
// kinds: you | sys | work | plan | note | sub | edit | fail | check | ship | web | report | ask | stop | gap

import { answerUpdate, codexQuestionCall, questionMirror, resolveQuestionRows } from './codex_question.js';
import { codexGoalContext, codexUserContent } from './codex_goal_context.js';
import { claudeQueuedUser, claudeSystemInput, unwrapClaudePastedText } from './claude_lifecycle.js';
import { providerIssueFromError, providerIssueInfo } from './provider_status.js';

const CLUSTER_WINDOW_MS = 90_000;   // same-class calls within 90s merge into one work block
const GAP_MIN_MS = 10 * 60_000;     // idle > 10 min renders a gap divider

// ---------- command classification (Codex exec / Claude Bash) ----------
function classifyCommand(cmd) {
  const c = String(cmd || '').trim();
  if (/^git (merge|push|tag|cherry-pick)/.test(c) || /wrangler (deploy|pages)/.test(c) || /npm publish/.test(c)) return 'ship';
  if (/(npm|pnpm|yarn) (test|run test|run build)|pytest|go test|vitest|playwright|jest/.test(c)) return 'check';
  if (/^(curl|wget|http)/.test(c)) return 'web';
  if (/apply_patch|>>?\s*[^|]*\.(js|ts|css|html|md|json)\b/.test(c)) return 'edit';
  return 'work';
}

// Plain-language headline for a cluster of commands, by dominant verb.
function humanizeCluster(cmds) {
  const joined = cmds.join(' ');
  if (/git (branch|log|status|remote|diff|show)/.test(joined)) return 'Looked around the project history';
  if (/\b(rg|grep|find|fd|ls|cat|sed -n|head|tail|wc)\b/.test(joined)) return 'Read through the code';
  if (/\b(Read|Grep|Glob|LS)\b/.test(joined)) return 'Read through the code';           // Claude tool names
  if (/sqlite3|SELECT /.test(joined)) return 'Checked the database';
  if (/npm|node |pnpm/.test(joined)) return 'Ran the project tooling';
  return 'Worked in the terminal';
}

// One human line per command when no better description exists.
function humanizeCmd(cmd) {
  const c = String(cmd || '').trim();
  const m = {
    'git branch': 'Listed the work branches', 'git remote': 'Checked where the code gets published',
    'git status': 'Looked for unsaved changes', 'git log': 'Skimmed the recent history',
    'git diff': 'Compared versions of the code', 'git merge': 'Combined branches',
  };
  for (const k of Object.keys(m)) if (c.startsWith(k)) return m[k];
  const fname = (s) => { const mm = /([\w.-]+\.[A-Za-z]{1,8})\s*$/.exec(s); return mm ? ' (' + mm[1] + ')' : ''; };
  if (/^Read\b/.test(c)) return 'Read a file' + fname(c);
  if (/^(Grep|Glob|LS)\b/.test(c)) return 'Searched the code';
  if (/^(Edit|Write|MultiEdit|NotebookEdit)\b/.test(c)) return 'Edited a file' + fname(c);
  if (/^(WebFetch|WebSearch)\b/.test(c)) return 'Looked something up online';
  if (/^(rg|grep|fd)/.test(c)) return 'Searched the code';
  if (/^(cat|sed -n|head|tail)/.test(c)) return 'Read a file';
  if (/^ls\b/.test(c)) return 'Listed a folder';
  if (/^curl/.test(c)) return 'Fetched a page';
  return 'Ran: ' + c.slice(0, 60);
}

const CLAUDE_TOOL_KIND = {
  Read: 'work', Grep: 'work', Glob: 'work', LS: 'work', Bash: null /* classify by command */,
  Edit: 'edit', Write: 'edit', NotebookEdit: 'edit', MultiEdit: 'edit',
  WebFetch: 'web', WebSearch: 'web', TodoWrite: 'plan', Task: 'sub', Agent: 'sub', Monitor: 'sub',
  AskUserQuestion: 'ask', ExitPlanMode: 'plan',
};

// Codex update_plan and Claude TodoWrite describe the same operator-facing object with slightly
// different field names. Keep the state instead of flattening each item into a pill: the Story view
// can then present an actual ordered checklist and show where work is now.
function normalizePlanItems(items) {
  return (Array.isArray(items) ? items : []).map((item) => {
    if (typeof item === 'string') return { text: item, status: 'pending' };
    const text = item?.step || item?.title || item?.content || item?.text || item?.activeForm || '';
    const rawStatus = String(item?.status || '').toLowerCase().replace(/[\s-]+/g, '_');
    const status = ['completed', 'complete', 'done'].includes(rawStatus) ? 'completed'
      : ['in_progress', 'active', 'working'].includes(rawStatus) ? 'in_progress'
        : 'pending';
    return { text, status };
  }).filter((item) => item.text);
}

// Attachment IMAGE references in a turn: manifest lines ("N. name (PNG, image/png): /abs/path" under
// "Attached files available locally…") and "[Image: source: /abs/path]" stubs both carry the upload's
// on-disk path under <project>/.aios/attachments/<sid>/. Extract the image BASENAMES so the story can
// preview the operator's screenshots INSIDE their bubble (operator: "the image should be previewed in
// the story view with the user request") — the client builds api/session/:id/attachment/:file, which
// serves only the session's own attachment dir. A bracket / earlier extension can be PART of a name.
export function extractAttachmentImages(raw) {
  const out = [];
  const rx = /\/attachments\/[^/\r\n]+\/([^/\r\n]+?\.(?:png|jpe?g|gif|webp|svg|avif|bmp|heic|heif|tiff?|ico))(?=\](?:[ \t]*(?:$|\[Image:))|[ \t]*\r?$)/gim;
  let m;
  while ((m = rx.exec(String(raw || ''))) && out.length < 8) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

// Keep each upload's original name bound to its exact stored path before hiding
// the delivery manifest. A basename alone loses the upload id (and can point to
// an unrelated project file or a later upload with the same name).
export function extractAttachments(raw) {
  const out = [];
  for (const match of String(raw || '').matchAll(/^\d+\. (.+) \([^()\n]*\): (\/[^\n]+)$/gm)) {
    const path = match[2].trim();
    if (!/\/\.aios\/attachments\/[^/]+\/[^/]+$/.test(path)) continue;
    if (!out.some(a => a.path === path)) out.push({ name: match[1], path });
    if (out.length >= 32) break;
  }
  return out;
}

// ---------- F2: injected-context stripping ----------
const INJECT_BLOCKS = /<(aios_session_hygiene|agent_profile|project_context|relevant_lessons|user_instructions|environment_context|system-reminder|INSTRUCTIONS|collaboration_mode)>[\s\S]*?<\/\1>/g;
export function cleanUserText(raw) {
  let t = String(raw || '').replace(INJECT_BLOCKS, '').trim();
  if (/^\s*<aios_session_hygiene>/.test(raw)) t=t.replace(/^---\r?\n\r?\n/,'');
  if (!t) return '';
  // Harness-injected background-task events (Monitor/Agent completions) arrive as user-ROLE turns:
  // "[SYSTEM NOTIFICATION - NOT USER INPUT] … <task-notification>…</task-notification>". They are
  // machine plumbing, NEVER the operator — rendered as a "you" bubble they ALSO became the story's
  // round boundary, hiding the operator's real message behind raw XML (operator report 2026-07-16,
  // "I did not send this message"). Strip the blocks + the banner paragraphs; a turn that was only
  // notifications collapses to empty → dropped. An operator PASTING a notification to ask about it
  // keeps their own words (only the banner paragraphs go).
  t = t.replace(/<task-notification>[\s\S]*?<\/task-notification>/gi, '').trim();
  if (t.includes('[SYSTEM NOTIFICATION')) {
    t = t.split(/\n\s*\n/).filter((p) => !/^\s*\[SYSTEM NOTIFICATION/i.test(p)).join('\n\n').trim();
  }
  if (!t) return '';
  // Compaction/continuation summaries are machine context, not conversation. Their quoted old
  // messages must not resurface as new operator bubbles.
  if (/^\s*(This session is being continued from a previous conversation|<summary>|Caveat: the messages below were generated)/i.test(t)) return '';
  // Hook-injected feedback (Claude Code Stop / PreToolUse / PostToolUse / UserPromptSubmit / … hooks) is
  // delivered as a user-ROLE turn but is MACHINE content, not the operator — never render it as a "you"
  // bubble. (Operator report: a "Stop hook feedback: …" task evaluation showed up as their own message.)
  if (/^\s*(?:[A-Za-z][\w-]* )?hook feedback\b/i.test(t) || /^\s*<(?:user-prompt-submit-hook|hook)[\s>]/i.test(t)) return '';
  // CLI-harness attachment metadata rides along with an operator's image message but is TOOLING text,
  // not their words: the "Attached files available locally…" manifest and the "[Image: original WxH,
  // displayed at WxH. Multiply coordinates by N…]" dimension annotation. Rendered on its own, that
  // annotation REPLACED the operator's actual message in the story (operator report: "what hack the
  // message get rotated to this?"). Strip both so their real text shows (and an annotation-only turn
  // collapses to empty → dropped, not surfaced as a "you" bubble).
  t = t.replace(/\n+\s*Attached files? available locally to this coding CLI:[\s\S]*$/i, '').trim();
  // "[Image: original WxH …]" dimension notes, "[Image: source: /path]" pointer stubs, and the
  // "[Image #N]" numbering markers are all harness plumbing around an operator's image message —
  // never their words. A turn that was ONLY a pointer stub collapses to empty → dropped.
  t = t.replace(/\[Image:\s*(?:original\s+\d+x\d+|source:)[^\]]*\]/gi, '').trim();
  t = t.replace(/^\s*\[Image #\d+\]\s*/gim, '').trim();
  if (!t) return '';
  // Known native user turns are real requests, not captured terminal scrollback. Keeping the
  // whole request also lets the browser reconcile its send exactly, rather than a shared prefix.
  return t;
}

// ---------- per-format extraction: raw atoms ----------
// atom: { ts, kind, human, cmd, text, title, options, exitCode, durationMs, indent }

// One send = one bubble: the harness may deliver an attachment as its OWN user turn (the
// "[Image: source: …]" stub) right after the text turn. Fold extracted images into the adjacent
// operator bubble (≤60s) instead of showing a second bubble; an image-only send with no nearby
// bubble becomes its own (image-only) bubble rather than vanishing.
function attachImagesToYou(atoms, ts, images, indent, attachments = []) {
  if (!images.length && !attachments.length) return;
  const prev = [...atoms].reverse().find((a) => a.kind === 'you');
  if (prev && Math.abs(ts - prev.ts) < 60000) {
    prev.images = [...new Set([...(prev.images || []), ...images])];
    prev.attachments = [...new Map([...(prev.attachments || []), ...attachments].map(a => [a.path, a])).values()];
  } else atoms.push({ ts, kind: 'you', text: '', images, attachments, indent });
}

const goalLabels = new Map([
  ['active', 'Goal active'], ['paused', 'Goal paused'], ['blocked', 'Goal blocked'],
  ['budget_limited', 'Goal budget reached'], ['complete', 'Goal complete'], ['cleared', 'Goal cleared'],
]);

function codexAtomReader() {
  const atoms = [];
  let goalState = '', goalCreated;
  const goalStatus = (ts, status, created) => {
    const label = goalLabels.get(status);
    if (!label) return;
    if (status !== goalState || (created != null && goalCreated != null && created !== goalCreated)) {
      atoms.push({ ts, kind: 'sys', text: label });
    }
    goalState = status;
    if (created != null) goalCreated = created;
  };
  const callCmd = new Map(); // call_id -> cmd (F4)
  const assistantIds = new Map();
  const userIds = new Map();
  let recentUsers = [];
  let asyncMirrors = [];
  let recentAssistant = [], turnId = null;
  // CLI versions mirror the same text in agent_message, item_completed/AgentMessage and
  // response_item/message. Newer versions emit ONLY the latter two, with final_answer rather
  // than final. Keep one atom across mirrors, preserving the authoritative message phase.
  const pushAssistant = (ts, text, phase, source, messageId, messageTurn = turnId) => {
    if (!text || typeof text !== 'string') return;
    text = text.trim();
    if (!text) return;
    // The async tool emits a plain-text final_answer mirror immediately after its call. It is
    // the same question, not a second report. Match the trusted payload exactly, never prose heuristics.
    if (asyncMirrors.some(m => m.text === text && Math.abs(m.ts - ts) < 5000)) return;
    let record = messageId && assistantIds.get(messageId);
    record ||= recentAssistant.findLast((entry) => entry.atom.text === text
      && (!messageTurn || !entry.turnId || messageTurn === entry.turnId)
      && (source === 'completion' || Math.abs(entry.atom.ts - ts) < 5000)
      && !entry.sources.has(source));
    if (!record) {
      record = { atom: { ts, kind: 'note', text }, sources: new Set(), turnId: messageTurn };
      atoms.push(record.atom);
      recentAssistant.push(record);
      if (recentAssistant.length > 12) recentAssistant.shift();
    }
    record.atom.text = text;
    if (messageTurn) record.atom.turnId = String(messageTurn);
    record.sources.add(source);
    if (phase === 'final' || phase === 'final_answer') record.atom.kind = 'report';
    // Explicit commentary is not a completed report just because a growing log ends on it.
    if (phase) record.atom.reportCandidate = false;
    if (messageId) {
      assistantIds.set(messageId, record);
      if (assistantIds.size > 4096) assistantIds.delete(assistantIds.keys().next().value);
    }
  };
  let sawTurnCtx = false;
  const pushYou = (ts, raw, source, messageId, messageTurn = turnId) => {
    const images = extractAttachmentImages(raw);
    const attachments = extractAttachments(raw);
    const text = cleanUserText(raw);
    if (!text) return attachImagesToYou(atoms, ts, images, false, attachments);
    // Only native mirrors are duplicates. Two deliberate sends (even identical ones) and
    // long requests sharing a prefix are distinct. Preserve IDs for receipt/DOM reconciliation.
    let record = messageId && userIds.get(messageId);
    record ||= recentUsers.findLast(entry => entry.atom.text === text
      && (!messageId || !entry.atom.messageId || entry.atom.messageId === messageId)
      && JSON.stringify(entry.atom.attachments || []) === JSON.stringify(attachments)
      && (!messageTurn || !entry.turnId || messageTurn === entry.turnId)
      && Math.abs(entry.atom.ts - ts) < 5000 && !entry.sources.has(source));
    if (!record) {
      record = { atom: { ts, kind: 'you', text, messageId, images: images.length ? images : undefined, attachments },
        sources: new Set(), turnId: messageTurn };
      atoms.push(record.atom);
      recentUsers.push(record);
      if (recentUsers.length > 12) recentUsers.shift();
      recentAssistant = [];
      asyncMirrors = [];
    } else {
      record.atom.images = [...new Set([...(record.atom.images || []), ...images])];
      record.atom.attachments = [...new Map([...(record.atom.attachments || []), ...attachments].map(a => [a.path, a])).values()];
    }
    record.sources.add(source);
    if (messageId) {
      record.atom.messageId = messageId;
      userIds.set(messageId, record);
      if (userIds.size > 4096) userIds.delete(userIds.keys().next().value);
    }
  };
  const append = lines => { for (const l of lines) {
    let j; try { j = typeof l === 'string' ? JSON.parse(l) : l; } catch { continue; }
    // Modern Codex writes internal handoffs as final_answer response items, explicitly tagged
    // on the record (not the payload). They are neither reports nor completed-round boundaries.
    // Use native provenance, never wording such as "summary" which can be a real user report.
    if (j.metadata?.compaction_output === true) continue;
    const ts = Date.parse(j.timestamp) || 0;
    const p = j.payload || {};
    if (j.type === 'session_meta') {
      atoms.push({ ts, kind: 'sys', text: `Session started — ${p.originator || 'codex'} · cli ${p.cli_version || ''} · in ${String(p.cwd || '').split('/').pop()}` });
    } else if (j.type === 'turn_context') {
      if (p.turn_id) turnId=p.turn_id;
      if (!sawTurnCtx && (p.model || p.effort)) {
        sawTurnCtx = true;
        atoms.push({ ts, kind: 'sys', text: ['model ' + (p.model || '?'), p.effort ? 'effort ' + p.effort : ''].filter(Boolean).join(' · ') });
      }
    } else if (j.type === 'event_msg') {
      const t = p.type;
      if (t === 'user_message') {
        if (codexGoalContext(p.message)) goalStatus(ts, 'active');
        else pushYou(ts, p.message, 'event', p.id, p.turn_id || turnId);
      } else if (t === 'thread_goal_updated') goalStatus(ts, p.goal?.status, p.goal?.createdAt ?? p.goal?.created_at);
      else if (t === 'thread_goal_cleared') goalStatus(ts, 'cleared');
      else if (t === 'task_started') { turnId = p.turn_id || null; recentAssistant = []; }
      else if (t === 'error' || t === 'stream_error') {
        const text = typeof p.message === 'string' ? p.message : p.error?.message || p.error || '';
        const issue = providerIssueFromError(text, { retrying: t === 'stream_error' && p.will_retry === true });
        atoms.push({ ts, kind: 'fail', title: providerIssueInfo(issue).title, text: providerFailureText(text), providerIssue: issue });
      }
      else if (t === 'agent_message') pushAssistant(ts, p.message, p.phase, 'event', p.id, p.turn_id || turnId);
      else if (t === 'item_completed' && p.item?.type === 'AgentMessage') {
        pushAssistant(ts, textOf(p.item.content), p.item.phase, 'item', p.item.id, p.turn_id || turnId);
      } else if (t === 'task_complete') {
        pushAssistant(ts, p.last_agent_message, 'final', 'completion', null, p.turn_id || turnId);
      }
      else if (t === 'turn_aborted' || t === 'interrupted') atoms.push({ ts, kind: 'stop', text: 'You interrupted the agent' });
    } else if (j.type === 'response_item') {
      const t = p.type;
      if (t === 'message' && p.role === 'user') {
        // F1: real rollouts log user turns here (content: [{type:"input_text",text}])
        const input = codexUserContent(p);
        if (input.goal) goalStatus(ts, 'active');
        if (input.text) pushYou(ts, input.text, 'response', p.id, p.internal_chat_message_metadata_passthrough?.turn_id || turnId);
      } else if (t === 'message' && p.role === 'assistant') {
        const text = (p.content || []).filter((c) => ['output_text', 'text', 'Text'].includes(c.type)).map((c) => c.text || '').join('\n');
        pushAssistant(ts, text, p.phase, 'response', p.id, p.internal_chat_message_metadata_passthrough?.turn_id || turnId);
      } else if (t === 'function_call') {
        let args = {}; try { args = JSON.parse(p.arguments || '{}'); } catch {}
        // F3: cmd string (exec_command) OR command array (shell variants)
        let cmd = args.cmd || (Array.isArray(args.command) ? args.command.join(' ').replace(/^(bash|sh|zsh) -lc /, '') : args.command) || p.name;
        if (p.name === 'update_plan') {
          const planItems = normalizePlanItems(args.plan || args.steps);
          atoms.push({ ts, kind: 'plan', title: 'Made a plan', planItems });
        } else if (codexQuestionCall(p)) {
          const prompt = codexQuestionCall(p);
          if (prompt.mode === 'async') {
            const mirror = questionMirror(prompt.questions);
            asyncMirrors.push({ ts, text: mirror });
            asyncMirrors = asyncMirrors.slice(-8);
            // Some CLI builds write the mirror before the tool call rather than after it.
            for (let i = atoms.length - 1; i >= 0; i--) {
              if (atoms[i].kind === 'you') break;
              if (['note', 'report'].includes(atoms[i].kind) && atoms[i].text === mirror && Math.abs(atoms[i].ts - ts) < 5000) atoms.splice(i, 1);
            }
          }
          for (const [index, q] of prompt.questions.entries()) {
            atoms.push({
              ts, kind: 'ask', title: q.header ? `Needs your decision — ${q.header}` : 'Needs your decision',
              text: q.question, options: q.options, askId: p.call_id, askMode: prompt.mode, turnId,
              questionId: q.id, questionIndex: index, multiSelect: q.multiSelect,
            });
          }
        } else {
          if (p.call_id) callCmd.set(p.call_id, cmd);
          atoms.push({ ts, kind: classifyCommand(cmd), cmd, human: humanizeCmd(cmd), callId: p.call_id });
        }
      } else if (t === 'function_call_output') {
        // a request_user_input's output is the operator's ANSWER — mark the ask durably answered
        // (menu selections leave no user text turn, so the you-after rule alone never fires)
        const askAtoms = p.call_id ? atoms.filter((a) => a.kind === 'ask' && a.askId === p.call_id) : [];
        if (askAtoms.length) {
          // request_user_input_async returns {accepted:true} immediately. It contains no reply.
          if (askAtoms[0].askMode === 'async') continue;
          const rawAns = typeof p.output === 'string' ? p.output : JSON.stringify(p.output || '');
          let result;
          try { result = JSON.parse(rawAns)?.answers; } catch {}
          for (const askAtom of askAtoms) {
            askAtom.answered = true;
            const value = result?.[askAtom.questionId]?.answers ?? result?.[askAtom.questionId];
            if (Array.isArray(value) || typeof value === 'string') {
              askAtom.answeredWith = Array.isArray(value) ? value.join(', ') : value;
              askAtom.answeredAt = ts;
            } else if (askAtoms.length === 1) {
              askAtom.answeredWith = rawAns;
              if (askAtom.options?.some(o => o.label === rawAns)) askAtom.answeredAt = ts;
            }
          }
          continue;
        }
        // F5: exit code from JSON metadata first, regex fallback
        let exit = null, outText = '';
        const rawOut = typeof p.output === 'string' ? p.output : JSON.stringify(p.output || '');
        try {
          const o = JSON.parse(rawOut);
          exit = o?.metadata?.exit_code ?? o?.exit_code ?? null;
          outText = String(o?.output ?? o?.stdout ?? rawOut);
        } catch { outText = rawOut; }
        if (exit == null) { const m = /exited with code (\d+)/.exec(outText); if (m) exit = Number(m[1]); }
        if (exit != null && exit !== 0) {
          const cmd = callCmd.get(p.call_id) || '';
          const benign = exit === 1 && /^\s*(rg|grep|fd|find|diff|test|\[\[|cmp|which)\b/.test(cmd); // F4
          if (!benign) atoms.push({ ts, kind: 'fail', title: 'Hit a snag', text: firstLines(deMd(outText), 2), exitCode: exit });
        }
      } else if (t === 'reasoning') {
        atoms.push({ ts, kind: '_thinking' }); // duration only
      }
    }
  }
  };
  return { atoms, append, snapshot: () => ({ atoms, callCmd, assistantIds, userIds, recentUsers, asyncMirrors, recentAssistant, turnId, sawTurnCtx, goalState, goalCreated }) };
}

function atomsFromCodex(lines) { const reader = codexAtomReader(); reader.append(lines); return reader.atoms; }

const escapeRx = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function claudeAtomReader() {
  const atoms = [];
  const calls = new Map(); // current CLI results refer to tool_use_id, not the previous visible step
  const taskLists = new Map(); // a helper's task #1 is not the main agent's task #1
  const assistantBlocks = new Map();
  const askIds = new Set(); // AskUserQuestion tool_use ids — their tool_result IS the answer
  const userIds = new Set();
  // The tool_result ("Your questions have been answered: \"q\"=\"a\", …") is the DURABLE answer
  // record: menu selections leave NO operator text turn in the transcript, so the old you-after-ask
  // rule never marked them answered — the option buttons resurrected whenever the client's local
  // memory reset on a session switch (operator report 2026-07-16, s_07814eddc4).
  const answerAsks = (toolUseId, res, result, ts) => {
    let answers = result?.answers;
    if (!answers) { try { answers = JSON.parse(res)?.answers; } catch {} }
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) answers = null;
    for (const a of atoms) {
      if (a.askId !== toolUseId) continue;
      // The new structured result can contain only some answers. Do not invent a reply for the rest.
      if (answers && !Object.hasOwn(answers, a.text)) continue;
      a.answered = true;
      const m = a.text && res.match(new RegExp(`"${escapeRx(a.text)}"="([\\s\\S]*?)"(?:, "|\\.? ?You can now|$)`));
      const answer = answers ? answers[a.text] : (m ? m[1] : res.replace(/^(?:Your questions have been answered|User has answered your questions):\s*/i, ''));
      const text = Array.isArray(answer) ? answer.join(', ') : String(answer ?? '');
      if ((answers || m) && text.length <= 4000) {
        a.answeredWith = text;
        a.answeredAt = ts;
      } else a.answeredWith = text.split('\n')[0].slice(0, 60);
    }
  };
  const taskResult = (call, result, text) => {
    if (!/^Task(?:Create|Update|Get|List)$/.test(call?.name || '')) return;
    if (!taskLists.has(call.chain)) taskLists.set(call.chain, new Map());
    const tasks = taskLists.get(call.chain);
    let data = result;
    if (!data?.task && !data?.taskId && !data?.tasks && !Array.isArray(data)) { try { data = JSON.parse(text); } catch {} }
    const task = data?.task;
    if (call.name === 'TaskCreate') {
      const id = task?.id || data?.taskId || text.match(/Task #([^\s]+) created successfully/i)?.[1];
      if (!id) return; // a pending/unknown result must not manufacture a completed task mutation
      tasks.set(String(id), { text: task?.subject || call.input?.subject, status: task?.status || 'pending' });
    } else if (call.name === 'TaskUpdate') {
      const id = String(call.input?.taskId || task?.id || '');
      if (!id) return;
      const previous = tasks.get(id);
      if (!previous && !task?.subject && !call.input?.subject) return;
      if (call.input?.status === 'deleted') tasks.delete(id);
      else tasks.set(id, { text: task?.subject || call.input?.subject || previous?.text,
        status: task?.status || call.input?.status || previous?.status || 'pending' });
    } else {
      const list = call.name === 'TaskGet' ? [task || data] : (data?.tasks || (Array.isArray(data) ? data : []));
      if (!Array.isArray(list)) return;
      if (call.name === 'TaskList') tasks.clear();
      for (const item of list) if (item?.id && item.subject) tasks.set(String(item.id), { text: item.subject, status: item.status });
    }
    if (call.planAtom) Object.assign(call.planAtom, { title: 'Updated the plan', planItems: normalizePlanItems([...tasks.values()]) });
  };
  const append = lines => { for (const l of lines) {
    let j; try { j = typeof l === 'string' ? JSON.parse(l) : l; } catch { continue; }
    const ts = Date.parse(j.timestamp) || 0;
    const indent = !!j.isSidechain;
    const queued = claudeQueuedUser(j);
    if (queued) {
      if (queued.id && userIds.has(queued.id)) continue;
      if (queued.id) userIds.add(queued.id);
      const text = cleanUserText(unwrapClaudePastedText(queued.text));
      if (text) atoms.push({ ts: Date.parse(queued.timestamp) || ts, kind: 'you', text,
        messageId: queued.id, images: extractAttachmentImages(queued.text), attachments: extractAttachments(queued.text) });
      continue;
    }
    if (j.type === 'user' && j.message) {
      const internal = claudeSystemInput(j);
      const c = j.message.content;
      if (internal) {
        // Metadata can also carry image pointers or durable tool results.
        // Retain those without projecting the synthetic text as user input.
        if (j.isMeta && !j.isCompactSummary) {
          const pointers = (typeof c === 'string' ? [c] : Array.isArray(c)
            ? c.filter(p => p?.type === 'text').map(p => p.text) : [])
            .filter(t => /^\s*\[Image: source:/i.test(t)).join('\n');
          if (pointers) attachImagesToYou(atoms, ts, extractAttachmentImages(pointers), indent);
        }
        if (!Array.isArray(c) || !c.some(p => p?.type === 'tool_result')) continue;
      }
      if (j.uuid && userIds.has(j.uuid)) continue;
      if (j.uuid) userIds.add(j.uuid);
      if (typeof c === 'string') {
        if (/\[Request interrupted/.test(c)) atoms.push({ ts, kind: 'stop', text: 'You interrupted the agent' });
        else {
          const images = extractAttachmentImages(c);
          const attachments = extractAttachments(c);
          const text = cleanUserText(unwrapClaudePastedText(c));
          if (text) atoms.push({ ts, kind: 'you', text, messageId: j.uuid, indent, images: images.length ? images : undefined, attachments });
          else attachImagesToYou(atoms, ts, images, indent, attachments); // upload-only turn → fold into the adjacent bubble
        }
      } else if (Array.isArray(c)) {
        const userText = internal ? '' : c.filter(part => part?.type === 'text' && part.text).map(part => part.text).join('\n\n');
        if (userText) {
          if (/\[Request interrupted/.test(userText)) atoms.push({ ts, kind: 'stop', text: 'You interrupted the agent' });
          else {
            const images = extractAttachmentImages(userText);
            const attachments = extractAttachments(userText);
            const text = cleanUserText(unwrapClaudePastedText(userText));
            if (text) atoms.push({ ts, kind: 'you', text, messageId: j.uuid, indent, images: images.length ? images : undefined, attachments });
            else attachImagesToYou(atoms, ts, images, indent, attachments);
          }
        }
        for (const part of c) {
          if (!part || typeof part !== 'object') continue;
          if (part.type === 'tool_result' && !part.is_error && askIds.has(part.tool_use_id)) {
            answerAsks(part.tool_use_id, textOf(part.content), j.toolUseResult, ts); // the ask's durable answer record
          } else if (part.type === 'tool_result' && part.is_error) {
            const call = calls.get(part.tool_use_id);
            if (askIds.has(part.tool_use_id)) for (const ask of atoms) if (ask.askId === part.tool_use_id) {
              ask.cancelled = true; ask.answered = true; ask.answeredWith = '';
            }
            const output = textOf(part.content) || j.toolUseResult?.stderr || '';
            const exit = output.match(/^Exit code (\d+)\b/m)?.[1];
            atoms.push({ ts, kind: 'fail', title: call?.description ? `Failed: ${call.description}` : 'Hit a snag',
              text: claudeFailureSummary(output), indent, exitCode: exit == null ? undefined : Number(exit),
              toolId: part.tool_use_id,
              steps: [{ human: call?.description || call?.name || 'Tool result', cmd: call?.command,
                output: output.slice(-8000) }] });
          } else if (part.type === 'tool_result') {
            taskResult(calls.get(part.tool_use_id), j.toolUseResult, textOf(part.content));
          }
        }
      }
    } else if (j.type === 'assistant' && j.message) {
      const content = typeof j.message.content === 'string' ? [{ type: 'text', text: j.message.content }]
        : (Array.isArray(j.message.content) ? j.message.content : []);
      const reason = j.message.stop_reason;
      if (j.isApiErrorMessage) {
        const text = textOf(content);
        const issue = providerIssueFromError(text);
        atoms.push({ ts, kind: 'fail', title: providerIssueInfo(issue).title,
          text: providerFailureText(text), providerIssue: issue, indent, messageId: j.message.id });
        continue;
      }
      const messageId = j.message.id ? `${j.message.id}|${indent}` : null;
      const previousMessage = messageId && assistantBlocks.get(messageId);
      if (previousMessage && reason) Object.assign(previousMessage.atom, {
        kind: reason === 'end_turn' || previousMessage.atom.kind === 'report' ? 'report' : 'note', reportCandidate: false,
      });
      for (const [index, part] of content.entries()) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'text' && part.text) {
          // Claude 2.1 emits one record per API content block, carrying the real stop reason. A
          // growing log ending on tool_use/pause_turn is NOT a completed report. Old unphased logs
          // keep buildStory's compatibility inference. Identity dedupes rewritten/mirrored blocks,
          // not different messages that happen to contain the same words.
          const kind = reason === 'end_turn' ? 'report' : 'note';
          const blockId = `${j.apiBlockIndex ?? j.uuid ?? 'content'}|${index}`;
          const existing = messageId && assistantBlocks.get(messageId);
          if (existing) {
            if (ts >= (existing.blocks.get(blockId)?.ts || 0)) existing.blocks.set(blockId, { text: part.text, ts });
            Object.assign(existing.atom, { kind: existing.atom.kind === 'report' ? 'report' : kind,
              text: [...existing.blocks.values()].map(block => block.text).join('\n\n'), reportCandidate: reason ? false : existing.atom.reportCandidate });
          }
          else {
            const atom = { ts, kind, text: part.text, indent, messageId, reportCandidate: reason ? false : undefined };
            atoms.push(atom);
            if (messageId) assistantBlocks.set(messageId, { atom, blocks: new Map([[blockId, { text: part.text, ts }]]) });
          }
        }
        else if (part.type === 'thinking') atoms.push({ ts, kind: '_thinking', indent });
        else if (part.type === 'tool_use') {
          if (part.id && calls.has(part.id)) {
            if (part.name === 'AskUserQuestion' && part.input?.answers) answerAsks(part.id, '', part.input, ts);
            continue; // resume/replayed blocks are the same invocation, not another Story step
          }
          // Only task results consult their original arguments. Never retain an entire Write/Edit
          // payload (or embedded media) just to associate a later result with its invocation.
          const call = { name: part.name, input: /^Task(?:Create|Update|Get|List)$/.test(part.name)
            ? { taskId: part.input?.taskId, subject: part.input?.subject, status: part.input?.status } : undefined,
            chain: indent ? (j.agentId || j.sessionId || 'sidechain') : 'main',
            description: part.input?.description, command: part.input?.command };
          calls.set(part.id, call);
          if (part.name === 'SubagentHandback' && part.input?.message) {
            atoms.push({ ts, kind: 'note', title: 'Helper report', text: part.input.message,
              indent: true, toolId: part.id, reportCandidate: false });
            continue;
          }
          if (/^Task(?:Create|Update|Get|List)$/.test(part.name)) {
            call.planAtom = { ts, kind: 'plan', indent, toolId: part.id,
              title: part.input?.subject || 'Updating the plan',
              steps: [{ human: part.input?.subject || part.name, cmd: part.name }] };
            atoms.push(call.planAtom);
            continue; // project confirmed results as a checklist, unknown/pending calls stay inspectable
          }
          if (part.name === 'TodoWrite') {
            atoms.push({
              ts, kind: 'plan', indent, title: 'Made a plan',
              planItems: normalizePlanItems(part.input?.todos || part.input?.plan),
            });
            continue;
          }
          if (part.name === 'AskUserQuestion') {
            // ONE ask card PER question — a multi-question prompt used to surface only questions[0],
            // so after answering it the story re-showed the stale first options while the terminal
            // had moved on to question 2 (operator: "the options appeared again").
            const qs = part.input?.questions?.length ? part.input.questions : [{ question: 'Needs your decision', options: [] }];
            for (const [index, q] of qs.entries()) {
              atoms.push({
                ts, kind: 'ask', indent, askId: part.id, questionIndex: index, questionId: String(index),
                title: q.header ? `Needs your decision — ${q.header}` : 'Needs your decision',
                text: q.question, options: q.options || [], multiSelect: !!q.multiSelect,
                requiresResult: !!reason,
              });
            }
            askIds.add(part.id);
            if (part.input?.answers) answerAsks(part.id, '', part.input, ts);
            continue;
          }
          const base = CLAUDE_TOOL_KIND[part.name];
          const kind = base === null ? classifyCommand(part.input?.command) : (base || 'work');
          const description = part.input?.description || (part.name === 'Skill' ? `Used skill: ${part.input?.skill || part.name}` : '');
          const cmd = part.input?.command || part.name + ' ' + (part.input?.file_path || part.input?.pattern || '');
          const human = description || humanizeCmd(cmd);
          atoms.push({
            ts, kind, indent,
            toolId: part.id,
            cmd, human,
            humanTitle: description || (base === undefined ? part.name : part.input?.file_path ? human : undefined),
            title: kind === 'sub' ? (description || (part.name === 'Monitor' ? 'Started a background monitor' : 'Sent a helper agent')) : undefined,
          });
        }
      }
    }
    // Non-human attachments, file-history snapshots, mode and last-prompt remain hidden.
  }
  };
  return { atoms, append, snapshot: () => ({ atoms, calls, taskLists, assistantBlocks, askIds, userIds }) };
}

function atomsFromClaude(lines) { const reader = claudeAtomReader(); reader.append(lines); return reader.atoms; }

function providerFailureText(output) {
  const text = typeof output === 'string' ? output : String(output?.message || output?.type || 'Provider returned an unknown error.');
  return text.replace(/\bBearer\s+[^\s"',}]+/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, '[redacted]')
    .replace(/((?:api[_-]?key|access_token|refresh_token|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[redacted]')
    .slice(0, 600);
}

function claudeFailureSummary(output) {
  const lines = deMd(output).split('\n').map(line => line.trim()).filter(Boolean);
  const blocked = lines.find(line => /^(?:Error: )?Blocked:.*followed by:/i.test(line));
  if (blocked) return blocked.split(/ followed by:/i)[0].slice(0, 600);
  // Keep unknown keys distinct from a changed identity or rejected login.
  if (lines.at(-1) === 'Host key verification failed.') {
    const missing = lines.at(-2)?.match(/^No [\w-]+ host key is known for ([\w.:[\]-]{1,255}) and you have requested strict checking\.$/);
    if (missing) return `SSH has no trusted host key for ${missing[1]}`;
    if (lines.some(line => line.includes('REMOTE HOST IDENTIFICATION HAS CHANGED'))) return 'SSH detected a changed host key';
  }
  // CLI Bash output starts with "Exit code 1", and successful stdout may precede the traceback.
  // Prefer the actual diagnostic (usually at the tail), never "Exit code 1 · ok" or Python source.
  const diagnostic = lines.findLast(line => /^[\w.]+(?:Error|Exception):|^(?:error|fatal):|\bcommand not found\b|\bpermission denied\b|\bno such file or directory\b|^\(eval\):.*not found/i.test(line));
  return String(diagnostic || lines.findLast(line => !/^Exit code \d+\b|^Traceback\b/i.test(line)) || output).slice(0, 600);
}

// ---------- clustering: atoms -> story events ----------
function buildStory(atoms) {
  const out = [];
  // A Claude result can arrive after several other calls. Attribute it to its
  // invocation even when two commands have identical text.
  const failedCalls = new Set(atoms.filter(a => a.kind === 'fail' && a.toolId).map(a => a.toolId));
  let cluster = null;
  const flush = () => { if (cluster) { out.push(cluster); cluster = null; } };
  let lastTs = 0;

  for (const a of atoms) {
    if (a.kind === '_thinking') continue; // folded into durations
    if (lastTs && a.ts - lastTs > GAP_MIN_MS) { flush(); out.push({ kind: 'gap', ts: a.ts, durationMs: a.ts - lastTs }); }
    lastTs = a.ts || lastTs;

    const clusterable = a.kind === 'work' || a.kind === 'web' || a.kind === 'edit' || a.kind === 'check';
    if (clusterable) {
      const step = { human: a.human, cmd: a.cmd };
      if (failedCalls.has(a.toolId)) step.failed = true;
      if (cluster && cluster.kind === a.kind && !!cluster.indent === !!a.indent && a.ts - cluster.lastTs <= CLUSTER_WINDOW_MS) {
        cluster.steps.push(step);
        if (a.humanTitle) cluster.title = a.humanTitle;
        cluster.lastTs = a.ts;
      } else {
        flush();
        cluster = { kind: a.kind, ts: a.ts, lastTs: a.ts, indent: a.indent, title: a.humanTitle, toolId: a.toolId, steps: [step] };
      }
      continue;
    }
    flush();
    out.push({ kind: a.kind, ts: a.ts, title: a.title, body: a.text, steps: a.steps, toolId: a.toolId, messageId: a.messageId, providerIssue: a.providerIssue, options: a.options, askId: a.askId, askMode: a.askMode, questionId: a.questionId, questionIndex: a.questionIndex, multiSelect: a.multiSelect, exitCode: a.exitCode, indent: a.indent, chips: a.chips, planItems: a.planItems, images: a.images, attachments: a.attachments, answered: a.answered, answeredWith: a.answeredWith, cancelled: a.cancelled, requiresResult: a.requiresResult, reportCandidate: a.reportCandidate });
    if (a.turnId) out.at(-1).turnId=a.turnId;
    if (a.answeredAt != null) out.at(-1).answeredAt = a.answeredAt;
  }
  flush();

  for (const ev of out) {
    if (ev.steps && ev.kind !== 'fail') {
      ev.title ||= ev.kind === 'work' ? humanizeCluster(ev.steps.map(s => s.cmd || '')) :
                 ev.kind === 'web' ? 'Looked things up online' :
                 ev.kind === 'edit' ? 'Made changes to the code' : 'Ran the checks';
      const dur = ev.lastTs > ev.ts ? Math.max(1, Math.round((ev.lastTs - ev.ts) / 1000)) + 's' : '';
      ev.meta = ev.steps.length === 1 ? dur : ev.steps.length + ' steps' + (dur ? ' · ' + dur : '');
    }
  }
  // note/report bodies KEEP their markdown — the story view renders it (tables/headings/code as
  // rich content, web/story-view.js renderMarkdown). Only tool/XML noise is stripped. fail/sub
  // stay de-markdowned: they're clipped one-liners, not documents.
  for (const ev of out) {
    if (!ev.body) continue;
    if (ev.kind === 'note' || ev.kind === 'report') ev.body = cleanRich(ev.body);
    else if (ev.kind === 'sub' || ev.kind === 'fail') ev.body = deMd(ev.body);
  }
  // Promote each agent turn's FINAL 'note' to 'report' so EVERY historical report gets the listen
  // control, not just the newest (operator: "voice report should appear in all history reports").
  // Current Claude uses stop_reason; Codex tags final/final_answer. Only legacy unphased text needs
  // the next-operator/tail inference; explicit tool_use/commentary must remain a note at a live tail.
  for (let i = 0; i < out.length; i++) {
    if (out[i].kind !== 'note' || out[i].reportCandidate === false) continue;
    let j = i + 1;
    while (j < out.length && out[j].kind === 'gap') j++;
    if (j >= out.length || out[j].kind === 'you') out[i].kind = 'report';
  }
  for (const event of out) delete event.reportCandidate;
  return out;
}

// Rich-body cleaner (replaces deMd for note/report — operator: "story view is not displaying
// reports with table or rich content"): PRESERVE the markdown for the client to render; strip only
// XML/tool tags (<tool_use_error> etc), and only OUTSIDE code — a fenced sample's JSX or an inline
// `<base href>` mention is content, not noise. The client escapes everything before rendering
// (common.js renderMarkdown), so what survives here is safe either way.
function stripTagsOutsideCode(s) {
  return String(s).split(/(```[\s\S]*?(?:```|$))/).map((seg, i) => {
    if (i % 2) return seg; // inside a ``` fence
    return seg.split(/(`[^`\n]*`)/).map((sp, j) => (j % 2 ? sp : sp.replace(/<\/?[a-z_][^>]*>/gi, ''))).join('');
  }).join('');
}
function cleanRich(s) {
  return stripTagsOutsideCode(String(s || '')).replace(/\n{3,}/g, '\n\n').trim();
}

// F10/F11: strip XML tags + light de-markdown so agent reports read as prose, not source.
function deMd(s) {
  let t = String(s || '');
  t = t.replace(/<\/?[a-z_][^>]*>/gi, '');                                  // <tool_use_error> etc
  t = t.replace(/^\s*\|?\s*:?-{2,}[-:| ]*$/gm, '');                       // table rules
  t = t.replace(/^\s*\|(.+)\|\s*$/gm, (m, row) => row.split('|').map((c) => c.trim()).filter(Boolean).join(' — '));
  t = t.replace(/^#{1,6}\s*/gm, '');                                        // headings
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1'); // bold/code markers
  t = t.replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

function textOf(c) { return typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => x.text || '').join('\n') : ''; }
function firstLines(s, n) { return String(s || '').split('\n').slice(0, n).join(' · ').slice(0, 300); }

function detectFormat(firstLine) {
  try { const j = JSON.parse(firstLine); return j.payload !== undefined ? 'codex' : 'claude'; } catch { return 'claude'; }
}

function parseSessionLog(jsonlText) {
  const lines = String(jsonlText).split('\n').filter(Boolean);
  if (!lines.length) return [];
  const fmt = detectFormat(lines[0]);
  const atoms = fmt === 'codex' ? atomsFromCodex(lines) : atomsFromClaude(lines);
  return storyFromAtoms(atoms);
}

// The same adapters own batch and incremental parsing. Keep invocation/message identity and
// authoritative question answers across appends; rebuilding from only the new lines loses them.
export function createSessionLogParser() {
  let reader;
  return {
    append(record) {
      reader ||= record.payload !== undefined ? codexAtomReader() : claudeAtomReader();
      reader.append([record]);
    },
    events: () => storyFromAtoms(reader?.atoms || []),
    snapshot: () => reader?.snapshot() || {},
  };
}

function storyFromAtoms(atoms) {
  const out = buildStory(atoms);
  let pending = [];
  for (const row of out) {
    if (row.indent) continue;
    if (row.kind === 'you') {
      const update = answerUpdate(row.body);
      if (update) { row.replyAnswers = [update]; continue; }
    }
    if (row.kind === 'ask' && row.askMode === 'async') {
      if (pending.length && pending[0].askId !== row.askId) {
        resolveQuestionRows(pending, null);
        pending = [];
      }
      pending.push(row);
    } else if (pending.length && row.kind === 'you' && !/^\s*\[Supervisor\]/i.test(row.body)) {
      resolveQuestionRows(pending, row);
      pending = [];
    }
  }
  // Legacy S7 compatibility: an ask followed by operator input was inferred answered. Modern Claude
  // carries authoritative results: an unrelated steering message cannot answer its remaining questions.
  for (let i = 0; i < out.length; i++) {
    if (out[i].kind !== 'ask' || out[i].askMode === 'async' || out[i].answered || out[i].requiresResult) continue;
    const reply = out.slice(i + 1).find((e) => e.kind === 'you' && !e.replyAnswers?.[0]?.updated);
    if (reply) {
      out[i].answered = true;
      out[i].answeredWith = String(reply.body || reply.title || '').split('\n')[0].slice(0, 60);
    }
  }
  for (const event of out) delete event.requiresResult;
  // F8: gap titles (needs `answered` above)
  for (let i = 0; i < out.length; i++) {
    if (out[i].kind !== 'gap') continue;
    const mins = Math.max(1, Math.round((out[i].durationMs || 0) / 60000));
    const prev = out.slice(0, i).reverse().find((e) => e.kind !== 'gap');
    out[i].title = `quiet for ${mins >= 60 ? Math.round(mins / 6) / 10 + ' hr' : mins + ' min'}` +
      (prev && prev.kind === 'ask' && !prev.answered && !prev.closed ? ' — parked until you answer' : '');
  }
  return out;
}

// ---------- round windowing (used by story_api's default view; pure so it's testable) ----------
// A ROUND is an operator request whose turn REACHED a completed report. An operator message sent
// while the agent is still working (no report after it yet) belongs to the IN-FLIGHT round and does
// NOT count — so the default 1-round window always shows the previous completed exchange too:
// last answered request → its report → the new request → the live work (operator, 2026-07-16:
// "when a user sends a new request and the agent is still working, we should not consider that as
// one round"). Supervisor-prefixed messages are machine steering, never boundaries.
const SUPERVISOR_RX = /^\s*\[supervisor\]/i;
function isOperatorYou(e) {
  return e.kind === 'you' && !e.indent && !SUPERVISOR_RX.test(e.body || e.title || '');
}
// Operator messages that already have a report somewhere after them (their round completed).
function completedRoundStarts(events) {
  let lastReport = -1;
  for (let i = events.length - 1; i >= 0; i--) if (events[i].kind === 'report' && !events[i].indent) { lastReport = i; break; }
  const idx = [];
  for (let i = 0; i < lastReport; i++) if (isOperatorYou(events[i])) idx.push(i);
  return idx;
}
// Keep events from the Nth-from-last COMPLETED round onward (the in-flight suffix rides along).
function trimToRecentRounds(events, rounds) {
  if (!rounds) return { events, trimmed: false };
  const counted = completedRoundStarts(events);
  if (counted.length <= rounds) return { events, trimmed: false };
  return { events: events.slice(counted[counted.length - rounds]), trimmed: true };
}

export {
  parseSessionLog, classifyCommand, humanizeCmd, buildStory, atomsFromCodex, atomsFromClaude,
  isOperatorYou, completedRoundStarts, trimToRecentRounds,
};
