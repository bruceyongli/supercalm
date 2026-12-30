import { reportPage } from './report_theme.js';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { stat, open, writeFile, readdir, mkdir, readFile, realpath } from 'node:fs/promises';
import { cleanFileReference, downloadBreadcrumbs, sessionFileLink } from '../web/file-reference.js';
import { artifactReference, assistantText, canReference, listedSibling, normalizeSessionFileRequest, relocatedPath } from './artifact_locations.js';
import { withSessionArchiveLock } from './archive_lock.js';
import { remoteSession, EXECUTION_NODE } from './execution_identity.js';
import { nodeForSession, executionRequest, assertExecutionAvailable } from './execution_routing.js';
import { assertExecutionSessionCheckout, commitId } from './execution_launch_home.js';
import { defaultExecutionNode } from './execution_transport.js';
import { storageMaintenanceFor, assertStorageSessionAvailable, assertStorageLaunchAvailable, storageRecoveryGate, storageBranchCheckpointAllows, storageBranchEvidenceValid } from './storage_maintenance.js';
import { prepareOperatorResume, resumeDependencies } from './operator_resume.js';
import { isContinuation, legacyContinuation, localResume, localRoot, sessionLogFile, originalSessionLog, sessionArtifactRoot, continuationNativeEnv, continuationCodexSessions } from './storage_continuation.js';
import { openDeviceLog } from './device_files.js';
import { assertLiveStorage, liveStorageConfig, liveStorageStatus, sameStoragePath, expectedStoragePath, logicalStoragePath } from './live_storage.js';
import { restoreArchivedWorktree } from './archive_transfer.js';
import { existsSync, statSync, realpathSync, createReadStream } from 'node:fs';
import { extname, join, basename, dirname, normalize, isAbsolute, sep, relative } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { parkVerdict } from './park.js';
import { writeManifest, readManifest, verifyResume } from './launch_contract.js';
import { detectSessionError, classifyErrorType } from './agents/supervisor/session_errors.js';
import { TMUX, DATA_DIR, SELF_URL, DEFAULT_AUTONOMY, AUTONOMY_LEVELS, ROOT, BOOT_ID } from './config.js';
import { TOOLS, SESSION_TOOL_PATH as TOOL_PATH } from './session_tools.js';
import { effortsForModel, defaultEffortForModel } from './model_efforts.js';
import * as store from './store.js';
import { bus } from './bus.js';
import { id, slug, now, shquote, stripAnsi, fileDisposition } from './util.js';
import { attachmentName, storageName, textWithAttachmentBlock } from './upload_names.js';
import { deviceAttachmentDir, ensureDeviceAttachmentDir, findAttachment } from './session_attachments.js';
import { route, json, readJson } from './server.js';
import { markTyping } from './operator_presence.js';
import { CLAUDE_SURVEY_RX, askSubmitStepPending, terminalQuestionPrompt, trustConfirmKeys, clearHookState } from './detect_classify.js';
import { getClaudeLifecycle, clearClaudeAttention, clearClaudeLifecycle, claudeTerminalFrame, claudeBackgroundWork, claudeHasBackgroundWork } from './claude_lifecycle.js';
import { summarize, completionText, completionAttention } from './summarize.js';
import { resolveClaudeEnv } from './authmode.js';
import { assertAgyCliLoggedIn } from './auth/agy_cli.js';
import { ensureAgyStatuslineHook } from './agy_statusline.js';
import { cleanModelId, isNativeModel, modelDisplayLabel, modelSupportsFast, routeForModel, listProxyModels } from './model_catalog.js';
import { projectSession, sessionStatusPayload } from './session_projection.js';
import { providerIssue as readProviderIssue, providerIssueMessage, providerRetryMatches, detectProviderIssue } from './provider_status.js';
import { generateSessionMap, getSessionMap, sessionMapOptions } from './session_map.js';
import { getSessionSpace, ensureSessionSpace, sourceSliceFor, startSpaceBuilder, kickLabels } from './session_space.js';
import { labelStats, setLabeling, labelConfig, setLabelConfig } from './session_labels.js';
import { subscriptionStatus } from './usage_collect.js';
import { clearSessionLimit, getSessionLimit, markSessionLimitTriggered, setSessionLimit, usageForSession } from './usage_store.js';
import { buildAgentTimelinePayload } from './agui_session.js';
import { flagOn } from './flags.js';
import { claudeSettingsPath, claudeSupportsPromptSnapshot, codexNotifyArg } from './hookcfg.js';
import { getContext, saveContextEdit, generateContext, contextBlock } from './context_doc.js';
import { preflightSpec, composeTask, getPreflight } from './agents/preflight.js';
import { retrieveLessons, formatLessons, noteLessonReuse } from './lessons.js';
import { formatProjectStandards, noteStandardsUsed } from './agents/supervisor/project_memory.js';
import { listWiki, readWiki, searchWiki, rebuildWiki } from './wiki.js';
import { pickRolloutByUuid, codexRolloutFiles } from './codex_rollouts.js';
import { assertNativeIdentity } from './execution_bundle.js';
import { bindCodexLaunchTranscript } from './codex_transcript_binding.js';
import { findClaudeLog, claudeResumeId, claudeSlug } from './claude_transcripts.js';
import { createClaudeInputReceipt } from './claude_input_receipt.js';
import { createCodexInputReceipt } from './codex_input_receipt.js';
import { latestCodexRootTurn } from './codex_turn.js';
import { goalObjective, terminalGoalObjective, confirmGoalReplacement, prepareCodexComposer } from './codex_goal.js';
import { codexPaste } from './codex_composer.js';
import { skipCodexUpdate } from './codex_update_prompt.js';
import { stashClaudeComposer, normalizeClaudeInputScreen, CLAUDE_COMPOSER_FOOTER, claudePaste, claudePasteReady } from './claude_composer.js';
import { adaptClaudeLaunch } from './claude_launch.js';
import { validatePi, preparePi, piEditor, piReceipt, claimPiTurn } from './pi_adapter.js';
import { waitForAgentStartup } from './agent_change_startup.js';
import { createAgentChanges, agentIntervals, agentManifest, agentInstructions, historyMatches } from './session_agents.js';
import { exclusiveBinding, nativeBinding } from './device_history.js';
const isStudioSession = sid => !!store.db.prepare("SELECT 1 FROM events WHERE session_id=? AND type='studio-base' LIMIT 1").get(sid);
import { observeClaudeActivity, claudeAttentionKey } from './claude_activity.js';
import { claudeDurableActivityAt } from './claude_activity_store.js';
import { nativeWorkActivity, restoringWaiting } from './session_recovery_activity.js';
import { repairRebootRecency } from './session_recency_repair.js';
import { originalTaskSeed } from './resume_seed.js';
import { assertDiskHeadroom } from './disk_pressure.js';
import { assertResourceHeadroom, sampleHostResources } from './resource_usage.js';
import { assertSessionNotCleaning } from './session_cleanup_lock.js';
import { wikiMcpToken } from './mcp.js';
import { helperEnabled, getHelpers, setHelpers } from './project_helpers.js';
import { isolatedReleaseBase } from './project_release_guard.js';
import { deployContract, projectRepositoryPaths, selfDeployProject } from './release_monitor.js';
import { requiresControllerGuard } from './release_contract.js';
import { chatJson } from './llm.js';
import { childSessionTitle, cleanSessionTitle, fallbackSessionTitle, titleContext } from './session_title.js';
import { gitOut } from './git.js';
import { ensureWorktree, isolatedWorktreeForLaunch, removeWorktree, worktreePathFor, branchFor } from './worktrees.js';
import { isolationResumeBlocked } from './resume_policy.js';
import {
  attentionUnreadCount,
  clearAttentionDismissal,
  createAttentionReport,
  getAttentionDismissal,
  getLatestAttentionReport,
  markAttentionReportRead,
} from './attention_store.js';
import { initialMonitorLastChange, observeMonitorSnapshot } from './session_monitor_state.js';
import { prepareProjectDirectory } from './project_init.js';
import { cleanupTemporaryProject, sweepTemporaryProjects } from './project_cleanup.js';
import {
  cleanupSessionStorage,
  prepareSessionStorage,
  sessionStorageEnv,
  sessionStoragePaths,
  sweepSessionStorage,
} from './session_storage.js';
import { agentInputReady, askMenuTypeDigit, codexInputOverlay, operatorInputBlockMessage, operatorInputPlan, pendingComposerDraft } from './agent_input_ready.js';
import { serializeAgentInput, createAgentSubmission } from './agent_submit.js';
import { settingsFrame } from './codex_live_settings.js';
import { createCodexSettingsQueue } from './codex_settings_queue.js';
import { artifactPrefix, artifactMention, outputNames, relativeArtifact } from './relative_artifacts.js';
import { escapeHtml } from '../web/common.js';
import { hasApprovedRenderedEntry, renderedFileMeta, serveRenderedFile } from './file_render.js';
import { storedFileInfo, storedFileRead } from './stored_file.js';
import { audioContentTypes, streamMediaFile } from './file_media.js';
import { sweepScratchJobs } from './scratch_jobs.js';
import { confirmTerminalChoice } from './terminal_confirm.js';
import { sweepLocalBuildJobs } from './local_build_jobs.js';
import { flushTerminalTail, watchTerminalTail, stopTerminalTail } from './terminal_tail.js';
import { createTerminalPipeRepair } from './terminal_pipe.js';
import { terminalSnapshot } from './terminal_snapshot.js';
import { refreshCodexQuestions, resolveCodexQuestion } from './codex_questions.js';
import { answerUpdate, asyncAnswerText, questionAnswers, storedQuestion } from './codex_question.js';
import { createSessionLiveness, confirmedMissing, sessionHealthError } from './session_liveness.js';

const exec = promisify(execFile);
// timeout/killSignal so a wedged tmux call can never stall the poll/tail loops.
const X = { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 8000, killSignal: 'SIGKILL' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Agent TUIs (codex/claude/agy) absorb a trailing Enter sent immediately after the
// pasted text; a brief pause lets the composer register the text so Enter submits.
const SUBMIT_DELAY_MS = Number(process.env.AIOS_SUBMIT_DELAY || 320);
const AUTH_GRACE_MS = Number(process.env.AIOS_AUTH_GRACE || 120000); // post-relaunch window where replayed 401s are ignored
const RESUME_INPUT_READY_MS = Number(process.env.AIOS_RESUME_INPUT_READY_MS || 30_000);
const POLL_MS = 1500;
const TAIL_MS = 250;
const TERMINAL_SNAPSHOT_LINES = Math.max(200, Math.min(20000, Number(process.env.AIOS_TERMINAL_SNAPSHOT_LINES || 6000)));
const TERMINAL_LOG_MAX_BYTES = Math.max(32 * 1024, Math.min(4 * 1024 * 1024, Number(process.env.AIOS_TERMINAL_LOG_MAX_BYTES || 512 * 1024)));
const LIMIT_CHECK_MS = Number(process.env.AIOS_USAGE_LIMIT_CHECK_MS || 15000);
const RUNTIME_HEARTBEAT_MS = Math.max(5000, Number(process.env.AIOS_SESSION_HEARTBEAT_MS || 15000));
const BOOT_RECOVERY_MAX_ATTEMPTS = Math.max(1, Number(process.env.AIOS_BOOT_RECOVERY_MAX_ATTEMPTS || 3));
const QUOTA_CACHE_MS = Number(process.env.AIOS_USAGE_QUOTA_CACHE_MS || 30000);
const ATTACHMENT_MAX_BYTES = Number(process.env.AIOS_ATTACHMENT_MAX_BYTES || 24 * 1024 * 1024);
const ASSET_PREVIEW_CHARS = Number(process.env.AIOS_ASSET_PREVIEW_CHARS || 360);
const ASSET_PREVIEW_READ_BYTES = Number(process.env.AIOS_ASSET_PREVIEW_READ_BYTES || 8192);
const TIMELINE_TERMINAL_LINES = 80;
const TIMELINE_TEXT_LIMIT = 12000;
const TIMELINE_DIFF_LIMIT = 360000;
const RESIZE_CLIENT_TTL_MS = Number(process.env.AIOS_RESIZE_CLIENT_TTL_MS || 15000);
const RESIZE_INTERACTIVE_MS = Number(process.env.AIOS_RESIZE_INTERACTIVE_MS || 30000);
const RESIZE_MAX_CLIENTS = Number(process.env.AIOS_RESIZE_MAX_CLIENTS || 24);
const SHELLS = new Set(['zsh', 'bash', 'sh', '-zsh', '-bash', 'fish', 'login']);
// A freshly (re)launched pane sits at the shell for a beat while `. launch.sh` execs the agent (gotcha
// #8). The poll loop must NOT mark it exited during that window on the SHELLS check, or a resume/model-
// switch can freeze the session at 'exited' (the poll loop then skips it forever — `status != 'exited'`).
// Only a shell that persists PAST this grace means the agent truly exited to a prompt.
const LAUNCH_GRACE_MS = Number(process.env.AIOS_LAUNCH_GRACE_MS || 20000);
// Claude quota auto-fallback: when a claude session on a claude-NATIVE model (Anthropic account) hits the
// rate/quota wall (429), reroute it to a fleet-served model (different quota) and relaunch-continue, ONCE.
// Mirrors the codex ChatGPT-cap fallback below. Off with AIOS_CLAUDE_QUOTA_FALLBACK=0.
const CLAUDE_QUOTA_FALLBACK = process.env.AIOS_CLAUDE_QUOTA_FALLBACK !== '0';
const CLAUDE_QUOTA_FALLBACK_MODEL = process.env.AIOS_CLAUDE_QUOTA_FALLBACK_MODEL || 'gpt-5.6-sol';
const CLAUDE_QUOTA_STREAK = Number(process.env.AIOS_CLAUDE_QUOTA_STREAK || 2); // consecutive rate_limit polls before firing
const BOOL_TRUE = new Set(['1', 'true', 'yes', 'on']);
const CHILD_SESSION_HYGIENE = `<aios_session_hygiene>
If you start another AIOS session for a subtask or test, do not register an ad-hoc persistent project.
Use POST $AIOS_URL/api/session/$AIOS_SESSION_ID/child. Omit temporary_project to share this project;
set temporary_project=true for an isolated disposable test. AIOS owns and automatically removes that
temporary project and its managed folder when its sessions finish. After collecting a child result,
POST $AIOS_URL/api/session/<child-id>/kill so its lifecycle is complete. Do not leave test-project
cleanup for the operator.

Give every helper a short, user-readable name describing its specific job, in the operator's language:
2–5 words or about 4–12 Chinese characters, e.g. "Mobile layout review", "Login regression", "手机端验收".
Do not use agent numbers, UUIDs, model names, or internal snake_case identifiers as the display name.
For /child, send {"name":"short job name","task":"complete instructions"}; name is separate from task.
For the generic /api/session endpoint, use agent_name with parent_session_id (or the parent header).
For native CLI helpers, use the supported name/description field and the same readable name in reports.
Report helper results back to the initiating agent; do not turn routine internal coordination into
duplicate operator questions. This naming rule does not grant permission to spawn additional agents.

All disposable files, QA screenshots, downloads, and test output must go under $AIOS_SESSION_TMPDIR.
For browser QA use node "$AIOS_SCRATCH_RUN" -- <test command>. Inside the child process create
each browser user-data directory, trace and video beneath its fresh AIOS_JOB_TMPDIR. Resolve that
variable in the child, not in the parent shell. Do not accumulate per-round profiles or reuse a
personal browser profile. Export required evidence before the job exits. If a reusable temporary
fixture must survive separate commands, mark it with .aios-keep and remove it when done.
Anything the operator needs to open after the session belongs under $AIOS_SESSION_ARTIFACTS instead.
Link each deliverable using its full expanded artifact path in the report. If you also export a
copy to Downloads, save the same folder under $AIOS_SESSION_ARTIFACTS/Downloads/ and keep the
Story link pointed at the session artifact. Include the link in progress updates too, even when
also describing a Finder path with arrows. For HTML reports, keep
relative assets with the page in a dedicated subfolder and link the entry page.
For a browser link to a session file use open=1. The raw=1 endpoint is for reading source bytes.
When the operator wants to use a web app, serve its interactive UI on a dedicated loopback
port, then run node "$AIOS_SHARE_APP" http://127.0.0.1:PORT/path [minutes, up to 120].
GET $AIOS_URL/api/session/$AIOS_SESSION_ID/live-preview for the installed CLI and module.
Share the returned /aios link and expiry. Keep the server and publisher alive. Verify real
interactions and live data. Only the app's GET routes are shared. Never expose keys or other
services. Use shareLivePreview only when a view-only image stream is requested.
Use a dark background by default for reports, HTML pages and visual deliverables unless the user
or business requirements call for another theme. Set color-scheme: dark and inline dark html/body
backgrounds before loading assets, including during loading and overscroll. Keep text readable.
For a required custom/light HTML theme, add data-supercalm-theme="original" to the html element.
Never create ad-hoc files or folders directly in $HOME. AIOS provides these dedicated locations and
sweeps them when a session ends; create permanent projects through AIOS rather than under home yourself.
Reuse an existing repository through an isolated git worktree instead of cloning the same repo for
every test. For read-only inspection without history requirements, prefer a shallow clone; fetch full
history when the task actually needs it. Disposable clones belong in $AIOS_SESSION_TMPDIR, and you
must remove your own disposable clones/build copies after their last use rather than accumulating
them until this long-running session ends. Check available disk space before large downloads/builds;
if space is low, stop new bulk writes and report it. Never delete another session's files to make room.
For local-SSD execution devices, build in the existing local checkout; do not copy the repository or
dependencies again merely to build. Keep all hot build inputs/caches on this Mac. Remove disposable
outputs/caches after publishing the required artifacts, but keep source, Git and live native history.
Only for legacy network-backed workspaces, use: node "$AIOS_SCRATCH_RUN" --build --output dist -- <command> <args>.
Replace dist with the actual relative output path; repeat --output for multiple outputs. Run from the
repository root. The runner copies dirty/untracked source plus node_modules to local SSD, runs there,
publishes declared outputs/logs back to AIOS_SESSION_ARTIFACTS, and deletes ALL local build inputs,
dependencies and caches on success or failure. There is no persistent local build cache. Ignored inputs
other than node_modules require --include (e.g. --include .env.production). Alternatively write outputs
to $AIOS_BUILD_OUTPUT inside the build command. Do not deploy, edit source, or run watch/dev servers in
this disposable snapshot; Git metadata is not copied. A pending transfer/active worker is not finalized:
keep the only output copy until automatic recovery completes. Never clean another job yourself.
Guarded package build/release commands also accelerate same-volume public-to-dist asset copies on
macOS. Do not replace asset copies with hardlinks to source files: outputs must remain independent.
Direct finite tools in legacy network workspaces should use the build runner; the coding CLI itself is not patched.
For other disposable test/download jobs, use: node "$AIOS_SCRATCH_RUN" -- <command> <args>.
It supplies a fresh job TMPDIR / AIOS_JOB_TMPDIR, cleans completed successful jobs, and retains failed
jobs for 24 hours. Save durable results under AIOS_SESSION_ARTIFACTS before the command exits.
Detached workers or open files protect a job from cleanup. Do not create repeated untracked build
copies in the session temp root; use this job runner, and reuse one working copy where possible.

Before declaring a release blocked, GET $AIOS_URL/api/session/$AIOS_SESSION_ID/release-context
and read context.workflow. AIOS_NO_DEPLOY protects direct deployment from isolated sessions.
Its presence alone never establishes that the project cannot ship. Its absence grants no permission.
For operator-authorized releases use the project's reviewed workflow without routine reconfirmation.
Commit and verify the intended source first. Never publish from a stale branch.
For self_integration only, the operator's request to fix or update SuperCalm includes testing,
release and live verification unless they asked to hold or review first. The standing instruction
covers subsequent fixes. Never assume it expires per build. Use the current session's workflow.check
and workflow.submit with POST, then GET workflow.status until GREEN. The controller handles execution
devices, exact Git imports and local checks. Correct routine test, storage or connection failures
without asking for permission again. Never clear a safety hold, modify privileges or skip checks.
Use /integrate only for AIOS itself. For reviewed_package, from the declared package directory run
<release_runner.node> <release_runner.script> --check npm run <reviewed-script> to verify without
publishing. After verification use the same runner without --check. It revalidates the live contract
and supplies DEV_VARS to that command only. For repository, check the project's own release process.
Missing AIOS package automation alone does not forbid a repository workflow. Keep working on independent
checks and name the actual failing prerequisite or denied command. Never unset isolation flags, change
sessions to evade them, bypass a refusal or repository gate, or change release policy without authority.

Before starting memory-heavy local models, video/dataset batches or parallel browser tests, check
GET $AIOS_URL/api/product/resources. If it is still sampling, wait for the result. Under warning or
critical host pressure, defer new heavy work; do not retry in a tight loop. Run at most one heavy
batch per session at a time, reuse services, and stop only your own temporary workers after use.
Do not open interactive sign-in flows from unattended retry loops. Authentication-required is a
blocked condition to report once, not a reason to repeatedly launch another browser or CLI.
</aios_session_hygiene>`;

// in-memory registry of live sessions: id -> { id, tmux, logFile, offset, subscribers, lastHash, lastChange }
const reg = new Map();
const repairTerminalPipes = createTerminalPipeRepair({ tmux, async logTarget(entry) {
  const config=liveStorageConfig(), file=entry.logFile;
  if (!config || expectedStoragePath(file,config) === file) return file;
  try { await assertLiveStorage(file,config); return file; }
  catch(e){ if (e.code!=='storage-unavailable') throw e; }
  return openDeviceLog(entry.id); // new bytes only; never truncate or overlay the archive
}, onRepair(entry) {
  // Bytes emitted while the logger was disconnected cannot be replayed. Existing
  // viewers reconnect for the current tmux screen, then continue on the repaired tap.
  stopTerminalTail(entry);
  const viewers = [...entry.subscribers];
  entry.subscribers.clear();
  for (const res of viewers) { try { res.end(); } catch { res.destroy(); } }
  console.log(`[aios] terminal output pipe restored (${entry.id})`);
} });
const pendingLaunches = new Map(); // sid -> cancellation ticket while preflight/worktree/tmux runs
const pendingResumes = new Map(); // sid -> one shared relaunch promise; prevents overlapping model/settings restarts
// A binding or history update can change revision while the old reason is still
// operator-stop. Only a newer Stop/Kill should cancel an explicit continuation.
const stopIntents = new Map();
const stopIntent = sid => stopIntents.get(sid);
const resizeClients = new Map();
// sid -> "COLSxROWS" last applied to the tmux window, so /resize skips redundant resize-window execs.
// Cleared in startPane() when a pane is (re)created, so a resumed/fresh pane always gets re-sized.
const resizeApplied = new Map();

const FORMAT_BY_MIME = {
  'image/jpeg': 'JPG',
  'image/png': 'PNG',
  'image/gif': 'GIF',
  'image/webp': 'WEBP',
  'image/svg+xml': 'SVG',
  'application/pdf': 'PDF',
  'application/json': 'JSON',
  'text/plain': 'TXT',
  'text/csv': 'CSV',
  'text/markdown': 'MD',
  'audio/mpeg': 'MP3',
  'audio/ogg': 'OGG',
  'audio/opus': 'OPUS',
  'audio/wav': 'WAV',
  'video/mp4': 'MP4',
  'application/zip': 'ZIP',
};
const ATTACHMENT_CONTENT_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.ico': 'image/x-icon',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.md': 'text/markdown; charset=utf-8',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  ...audioContentTypes,
};

// Content types for the project-file viewer (GET /api/session/:id/file). Code/config files map to
// text/plain so the viewer's fetch().text() renders them and a direct open shows source (never executes).
const FILE_VIEW_CONTENT_TYPES = {
  ...ATTACHMENT_CONTENT_TYPES,
  '.svg': 'text/plain; charset=utf-8', // show SVG source, don't serve as executable image/svg+xml
};
const FILE_TEXT_EXTS = new Set([
  '.md', '.markdown', '.txt', '.text', '.json', '.jsonc', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.py', '.go', '.rs', '.rb', '.java', '.kt', '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.php', '.swift',
  '.css', '.scss', '.less', '.html', '.htm', '.xml', '.vue', '.svelte', '.yml', '.yaml', '.toml', '.ini',
  '.cfg', '.conf', '.env', '.sh', '.bash', '.zsh', '.fish', '.sql', '.csv', '.tsv', '.log', '.svg',
  '.gitignore', '.dockerignore', '.editorconfig', '.lock', '', // no-extension files (README, Makefile, Dockerfile)
]);
const FILE_IMAGE_RX = /^\.(png|jpe?g|gif|webp|avif|bmp|ico)$/;
const FILE_VIDEO_RX = /^\.(mp4|m4v|mov|webm|ogv)$/;
const FILE_VIEW_MAX_BYTES = 2 * 1024 * 1024;
const FILE_LIST_MAX = 200;
const FILE_SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.cache', 'vendor', '.aios', 'coverage', '.venv', '__pycache__']);

// Root a session's files are confined to — its isolated worktree if it has one, else the project cwd
// (same resolution startPane() uses). Without the worktree_path fallback, an isolated session's file
// browser + diffs would show the WRONG tree (the shared main checkout, not what the agent is editing).
function projectFileRoot(s) {
  const project = s?.project_id ? store.getProject(s.project_id) : null;
  return normalize(s?.worktree_path || project?.path || process.env.HOME || '/');
}
// Resolve a caller-supplied (relative or absolute) path and confine it to root — returns null on escape.
function resolveInRoot(root, p) {
  const base = normalize(root);
  const target = normalize(isAbsolute(p) ? p : join(base, p));
  if (target !== base && !target.startsWith(base + sep)) return null;
  return target;
}

function pathInside(root, target) {
  return target === root || target.startsWith(root + sep);
}

let tempFileRootsPromise = null;
async function tempFileRoots() {
  if (!tempFileRootsPromise) {
    tempFileRootsPromise = Promise.all([tmpdir(), '/tmp'].map(async (p) => {
      const raw = normalize(p);
      try { return [raw, normalize(await realpath(p))]; } catch { return [raw]; }
    })).then((roots) => [...new Set(roots.flat())]);
  }
  return tempFileRootsPromise;
}

// A session may display an artifact outside its assigned worktree only after that exact path appeared
// in its own messages/events/terminal. The outer scope is still constrained below to host temp, a
// registered same-project worktree, or a narrow directory the bound native transcript proves the
// session actually operated in. A model cannot turn the viewer into a general-purpose host file
// browser merely by printing an arbitrary path.
const sessionFileGrants = new Map();
const SESSION_FILE_GRANT_MS = 5 * 60 * 1000;
// Match Story's recent-history scan ceiling. Anything visible in the normal Story feed should be
// authorizable without a second whole-transcript pass; Full History uses the streaming fallback below.
const SESSION_FILE_EVIDENCE_TAIL_BYTES = Math.max(
  1024,
  Number(process.env.AIOS_SESSION_FILE_EVIDENCE_TAIL_BYTES || 32 * 1024 * 1024),
);
const SESSION_FILE_EVIDENCE_MS = 30 * 1000;
const sessionTranscriptEvidenceCache = new Map();
const sessionTranscriptEvidencePending = new Map();
const sessionOperatedRootsCache = new Map();
const sessionFullExecutionEvidenceCache = new Map();

function cacheSessionFileEvidence(cache, key, value, ttl = SESSION_FILE_EVIDENCE_MS) {
  cache.set(key, value);
  const timer = setTimeout(() => {
    if (cache.get(key) === value) cache.delete(key);
  }, ttl + 50);
  timer.unref?.();
  return value;
}

async function readFileTail(file, maxBytes = SESSION_FILE_EVIDENCE_TAIL_BYTES) {
  const st = await stat(file);
  const length = Math.min(st.size, maxBytes);
  const start = Math.max(0, st.size - length);
  const fh = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buffer, 0, length, start);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await fh.close();
  }
}

async function sessionTranscriptFiles(s) {
  const transcripts = [];
  if (s?.codex_uuid) {
    try {
      const rollout = pickRolloutByUuid(await codexRolloutFiles(continuationCodexSessions(s.id)), s.codex_uuid);
      if (rollout) transcripts.push(rollout);
    } catch {}
  }
  if (s?.claude_transcript) transcripts.push(s.claude_transcript);
  if (s?.agent_since && !remoteSession(s)) for (const h of agentIntervals(s.id)) if (h.file) transcripts.push(h.file);
  return [...new Set(transcripts)];
}

function addAbsoluteEvidencePath(list, value) {
  if (typeof value !== 'string' || !isAbsolute(value)) return;
  const path = normalize(value);
  if (!list.includes(path)) list.push(path);
}

// Extract only structured execution metadata, never workdir-looking prose. Codex records tool arguments
// as JSON in response_item/function_call rows; Claude records the effective cwd as a top-level field.
// Successful patch receipts additionally prove the exact files the session wrote.
function parseTranscriptExecutionEvidence(text, workdirs, writtenPaths) {
  for (const line of String(text || '').split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    addAbsoluteEvidencePath(workdirs, row?.cwd);
    const payload = row?.payload;
    if (row?.type === 'response_item' && payload?.type === 'function_call') {
      let args = payload.arguments;
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { args = null; }
      }
      if (args && typeof args === 'object') {
        const pending = [{ value: args, depth: 0 }];
        while (pending.length) {
          const { value, depth } = pending.pop();
          if (!value || typeof value !== 'object' || depth > 6) continue;
          for (const [key, child] of Object.entries(value)) {
            if (key === 'workdir' || key === 'cwd') addAbsoluteEvidencePath(workdirs, child);
            else if (child && typeof child === 'object') pending.push({ value: child, depth: depth + 1 });
          }
        }
      }
    }
    if (row?.type === 'event_msg' && payload?.type === 'patch_apply_end' && payload.success === true) {
      for (const path of Object.keys(payload.changes || {})) addAbsoluteEvidencePath(writtenPaths, path);
    }
  }
}

async function sessionTranscriptEvidence(s) {
  // Bind shared reads to this exact native conversation, not just the UI session.
  const key = JSON.stringify([s.id, s.codex_uuid || '', s.claude_transcript || '']);
  const cached = sessionTranscriptEvidenceCache.get(key);
  if (cached?.expires > Date.now()) return cached;
  const pending = sessionTranscriptEvidencePending.get(key);
  if (pending) return pending;
  const loading = (async () => {
    const evidence = { texts: [], files: [], complete: true, workdirs: [], writtenPaths: [] };
    for (const transcript of await sessionTranscriptFiles(s)) {
      try {
        const transcriptStat = await stat(transcript);
        const text = await readFileTail(transcript);
        evidence.texts.push(text);
        evidence.files.push(transcript);
        if (transcriptStat.size > SESSION_FILE_EVIDENCE_TAIL_BYTES) evidence.complete = false;
        parseTranscriptExecutionEvidence(text, evidence.workdirs, evidence.writtenPaths);
      } catch {}
    }
    // Remote reads can outlast the TTL. Start it when the result is ready, not
    // before I/O, so a completed slow read is not already expired on arrival.
    evidence.expires = Date.now() + SESSION_FILE_EVIDENCE_MS;
    return cacheSessionFileEvidence(sessionTranscriptEvidenceCache, key, evidence);
  })();
  sessionTranscriptEvidencePending.set(key, loading);
  try {
    return await loading;
  } finally {
    if (sessionTranscriptEvidencePending.get(key) === loading) sessionTranscriptEvidencePending.delete(key);
  }
}

async function streamMentionsFile(file, mentions, overlap) {
  let carry = '';
  const stream = createReadStream(file, { encoding: 'utf8', highWaterMark: 256 * 1024 });
  try {
    for await (const chunk of stream) {
      const text = carry + chunk;
      if (mentions(text)) return true;
      carry = text.slice(-overlap);
    }
  } catch {}
  return false;
}

async function sessionTranscriptMentionsFile(s, mentions, overlap) {
  const evidence = await sessionTranscriptEvidence(s);
  for (const text of evidence.texts) {
    if (mentions(text)) return true;
  }
  // Full History can expose links older than Story's normal 32 MB recent window. Search those bound
  // transcripts as a stream on demand, retaining only a path-sized overlap rather than a 200 MB string.
  if (!evidence.complete) {
    for (const file of evidence.files) {
      if (await streamMentionsFile(file, mentions, overlap)) return true;
    }
  }
  return false;
}

const SENSITIVE_SESSION_ROOT_NAMES = new Set(['.ssh', '.aws', '.gnupg', '.config', 'Library']);
function safeSessionOperatedRoot(root) {
  const value = normalize(root);
  const home = normalize(homedir());
  if (value === '/' || value === home || value === normalize(join(home, '..'))) return false;
  const homeRelative = relative(home, value);
  if (homeRelative && !homeRelative.startsWith(`..${sep}`) && homeRelative !== '..') {
    const first = homeRelative.split(sep)[0];
    if (SENSITIVE_SESSION_ROOT_NAMES.has(first)) return false;
  }
  return !['/etc', '/private', '/System', '/Library', '/Applications', '/usr', '/bin', '/sbin', '/var']
    .some((systemRoot) => pathInside(systemRoot, value));
}

// Tool workdirs are the portable provenance signal for secondary repositories. Resolve a Git workdir
// to its repository top-level; otherwise retain only that exact narrow directory. Broad home/system
// roots and credential/config areas are always excluded.
async function resolveSessionOperatedRoots(workdirs) {
  const roots = [];
  for (const raw of workdirs) {
    let workdir;
    try { workdir = normalize(await realpath(raw)); } catch { continue; }
    let root = workdir;
    const gitRoot = await gitOut(workdir, ['rev-parse', '--show-toplevel'], {
      maxBuffer: 128 * 1024,
      timeout: 2000,
    });
    if (!gitRoot.error && gitRoot.text) {
      try { root = normalize(await realpath(gitRoot.text.trim())); } catch { continue; }
    }
    if (safeSessionOperatedRoot(root) && !roots.includes(root)) roots.push(root);
  }
  return roots;
}

async function sessionFullExecutionEvidence(s) {
  const cached = sessionFullExecutionEvidenceCache.get(s.id);
  if (cached?.expires > Date.now()) return cached;
  const evidence = {
    expires: Date.now() + SESSION_FILE_GRANT_MS,
    workdirs: [],
    writtenPaths: [],
    roots: [],
  };
  for (const transcript of await sessionTranscriptFiles(s)) {
    const lines = createInterface({ input: createReadStream(transcript), crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        parseTranscriptExecutionEvidence(line, evidence.workdirs, evidence.writtenPaths);
      }
    } catch {}
  }
  evidence.roots = await resolveSessionOperatedRoots(evidence.workdirs);
  return cacheSessionFileEvidence(
    sessionFullExecutionEvidenceCache,
    s.id,
    evidence,
    SESSION_FILE_GRANT_MS,
  );
}

async function sessionOperatedRoots(s) {
  const cached = sessionOperatedRootsCache.get(s.id);
  if (cached?.expires > Date.now()) return cached.roots;
  const evidence = await sessionTranscriptEvidence(s);
  const roots = await resolveSessionOperatedRoots(evidence.workdirs);
  cacheSessionFileEvidence(
    sessionOperatedRootsCache,
    s.id,
    { expires: Date.now() + SESSION_FILE_EVIDENCE_MS, roots },
  );
  return roots;
}

async function sessionWroteExactFile(s, candidate, target = candidate) {
  const evidence = await sessionTranscriptEvidence(s);
  for (const raw of evidence.writtenPaths) {
    if (normalize(raw) === normalize(candidate)) return true;
    try {
      if (normalize(await realpath(raw)) === normalize(target)) return true;
    } catch {}
  }
  return false;
}

async function sessionExternalFileMatch(s, requested, candidate, target = '') {
  if (!(await sessionMentionsFile(s, requested, target || candidate))) return null;
  if (safeSessionOperatedRoot(dirname(candidate))
      && await sessionWroteExactFile(s, candidate, target || candidate)) {
    return { target: target || candidate, displayPath: requested, scope: 'session-write' };
  }
  for (const root of await sessionOperatedRoots(s)) {
    const compared = target || candidate;
    if (pathInside(root, compared)) {
      return { target: compared, displayPath: requested, scope: 'session-root' };
    }
  }
  const fullEvidence = await sessionFullExecutionEvidence(s);
  if (safeSessionOperatedRoot(dirname(candidate))
      && fullEvidence.writtenPaths.some((path) => normalize(path) === normalize(candidate))) {
    return { target: target || candidate, displayPath: requested, scope: 'session-write' };
  }
  for (const root of fullEvidence.roots) {
    const compared = target || candidate;
    if (pathInside(root, compared)) {
      return { target: compared, displayPath: requested, scope: 'session-root' };
    }
  }
  return null;
}

async function relativeExternalFileMatch(s, requested) {
  const matchesFor = async (roots) => {
    const matches = [];
    for (const root of roots) {
      const candidate = resolveInRoot(root, requested);
      if (!candidate) continue;
      let target = '';
      try { target = normalize(await realpath(candidate)); } catch {}
      if (target && !pathInside(root, target)) continue;
      if (await sessionMentionsFile(s, requested, target || candidate)) {
        matches.push({ target: target || candidate, displayPath: requested, scope: 'session-root' });
      }
    }
    return [...new Map(matches.map((match) => [match.target, match])).values()];
  };
  let unique = await matchesFor(await sessionOperatedRoots(s));
  if (unique.length === 0) {
    unique = await matchesFor((await sessionFullExecutionEvidence(s)).roots);
  }
  return unique.length === 1 ? unique[0] : null;
}

// Old Story links retained only the leaf of a Finder breadcrumb. Look for a
// unique copy in this session's dedicated export folder. Never enumerate the
// operator's Downloads, follow symlinks or guess after a partial scan.
async function savedDownload(s, requested) {
  const root = join(sessionArtifactRoot(s.id), 'Downloads');
  const physical = expectedStoragePath(root);
  if (await realpath(root).catch(() => '') !== physical) return null;
  let candidate;
  if (isAbsolute(requested)) {
    const rel = relative(join(homedir(), 'Downloads'), requested);
    if (!rel || rel.split(sep).some(part => part.startsWith('.'))) return null;
    candidate = join(root, rel);
  } else {
    if (basename(requested) !== requested || requested.startsWith('.')) return null;
    const matches = await outputNames(root, requested);
    if (matches.length !== 1) return null;
    candidate = matches[0];
  }
  if (!candidate) return null;
  const target = await realpath(candidate).catch(() => '');
  if (target !== join(physical, relative(root, candidate)) || !await sessionMentionsFile(s, candidate, target)) return null;
  return { target, displayPath: candidate, scope: 'session-artifact' };
}

// Cross-session links require an exact reference from the referring session.
// Never treat a cached render grant, a basename, a tool log or user input as
// a shared report. Only inspect assistant text bound to this native thread.
function reportedPath(path) {
  const variants = [...new Set([path, encodeURI(path), path.replaceAll(' ', '%20')])];
  return text => typeof text === 'string' && variants.some(needle => {
    let at = text.indexOf(needle);
    while (at >= 0) {
      const end = at + needle.length;
      if ((!at || /[\s(\x60"'<=\[]/.test(text[at-1]) || text.slice(Math.max(0,at-7),at)==='file://')
          && (end===text.length || /[\s\x60"')\]}>?,;:#，。；]/.test(text[end]))) return true;
      at = text.indexOf(needle,at+1);
    }
    return false;
  });
}

function boundReportMentions(s, matches) {
  if (!s.codex_uuid) return false;
  const rows = store.db.prepare('SELECT body FROM session_story_reports WHERE session_id=? AND native_id=? ORDER BY ts DESC');
  for (const {body} of rows.iterate(s.id, s.codex_uuid)) if (matches(body)) return true;
  return false;
}

export async function reportedArtifact(s, path) {
  const ref = artifactReference(path);
  if (!ref?.shareable || !s || s.execution_dormant || remoteSession(s) || s.id === ref.owner) return false;
  const matches = reportedPath(path);
  if (boundReportMentions(s, matches)) return true;
  const messages = store.db.prepare("SELECT text FROM messages WHERE session_id=? AND direction='out' AND instr(text,?)>0");
  for (const {text} of messages.iterate(s.id,ref.owner)) if (matches(text)) return true;
  const key = 'report\0' + s.id + '\0' + (s.codex_uuid || s.claude_transcript) + '\0' + path;
  if (sessionFileGrants.get(key) > Date.now()) return true;
  for (const file of await sessionTranscriptFiles(s)) {
    const stream = createReadStream(file, {encoding:'utf8'});
    const lines = createInterface({input:stream,crlfDelay:Infinity});
    try {
      for await (const line of lines) {
        if (!line.includes(ref.owner)) continue;
        if (assistantText(line).some(matches)) {
          cacheSessionFileEvidence(sessionFileGrants,key,Date.now()+SESSION_FILE_GRANT_MS,SESSION_FILE_GRANT_MS);
          return true;
        }
      }
    } catch { /* unreadable history cannot grant a link */ }
    finally { lines.close(); stream.destroy(); }
  }
  return false;
}

// Legacy scripts sometimes assembled the path at run time. Only recognize a
// small JSON output when an exact old-path handoff and a successful command
// in the owner's own native history independently attest to the same bytes.
// Do not issue a path grant here. Recheck the digest on each access.
async function verifiedMigrationReceipt(s, target, aliases) {
  if (!s.codex_uuid || !s.execution_transfer || !aliases.length || !target || !target.endsWith('.json')) return false;
  const stem = basename(target,'.json');
  if (!/^[\w-]{1,100}$/.test(stem)) return false;
  const info = await stat(target).catch(()=>null);
  if (!info?.isFile() || info.size > 1024*1024) return false;
  const bytes = await readFile(target).catch(()=>null);
  if (!bytes) return false;
  const sha = createHash('sha256').update(bytes).digest('hex');
  const rows = store.db.prepare(`SELECT m.text FROM sessions s JOIN messages m ON m.session_id=s.id
    WHERE s.project_id=? AND s.id<>? AND instr(m.text,?)>0`);
  const digest = new RegExp('^\\s+SHA(?:256)?[ :=]*'+sha+'\\b','i');
  let handedOff=false;
  for (const {text} of rows.iterate(s.project_id,s.id,sha)) {
    handedOff=aliases.some(path=>{
      const pos=text.indexOf(path);
      return pos>=0 && (!pos || /[\s(\x60"'<=\[]/.test(text[pos-1])) && digest.test(text.slice(pos+path.length));
    });
    if (handedOff) break;
  }
  if (!handedOff) return false;
  for (const file of await sessionTranscriptFiles(s)) {
    const stream = createReadStream(file,{encoding:'utf8'});
    const lines = createInterface({input:stream,crlfDelay:Infinity});
    try {
      for await (const line of lines) {
        if (!line.includes(sha)) continue;
        try {
          const {type,payload} = JSON.parse(line);
          const item = payload?.item;
          if (type==='event_msg' && payload.type==='item_completed' && item?.type==='CommandExecution' &&
              item.status==='completed' && item.exit_code===0 && JSON.parse(item.aggregated_output)?.[stem+'_sha256']===sha) return true;
        } catch { /* Only structured command receipts count. */ }
      }
    } catch { /* no evidence */ }
    finally { lines.close(); stream.destroy(); }
  }
  return false;
}

async function sessionMentionsFile(s, requested, target, aliasMention = null) {
  const key = `${s.id}\0${target}`;
  if ((sessionFileGrants.get(key) || 0) > Date.now()) return true;
  // Reuse a server-issued exact entry as durable mention evidence. This avoids
  // rescanning remote history for a previously opened report after a restart;
  // resolveSessionFile still checks today's project/artifact/realpath scope.
  if (hasApprovedRenderedEntry(s.id, target)) return true;
  const exportsRoot = join(sessionArtifactRoot(s.id), 'Downloads');
  const logical = logicalStoragePath(target);
  const download = pathInside(exportsRoot, logical) ? relative(exportsRoot, logical) : '';
  const needles = [...new Set([
    String(requested || ''),
    normalize(String(requested || '')),
    target,
    logical,
    ...(download ? [join(homedir(), 'Downloads', download), '~/Downloads/' + download] : []),
    target.startsWith('/private/tmp/') ? target.slice('/private'.length) : '',
  ].filter(Boolean))];
  const mentions = (text) => {
    const haystack = String(text || '');
    if (aliasMention?.(haystack)) return true;
    if (download && haystack.includes('→')) {
      for (const ref of downloadBreadcrumbs(haystack)) {
        if (ref.target === '~/Downloads/' + download) return true;
      }
    }
    return needles.some((needle) => {
      let at = haystack.indexOf(needle);
      while (at >= 0) {
        const after = haystack[at + needle.length];
        if (!after || /[\s\\"'`)\]}>?,;:#]/.test(after)) return true;
        at = haystack.indexOf(needle, at + needle.length);
      }
      return false;
    });
  };
  const mentionOverlap = Math.max(1024, ...needles.map((needle) => needle.length + 2));
  const evidence = [
    s.title, s.summary, s.question,
    ...store.recentMessagesFor(s.id, 500).map((m) => m.text),
    ...store.eventsFor(s.id, 1000).map((e) => e.payload),
  ];
  let found = evidence.some(mentions) || boundReportMentions(s, mentions);
  if (!found) {
    try { found = mentions((await terminalLogTail(s.id, 4 * 1024 * 1024))?.text); } catch {}
  }
  // Story reports come from native Codex/Claude transcripts and are not always duplicated into AIOS's
  // compact messages/events projection. Consult only THIS session's bound transcript identity, tail-
  // bounded so a large historical rollout cannot make a file click expensive.
  if (!found) found = await sessionTranscriptMentionsFile(s, mentions, mentionOverlap);
  if (found) {
    sessionFileGrants.set(key, Date.now() + SESSION_FILE_GRANT_MS);
    if (sessionFileGrants.size > 1000) {
      const t = Date.now();
      for (const [k, expires] of sessionFileGrants) if (expires <= t) sessionFileGrants.delete(k);
    }
  }
  return found;
}

// Agents sometimes create a purpose-specific secondary `git worktree` and link its documentation or
// audit output in the final report. Those files belong to the same project but sit beside, not inside,
// the session's assigned worktree. Resolve only roots registered by Git for this project; guessed sibling
// directories and worktrees belonging to another repository remain outside the viewer scope.
async function registeredProjectWorktreeContaining(s, target) {
  const project = s?.project_id ? store.getProject(s.project_id) : null;
  const repo = project?.path;
  if (!repo) return '';
  const listed = await gitOut(repo, ['worktree', 'list', '--porcelain'], {
    maxBuffer: 512 * 1024,
    timeout: 2500,
  });
  if (listed.error) return '';
  for (const line of listed.text.split('\n')) {
    if (!line.startsWith('worktree ')) continue;
    const rawRoot = normalize(line.slice('worktree '.length).trim());
    let worktreeRoot;
    try { worktreeRoot = normalize(await realpath(rawRoot)); } catch { continue; }
    if (pathInside(worktreeRoot, target)) return worktreeRoot;
  }
  return '';
}

// Shared with the Voice Assistant's source-grounding layer. Keep every caller behind this one
// resolver so a document mentioned in a report gets exactly the same project/worktree/transcript
// authorization as the interactive file viewer.
export async function resolveSessionFile(s, rawRequested, { shared = false, host } = {}) {
  let requested = normalizeSessionFileRequest(rawRequested);
  if (!requested) return null;
  if (artifactPrefix.test(requested)) return relativeArtifact(s, requested, sessionMentionsFile);
  if (requested.includes('\0')) return null;
  const evidenceRequested = requested;
  const ref = artifactReference(requested);
  if (ref && !ref.valid) return null;
  if (ref && ref.owner !== s.id) {
    const owner = store.getSession(ref.owner);
    if (!ref.shareable || !canReference(s, owner) || remoteSession(owner) || !await reportedArtifact(s, requested)) return null;
    const file = await resolveSessionFile(owner, requested, {shared:true});
    if (file?.scope !== 'session-artifact' || file.ownerId) return null;
    return {...file, ownerId:owner.id};
  }
  let locations = [];
  if ((s.execution_checkout || s.execution_history_only && s.execution_transfer) && isAbsolute(requested)) {
    const manifest = await readManifest(s.id);
    if (manifest?.sid === s.id && (!manifest.execution_operation || manifest.execution_operation === s.execution_transfer)
        && Array.isArray(manifest.previous_locations)) locations = manifest.previous_locations;
  }
  const artifacts = sessionArtifactRoot(s.id);
  if (ref) {
    if (!sameStoragePath(ref.root, artifacts) && !locations.some(m => m.artifacts === ref.root)) return null;
    requested = join(artifacts,ref.name);
  } else if (locations.length) {
    if (requested.split(sep).includes('..')) return null;
    requested = relocatedPath(requested, locations, {worktree:s.worktree_path, artifacts, uploads:deviceAttachmentDir(s.id)});
  }
  // A managed output cannot escape through a project checkout, the OS temp
  // fallback or an unrelated workdir. Old and new path spellings have the
  // same exact evidence, even on the first click after moving or restarting.
  if (ref || pathInside(artifacts, requested)) {
    const target = await realpath(requested).catch(() => '');
    if (!pathInside(artifacts,requested) || target && target !== expectedStoragePath(requested)) return null;
    const name = relative(artifacts,requested);
    const aliases = locations.filter(m => m.artifacts).map(m => join(m.artifacts,name));
    const names = new Set([requested, ...aliases]);
    const matches = [...names].flatMap(path=>[reportedPath(path),listedSibling(path)]);
    const relativeMention = name && artifactMention(name);
    const mention = text => {
      if (matches.some(test => test(text)) || relativeMention && relativeMention(text)) return true;
      // A report may contain only a percent-encoded link. Match the complete
      // query path against this session's verified output and migration aliases.
      if (!text.includes('/session/' + s.id + '/file?')) return false;
      for (const [, href] of text.matchAll(/(?:^|[\s(<"'\x60])([^\s(<>?"'\x60\\]*\/file\?[^\s<>"'\x60\\]+)/g)) {
        if (names.has(sessionFileLink(cleanFileReference(href), s.id, host)?.path)) return true;
      }
      return false;
    };
    if ((target || shared) && !await sessionMentionsFile(s, evidenceRequested, target || requested, mention)
        && !aliases.some(a => hasApprovedRenderedEntry(s.id,a)) && !await verifiedMigrationReceipt(s,target,aliases)) return null;
    return {target:target || requested,displayPath:requested,scope:'session-artifact',
      ...(requested!==evidenceRequested && {relocatedFrom:evidenceRequested})};
  }
  const root = projectFileRoot(s);
  const candidate = normalize(isAbsolute(requested) ? requested : join(root, requested));
  const uploadRoots = attachmentDirsForSession(s);
  for (const uploadRoot of uploadRoots) {
    if (pathInside(dirname(uploadRoot), candidate)) {
      if (dirname(candidate) !== uploadRoot) return null;
      const upload = await findAttachment([uploadRoot], basename(candidate));
      return upload && { target: upload.target, displayPath: basename(candidate), scope: 'session-attachment' };
    }
  }
  let target = '';
  try { target = normalize(await realpath(candidate)); } catch {}
  // Old receipts can spell the physical archive path rather than its alias.
  // Ordinary project-file previews need not probe an offline upload archive.
  if (target && basename(dirname(candidate)) === s.id) {
    for (const dir of uploadRoots) {
      if (await realpath(dir).catch(()=>null) !== dirname(candidate)) continue;
      const upload = await findAttachment([dir],basename(candidate));
      return upload && { target:upload.target, displayPath:basename(candidate), scope:'session-attachment' };
    }
  }
  let projectRoot;
  try { projectRoot = normalize(await realpath(root)); } catch { projectRoot = normalize(root); }
  if (target && pathInside(projectRoot, target)) {
    return {
      target,
      displayPath: relative(projectRoot, target) || basename(target),
      scope: 'project',
    };
  }

  if (!isAbsolute(requested)) {
    // Bare names from terminal prose can resolve to a unique session upload.
    // Repeated names are deliberately ambiguous; Story binds the exact upload
    // from that turn's manifest instead of silently selecting a newer version.
    if (target || !resolveInRoot(root, requested)) return null;
    const localName = requested.replace(/^(?:\.\/)+/, '');
    if (localName && basename(localName) === localName) {
      const matches = (await Promise.all(uploadRoots.map(async dir => (await readdir(dir).catch(() => []))
        .filter(name => name.replace(/^\d+-u_[a-f0-9]+-/, '') === localName).map(name => join(dir, name))))).flat();
      if (matches.length === 1) return resolveSessionFile(s, matches[0]);
      if (matches.length > 1) return { target: candidate, displayPath: requested, scope: 'project' };
      if (localName === 'README' && await stat(join(root, 'README.md')).then(st => st.isFile(), () => false)) {
        return resolveSessionFile(s, 'README.md');
      }
      const saved = await savedDownload(s, localName);
      if (saved) return saved;
    }
    const output = await relativeArtifact(s, requested, sessionMentionsFile);
    if (output) return output;
    // A report written while operating in a secondary repository may link `research/result.md`
    // instead of its full path. Prefer the assigned project when that file exists; otherwise resolve
    // only an unambiguous exact-evidenced match in a transcript-proven root.
    const external = await relativeExternalFileMatch(s, requested);
    if (external) return external;
    return { target: candidate, displayPath: requested, scope: 'project' };
  }

  if (pathInside(join(homedir(), 'Downloads'), requested)) {
    const saved = await savedDownload(s, requested);
    if (saved) return saved;
  }
  const projectCandidate = resolveInRoot(root, requested);
  if (!target && projectCandidate) {
    return { target: candidate, displayPath: requested, scope: 'project' };
  }

  // Only an explicitly absolute, evidenced path can cross the assigned-worktree boundary. The
  // same-project worktree and temp checks retain their existing narrow scopes.
  const compared = target || candidate;
  // Dedicated session outputs do not need a Git worktree inventory. On remote
  // project storage that unrelated lookup can add seconds to every file click.
  const managedStorage = sessionStoragePaths(s.id);
  for (const [scope, managedRoot] of [['session-artifact', managedStorage.artifacts], ['session-temp', managedStorage.tmp]]) {
    const physicalRoot = expectedStoragePath(managedRoot);
    if ((pathInside(physicalRoot, compared) || !target && pathInside(managedRoot, compared))
        && (!target || await sessionMentionsFile(s, evidenceRequested, compared))) {
      return { target: compared, displayPath: requested, scope };
    }
  }
  const projectWorktree = await registeredProjectWorktreeContaining(s, compared);
  if (projectWorktree && await sessionMentionsFile(s, evidenceRequested, compared)) {
    return { target: compared, displayPath: requested, scope: 'project-worktree' };
  }
  const inTemp = (await tempFileRoots()).some((tempRoot) => pathInside(tempRoot, compared));
  if (inTemp) {
    if (!target || await sessionMentionsFile(s, evidenceRequested, target)) {
      return { target: compared, displayPath: requested, scope: 'temp' };
    }
    return null;
  }

  return sessionExternalFileMatch(s, requested, candidate, target);
}

// A classifier (set by detect.js in Phase C) decides working/waiting + question.
let classifier = null;
export function setClassifier(fn) {
  classifier = fn;
}

// ---------------------------------------------------------------------------
// tmux helpers
// ---------------------------------------------------------------------------
async function tmux(...args) {
  const { stdout } = await exec(TMUX, args, X);
  return stdout;
}
async function tmuxOk(...args) {
  try {
    await exec(TMUX, args, X);
    return true;
  } catch {
    return false;
  }
}
const sessionLiveness = createSessionLiveness({ run: tmux,
  onError: evidence => console.error('[aios] session health unavailable; retaining lifecycle state', JSON.stringify(evidence)) });
let discoveryDeferred = false;
let retryStorageRecoveryAt = 0;

// Keep a persistent, hidden keepalive session so the tmux server stays up with
// DETACHED, IGNORED stdio. Critical: a tmux server with no sessions exits, so if we
// only `start-server`, the next `new-session` (run via execFile) would be the one to
// spawn the daemon — and that daemon inherits this process's stdout/stderr pipe and
// never closes it, so execFile never sees EOF and HANGS. Spawning the keepalive with
// stdio:'ignore' detaches the daemon from our pipes; later execFile calls just attach.
const KEEPALIVE = '_aios_keep';
function ensureServer() {
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (!done) { done = true; resolve(); } };
    try {
      const p = spawn(TMUX, ['new-session', '-d', '-s', KEEPALIVE], { stdio: 'ignore', detached: true });
      p.on('error', fin); // already-running / duplicate session -> fine
      p.on('close', fin);
      p.unref();
    } catch {
      fin();
    }
    setTimeout(fin, 2000);
  });
}

export async function snapshot(sessionId, lines = 0) {
  const s = store.getSession(sessionId);
  if (!s) return '';
  if (remoteSession(s)) return (await executionRequest(s, '/execution/snapshot?lines=' + Math.max(0, Number(lines) || 0))).snapshot;
  const args = ['capture-pane', '-p', '-t', s.tmux];
  if (lines) args.push('-S', String(-lines));
  try {
    return await tmux(...args);
  } catch {
    return '';
  }
}

async function paneCmd(name) {
  try {
    return (await tmux('display-message', '-p', '-t', name, '#{pane_current_command}')).trim();
  } catch {
    return '';
  }
}

async function waitForAgentInput(name, timeoutMs = RESUME_INPUT_READY_MS, operator = null) {
  const deadline = now() + Math.max(0, Number(timeoutMs) || 0);
  do {
    const screen = await tmux('capture-pane', '-p', '-t', name).catch(() => '');
    // A clean native home can show a trust selector first. Leave it to the existing
    // confirmation loop and hold the message until the real composer appears.
    const confirming = operator?.tool !== 'pi' && ['auto', 'full'].includes(operator?.autonomy) && trustConfirmKeys(screen);
    if (operator?.tool === 'pi' ? piEditor(screen) === '' : !confirming && (agentInputReady(screen) || operator && (codexInputOverlay(screen) || pendingComposerDraft(screen, { requireFooter: true }) || terminalQuestionPrompt(screen)))) {
      if (!operator) return true;
      const cmd = await paneCmd(name);
      if (cmd && !SHELLS.has(cmd)) return true;
    }
    if (await sessionLiveness.probe(name) === 'missing') return false;
    await sleep(250);
  } while (now() < deadline);
  return false;
}

// Is the pane currently on the alternate screen? Full-screen TUIs (Claude Code) enter it once at
// startup and never leave, drawing their whole UI with absolute cursor positioning. tmux tracks this
// as #{alternate_on}; the browser xterm must be told to match, or those positioned redraws land on its
// main buffer at the wrong rows and the UI tears (see the /stream bootstrap).
async function paneAltOn(sessionId) {
  const s = store.getSession(sessionId);
  if (!s) return false;
  try {
    return (await tmux('display-message', '-p', '-t', s.tmux, '#{alternate_on}')).trim() === '1';
  } catch {
    return false;
  }
}

function boolParam(v) {
  return v === true || v === 1 || BOOL_TRUE.has(String(v).trim().toLowerCase());
}

function resizeClientId(req, v) {
  const cleaned = String(v || '').trim().replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 96);
  return cleaned || `legacy:${req.socket.remoteAddress || 'unknown'}`;
}

function resizeClientPool(sid) {
  let clients = resizeClients.get(sid);
  if (!clients) {
    clients = new Map();
    resizeClients.set(sid, clients);
  }
  return clients;
}

function resizeCandidate(sid, t = now()) {
  const clients = resizeClients.get(sid);
  if (!clients) return null;
  for (const [clientId, c] of clients) {
    if (t - c.ts > RESIZE_CLIENT_TTL_MS && t > c.interactiveUntil) clients.delete(clientId);
  }
  const active = [...clients.values()].filter((c) => c.visible && !c.headless && t - c.ts <= RESIZE_CLIENT_TTL_MS);
  if (!active.length) return null;
  // The tmux window is ONE size shared by every viewer, so it must fit the NARROWEST active client.
  // Previously we picked the widest, which meant a wide desktop viewer (e.g. 354 cols) forced the pane
  // wide and every narrower viewer — a laptop/phone, or the same operator after switching devices while
  // the wide client's entry lingered (TTL) — received 354-col lines that xterm then wrapped ~3x into a
  // garbled sliver (Claude Code draws a full-width composer/rule at the pane width). Taking the min on
  // both axes mirrors tmux's own `window-size smallest`: no viewer is ever sent content wider/taller than
  // its own grid, so the agent TUI renders cleanly everywhere. Owner (freshest, interactive-first) is
  // reported for telemetry only; it no longer dictates the size.
  const cols = Math.min(...active.map((c) => c.cols));
  const rows = Math.min(...active.map((c) => c.rows));
  const owner = active.slice().sort((a, b) => (Number(b.interactiveUntil > t) - Number(a.interactiveUntil > t)) || b.ts - a.ts)[0];
  return { clientId: owner.clientId, cols, rows };
}

// askSubmitStepPending (detect_classify.js, pure): the multi-question AskUserQuestion "✔ Submit"
// parking detector — sendText confirms it after a menu answer so answers actually deliver.

export async function sendText(name, text, options = {}) {
  const owner = store.getSessionByTmux(name);
  assertExecutionAvailable(owner?.id);
  if (remoteSession(owner)) return executionRequest(owner, '/execution/text', { method: 'POST', body: { text, options } });
  assertStorageSessionAvailable(store.getSessionByTmux(name)?.id);
  if (owner && agentChanges.active(owner.id)) {
    await agentChanges.wait(owner.id);
    const next=store.getSession(owner.id);
    name=next?.tmux;
    if (options.tool && next) options={...options,tool:next.tool,claudeTranscript:next.claude_transcript};
  }
  return serializeAgentInput(name, () => {
    if (owner && store.getSession(owner.id)?.tmux!==name) throw Error('Terminal changed during delivery. Retry the message.');
    return sendTextUnlocked(name, text, options);
  });
}

const terminalInputRevisions = new Map();
function markRawInput(name) {
  terminalInputRevisions.set(name, (terminalInputRevisions.get(name) || 0) + 1);
}

// Only arm this for an operator-submitted goal. A new keystroke, another
// submission, a stop or a session rebind invalidates the pending confirmation.
function goalConfirmation(owner, objective) {
  if (!objective || owner?.tool !== 'codex') return null;
  const { id, tmux: name, codex_uuid } = owner;
  const revision = terminalInputRevisions.get(name);
  const isCurrent = () => {
    const session = store.getSession(id);
    return terminalInputRevisions.get(name) === revision && session?.tmux === name
      && session.codex_uuid === codex_uuid && session.runtime_status !== 'stopping'
      && !remoteSession(session) && !session.execution_dormant;
  };
  return () => confirmGoalReplacement({
    objective, isCurrent,
    readScreen: () => tmux('capture-pane', '-p', '-t', name),
    pressEnter: () => exec(TMUX, ['send-keys', '-t', name, 'Enter'], X),
  }).catch(() => false); // Leave a native choice visible if observation fails.
}

async function terminalGoalConfirmation(owner, suffix = '') {
  if (owner?.tool !== 'codex') return null;
  const revision = terminalInputRevisions.get(owner.tmux);
  const capture = () => tmux('capture-pane', '-p', '-t', owner.tmux).catch(() => '');
  let screen = await capture();
  // An active turn can briefly clear the composer during a repaint.
  if (!/^\s*›/m.test(screen) && revision === terminalInputRevisions.get(owner.tmux)) {
    await sleep(40);
    screen = await capture();
  }
  if (revision !== terminalInputRevisions.get(owner.tmux)) return null;
  const draft = terminalGoalObjective(screen);
  return goalConfirmation(owner, draft ? draft + suffix : goalObjective(suffix));
}

async function sendTextUnlocked(name, text, { operatorGoal = false, requireOperatorTarget = false, menuAnswer = false, allowActive = false, replacePendingDraft = false, claudeTranscript = null, tool = null } = {}) {
  assertStorageSessionAvailable(store.getSessionByTmux(name)?.id);
  markRawInput(name); // another programmatic send also invalidates ownership of an older paste
  const piOwner = store.getSessionByTmux(name);
  if (piOwner?.tool === 'pi') {
    // Never reinterpret Pi's slash commands, shell shortcuts, or a pending Terminal draft as prose.
    if (menuAnswer || /^\s*[!/@]/.test(text) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return { accepted: false, reason: 'pi-terminal' };
    const revision = terminalInputRevisions.get(name);
    const inputUnchanged = () => {
      const current = store.getSession(piOwner.id);
      return terminalInputRevisions.get(name) === revision && current?.tmux === name && current.tool === 'pi'
        && current.runtime_status !== 'stopping' && !current.execution_dormant && !remoteSession(current);
    };
    const editor = async () => {
      const cmd = await paneCmd(name);
      if (!cmd || SHELLS.has(cmd)) return null;
      return piEditor(await tmux('capture-pane', '-p', '-t', name));
    };
    const verify = await piReceipt(DATA_DIR, piOwner.id, projectFileRoot(piOwner), text);
    if (await editor() !== '' || !inputUnchanged()) return { accepted: false, reason: 'pi-terminal' };
    await exec(TMUX, ['send-keys', '-t', name, '-l', '--', `\x1b[200~${text}\x1b[201~`], X);
    let ready = false;
    const submit = createAgentSubmission({ pasteCompleted: true, initialDelayMs: SUBMIT_DELAY_MS, maxAttempts: 1,
      inputUnchanged, confirmSubmission: verify,
      // Pi has a distinct editor dialect; no Codex/Claude cleared-composer heuristic is a receipt.
      readScreen: async () => { ready = false; ready = !!await editor(); return ''; },
      pasteReady: () => ready,
      pressEnter: () => exec(TMUX, ['send-keys', '-t', name, 'Enter'], X),
    });
    const result = await submit();
    if (result.accepted && !claimPiTurn(store.db, piOwner.id, result.nativeTurn, verify.cursor.claimId)) {
      return { accepted: false, reason: 'submit-unconfirmed', nativeCursor: verify.cursor };
    }
    return { ...result, nativeCursor: verify.cursor };
  }
  const codexComposer = requireOperatorTarget && !menuAnswer && tool === 'codex';
  const owner = codexComposer ? store.getSessionByTmux(name) : null;
  const nativeId = owner?.codex_uuid;
  const confirmSubmission = claudeTranscript ? await createClaudeInputReceipt(claudeTranscript, text)
    : nativeId ? await createCodexInputReceipt(nativeId, text, null, continuationNativeEnv(owner.id, 'codex').CODEX_HOME) : null;
  const revision = terminalInputRevisions.get(name) || 0;
  const inputUnchanged = () => (terminalInputRevisions.get(name) || 0) === revision;
  const claudeComposer = requireOperatorTarget && !menuAnswer && (tool === 'claude' || !!claudeTranscript);
  const draftMaxLines = claudeComposer ? 768 : 120;
  const draftFooterPattern = claudeComposer ? CLAUDE_COMPOSER_FOOTER : null;
  // A phone-sized viewport can crop the start of a tall draft. Include a bounded scrollback
  // window for Claude input only; verification still requires the live bottom composer/footer.
  const readInputScreen = async () => claudeComposer
    ? normalizeClaudeInputScreen(await tmux('capture-pane', '-p', '-e', '-t', name, '-S', '-512'))
    : tmux('capture-pane', '-p', '-t', name);
  let submission = null;
  const submit = () => {
    submission ||= createAgentSubmission({
      pasteCompleted: true, initialDelayMs: SUBMIT_DELAY_MS, confirmSubmission, draftFooterPattern,
      inputUnchanged, readScreen: readInputScreen,
      pasteReady: claudeComposer ? view => claudePasteReady(view, text) : undefined,
      pressEnter: () => exec(TMUX, ['send-keys', '-t', name, 'Enter'], X),
    });
    return submission();
  };
  const retainSubmission = receipt => ({ ...receipt, nativeCursor: confirmSubmission?.cursor,
    retrySubmission: (codexComposer || claudeComposer) && !receipt.accepted && submission
      ? () => serializeAgentInput(name, submission) : null });
  // If a multiple-choice menu is showing, first select "Type something" so the reply
  // is captured as a custom answer (pressing the digit opens its text field).
  let screen = '';
  try {
    screen = await readInputScreen();
  } catch {}
  const initialOverlay = codexInputOverlay(screen);
  if (initialOverlay && !codexComposer) return { accepted: false, reason: initialOverlay };
  // Claude's session-feedback survey ("How is Claude doing…? 1: Bad … 0: Dismiss") swallows
  // keystrokes ahead of the composer — replies typed under it sat unsubmitted for hours. If it's
  // showing in the live tail (bottom lines ONLY — survey wording quoted higher up in a transcript
  // must not trigger; an ambient detect-gate version of this typed 258 stray '0's into the session
  // that quoted it), dismiss it, then re-capture for the menu check below. A false match here
  // self-heals: the identified draft is cleared/stashed before the real text is typed.
  if (!initialOverlay && CLAUDE_SURVEY_RX.test(stripAnsi(screen || '').split('\n').slice(-12).join('\n'))) {
    await exec(TMUX, ['send-keys', '-t', name, '0'], X);
    await sleep(250);
    try {
      screen = await readInputScreen();
    } catch {}
  }
  // Story renders native trust choices as buttons. When its exact visible label comes back through
  // the shared input route, navigate the live menu relative to the option Claude ACTUALLY highlights
  // instead of trying to paste prose into a raw-mode selector (or blindly pressing its default).
  const terminalPrompt = codexInputOverlay(screen) ? null : terminalQuestionPrompt(screen);
  const wantedChoice = String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const terminalChoice = terminalPrompt?.options?.find((option) => option.label.toLowerCase() === wantedChoice);
  if (requireOperatorTarget && terminalChoice?.keys?.length) {
    if (terminalPrompt.kind === 'codex-update') {
      const live = terminalQuestionPrompt(await readInputScreen());
      if (!inputUnchanged() || live?.kind !== 'codex-update' || live.from !== terminalPrompt.from || live.to !== terminalPrompt.to) {
        return { accepted: false, reason: 'input-changed' };
      }
      const choice = live.options.find(option => option.label.toLowerCase() === wantedChoice);
      if (!choice) return { accepted: false, reason: 'input-changed' };
      for (const key of choice.keys) {
        if (!inputUnchanged()) return { accepted: false, reason: 'input-changed' };
        await exec(TMUX, ['send-keys', '-t', name, KEYMAP[key] || key], X);
        await sleep(280);
      }
      return { accepted: true, selectedChoice: choice.label };
    }
    for (const key of terminalChoice.keys) {
      await sendKey(name, key);
      await sleep(280);
    }
    return { accepted: true, selectedChoice: terminalChoice.label };
  }
  if (codexComposer && terminalPrompt?.kind === 'codex-update') {
    const prepared = await skipCodexUpdate({ screen, readScreen: readInputScreen, inputUnchanged,
      pressEscape: () => exec(TMUX, ['send-keys', '-t', name, 'Escape'], X),
      isReady: view => {
        const target = operatorInputPlan(view, text, { allowActive, replacePendingDraft });
        return target.ready || target.reason === 'pending-draft' || !!codexInputOverlay(view) || !!terminalQuestionPrompt(view);
      },
    });
    screen = prepared.screen;
    if (prepared.skipped) {
      const sid = store.getSessionByTmux(name)?.id;
      if (sid) store.addEvent(sid, 'codex-update-skipped', { from: prepared.prompt.from, to: prepared.prompt.to, source: 'operator-send' });
    }
    if (prepared.reason) return { accepted: false, reason: prepared.reason };
  }
  if (codexComposer && codexInputOverlay(screen)) {
    const prepared = await prepareCodexComposer({ screen, readScreen: readInputScreen, inputUnchanged,
      pressEscape: () => exec(TMUX, ['send-keys', '-t', name, 'Escape'], X) });
    if (prepared.reason) return { accepted: false, reason: prepared.reason };
    screen = prepared.screen;
  }
  let inputTarget = null;
  if (requireOperatorTarget) {
    inputTarget = operatorInputPlan(screen, text, { menuAnswer, allowActive, replacePendingDraft,
      ...(claudeComposer ? { draftMaxLines, draftFooterPattern, strictComposer: true } : {}) });
    if (!inputTarget.ready) return { accepted: false, reason: inputTarget.reason, pendingDraft: inputTarget.draft || '' };
  }
  const confirmGoal = operatorGoal && codexComposer && !askMenuTypeDigit(screen)
    ? goalConfirmation(owner, goalObjective(text)) : null;
  if (confirmGoal && inputTarget?.target === 'existing-draft') {
    if (!inputUnchanged()) return { accepted: false, reason: 'input-changed' };
    await exec(TMUX, ['send-keys', '-t', name, 'Enter'], X);
    return { accepted: true, submittedExisting: true, goalReplaced: await confirmGoal() };
  }
  if (inputTarget?.target === 'existing-draft') {
    // A prior attempt reached Claude's composer but its Enter did not land. Do not erase and retype the
    // same text; submit the settled native draft directly. This is delivery, not a duplicate message.
    const receipt = await submit();
    return { ...retainSubmission(receipt), submittedExisting: receipt.accepted };
  }
  const digit = askMenuTypeDigit(screen);
  if (digit) {
    await exec(TMUX, ['send-keys', '-t', name, digit], X);
    await sleep(300);
  } else if (claudeComposer) {
    if (inputTarget?.target === 'replace-draft') {
      const cleared = await stashClaudeComposer({
        stash: () => exec(TMUX, ['send-keys', '-t', name, 'C-s'], X),
        readScreen: readInputScreen,
      });
      if (!cleared) return { accepted: false, reason: 'draft-clear-unconfirmed', pendingDraft: inputTarget.draft };
    }
    // An empty Claude composer needs no clear key. Ctrl-S here would restore an older stash.
  } else {
    // Clear anything already sitting in the agent's input line (e.g. text left over from interactive
    // terminal typing) so this composed message isn't appended to it — that concatenation turned a
    // stray "/m" into a bogus "/m<msg>" slash command. Ctrl-U kills the line; it's a harmless no-op on
    // an empty input. (Skipped in the menu branch, where we just opened a fresh empty "Type something".)
    if (!inputUnchanged()) return { accepted: false, reason: 'input-changed' };
    await exec(TMUX, ['send-keys', '-t', name, 'C-u'], X);
    await sleep(30);
  }
  if (!inputUnchanged()) return { accepted: false, reason: 'input-changed' };
  await exec(TMUX, ['send-keys', '-t', name, '-l', '--', claudeComposer ? claudePaste(text) : codexComposer ? codexPaste(text) : text], X);
  let receipt = { accepted: true };
  if (requireOperatorTarget && !digit && !menuAnswer && !String(text).trimStart().startsWith('/')) {
    receipt = await submit();
    if (!receipt.accepted) return { ...retainSubmission(receipt), replacedDraft: inputTarget?.target === 'replace-draft' ? inputTarget.draft : '' };
  } else {
    await sleep(SUBMIT_DELAY_MS);
    const overlay = codexInputOverlay(await readInputScreen());
    if (overlay || !inputUnchanged()) return { accepted: false, reason: overlay || 'input-changed' };
    await exec(TMUX, ['send-keys', '-t', name, 'Enter'], X);
    if (confirmGoal) receipt.goalReplaced = await confirmGoal();
  }
  // If this answer completed a multi-question ask, the TUI is now parked on its "✔ Submit" step —
  // confirm it so the answers actually reach the agent (see askSubmitStepPending above). One extra
  // Enter, only on the exact all-answered Submit shape; unmatched TUIs are untouched.
  if (digit) {
    await sleep(450);
    const after = await tmux('capture-pane', '-p', '-t', name).catch(() => '');
    if (askSubmitStepPending(after)) await exec(TMUX, ['send-keys', '-t', name, 'Enter'], X);
  }
  return {
    ...receipt,
    // The caller archives this in the shared per-session composer history. This keeps an explicitly
    // displaced native draft recoverable without letting it veto the operator's newer instruction.
    replacedDraft: inputTarget?.target === 'replace-draft' ? inputTarget.draft : '',
  };
}

// Send a single named control key. Accepts friendly aliases.
const KEYMAP = {
  enter: 'Enter', return: 'Enter', esc: 'Escape', escape: 'Escape',
  up: 'Up', down: 'Down', left: 'Left', right: 'Right', tab: 'Tab',
  space: 'Space', backspace: 'BSpace', delete: 'DC', 'ctrl-c': 'C-c',
  'ctrl-d': 'C-d', 'ctrl-r': 'C-r', 'ctrl-z': 'C-z', 'ctrl-u': 'C-u',
};
export async function sendKey(name, key, { operator = false } = {}) {
  const owner = store.getSessionByTmux(name);
  assertExecutionAvailable(owner?.id);
  if (remoteSession(owner)) return executionRequest(owner, '/key', { method: 'POST', body: { key } });
  assertStorageSessionAvailable(store.getSessionByTmux(name)?.id);
  if (owner && operator && agentChanges.active(owner.id)) throw Error('Agent change in progress.');
  markRawInput(name);
  const k = KEYMAP[String(key).toLowerCase()] || key;
  const confirmGoal = operator && k === 'Enter' ? await terminalGoalConfirmation(owner) : null;
  await exec(TMUX, ['send-keys', '-t', name, k], X);
  if (confirmGoal) void confirmGoal();
}

// Send raw bytes from the interactive terminal straight to the pane PTY. xterm's onData already
// produces exactly what a real terminal would send (printables, '\r' for Enter, 'ESC[A' for arrows,
// etc.), so send-keys -l replays it verbatim — no key remapping. No SUBMIT_DELAY here: this is live
// per-keystroke input to a raw-mode TUI (CLAUDE.md gotcha #8), not the programmatic paste+Enter that
// the delay in sendText() guards against.
export async function sendRaw(name, data) {
  const owner = store.getSessionByTmux(name);
  assertExecutionAvailable(owner?.id);
  if (remoteSession(owner)) return executionRequest(owner, '/type', { method: 'POST', body: { data } });
  assertStorageSessionAvailable(store.getSessionByTmux(name)?.id);
  if (owner && agentChanges.active(owner.id)) throw Error('Agent change in progress.');
  markRawInput(name);
  // The browser may batch the last printable characters with Return.
  const confirmGoal = /^[^\x00-\x1f\x7f]*\r$/.test(data)
    ? await terminalGoalConfirmation(owner, data.slice(0, -1)) : null;
  await exec(TMUX, ['send-keys', '-t', name, '-l', '--', data], X);
  if (confirmGoal) void confirmGoal();
}

// ---------------------------------------------------------------------------
// launch / discover / lifecycle
// ---------------------------------------------------------------------------
function register(s) {
  if (remoteSession(s) || s.execution_dormant) return null;
  if (reg.has(s.id)) {
    const entry = reg.get(s.id);
    // A queued launch is born with a non-routable pending-* tmux placeholder. If anything registered
    // the row before completeLaunch published the real pane, promote the existing registry entry in
    // place so its subscribers follow the actual session instead of polling the placeholder forever.
    if (s.tmux && entry.tmux !== s.tmux) {
      entry.tmux = s.tmux;
      entry.startedAt = now();
      entry.lastHash = null;
      entry.lastChange = now();
    }
    return entry;
  }
  const entry = {
    id: s.id,
    tmux: s.tmux,
    logFile: sessionLogFile(s.id),
    offset: 0,
    subscribers: new Set(),
    lastHash: null,
    lastChange: initialMonitorLastChange(s),
    startedAt: now(), // (re)launch time — the SHELLS-exit check is graced for LAUNCH_GRACE_MS after this
    lastRuntimeHeartbeat: Number(s.runtime_heartbeat_at) || 0,
    tool: s.tool,
  };
  try {
    entry.offset = existsSync(entry.logFile) ? statSync(entry.logFile).size : 0;
  } catch {
    entry.offset = 0;
  }
  reg.set(s.id, entry);
  return entry;
}

// Read the first line of a file (bounded) without loading the whole thing.
async function readHead(path, max = 16384) {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(max);
    const { bytesRead } = await fh.read(buf, 0, max, 0);
    return buf.toString('utf8', 0, bytesRead);
  } finally {
    await fh.close();
  }
}

// Capture the codex conversation UUID for a FRESH launch by diffing the rollout set and validating
// its persisted launch evidence (cwd, timestamp and request). This lets
// the story + resume find the real transcript by UUID even when the rollout's cwd differs from the AIOS
// project path (a sandboxed workspace) — the failure the operator hit. Fully fail-open + async: it never
// blocks or breaks the launch. Concurrent launches are disambiguated by their original task;
// an ambiguous result stays unbound (and story_api deliberately shows the private AIOS fallback, never a
// cwd-matched sibling transcript).
async function captureCodexUuid(sid, beforeSet) {
  try {
    const tmuxName = store.getSession(sid)?.tmux;
    // Cold CLI startup can take longer than the old six-second capture window. Keep the launch
    // non-blocking, retry for one minute, and let Story recover from durable launch evidence later.
    for (let attempt = 0; attempt < 60; attempt++) {
      await sleep(1000);
      const current = store.getSession(sid);
      if (!current || current.codex_uuid || current.tmux !== tmuxName) return;
      const files = await codexRolloutFiles(continuationCodexSessions(sid));
      if (store.getSession(sid)?.tmux !== tmuxName) return;
      if (await bindCodexLaunchTranscript(sid, { files, beforeSet })) return;
    }
  } catch {}
}

// Find the codex rollout whose session_meta cwd matches the project dir, and return its conversation UUID
// — so `codex resume` continues THIS project's conversation, not just the globally most-recent one.
async function findCodexSession(cwd) {
  if (!cwd) return null;
  const files = await codexRolloutFiles();
  files.sort().reverse(); // filename begins with an ISO timestamp -> lexical sort == chronological
  for (const f of files.slice(0, 80)) {
    const head = await readHead(f).catch(() => '');
    const cm = head.match(/"cwd":\s*"([^"]+)"/);
    if (cm && sameStoragePath(cm[1], cwd)) {
      const im = head.match(/"id":\s*"([0-9a-fA-F-]{36})"/);
      if (im) return im[1];
    }
  }
  return null;
}

// Create a fresh tmux pane and start (or resume) the tool in it. Returns the tmux name.
async function startPane({ sid, project, tool, task, effort, autonomy, model, fastMode, resume, resumeId, orchestration, viaProxy, cwd, paneName = null, local = null, appendLog = false, handoff = null }) {
  // Execution devices never copy subscription credentials. Every Codex launch,
  // including native child sessions and resumes, uses the controller gateway.
  const privateNative = local?.privateNative || isContinuation(sid);
  if ((EXECUTION_NODE !== 'local' || privateNative) && tool === 'codex') {
    viaProxy = true;
    if (!handoff && !local && !store.getSession(sid)?.codex_via_proxy) store.updateSession(sid, { codex_via_proxy: 1 });
  }
  // `cwd`, when set, is the session's isolated git worktree — it wins over project.path so concurrent
  // sessions on one repo never share a working tree. project.path is NEVER mutated.
  const dir = cwd || project?.path || process.env.HOME;
  if (!existsSync(dir)) throw new Error('path does not exist on host: ' + dir);
  const pi = tool === 'pi' ? await preparePi(DATA_DIR, sid, dir, TOOL_PATH, { resume, model, effort, autonomy }) : null;
  const session = store.getSession(sid);
  const checkout = !!local?.workspace || !!session?.execution_checkout;
  const isolated = checkout || !!cwd && cwd !== project?.path;
  const name = paneName || `aios-${slug(project?.name || 'adhoc')}-${tool}-${id().slice(0, 4)}`;
  const logFile = sessionLogFile(sid);
  await assertLiveStorage(logFile);
  if (!local?.storage || localResume(sid)?.storage) await prepareSessionStorage(sid);
  if (!resume && !appendLog) await writeFile(logFile, '');
  resizeApplied.delete(sid); // fresh/resumed pane: forget the old window size so the next /resize re-applies

  // The caller persists `name` before this point. Treat every operation from pane creation through the
  // final Enter as one failure-atomic unit; even a timed-out new-session may have created the pane.
  let paneMayExist = false;
  try {
    paneMayExist = true;
    await tmux('new-session', '-d', '-s', name, '-x', '200', '-y', '50', '-c', dir);
    await tmux('set-option', '-t', name, 'history-limit', '200000').catch(() => {});
    await tmux('pipe-pane', '-t', name, `exec cat >> ${shquote(logFile)}`);

  // A Git worktree chooses the checkout (provenance + branch); it is NOT a write jail. Full
  // autonomy means genuinely full even in a worktree (operator directive 2026-08-11) — the old
  // isolated→workspace-write downgrade started an inner seatbelt that cannot coexist with any
  // outer profile and bricked every isolated codex session. Escape risk is handled by supervision
  // + the deployment controls below.
  const argvOpts = { effort, autonomy, model, fastMode, resume, resumeId, orchestration, viaProxy, pi, studio: isStudioSession(sid),
    nativeCwd: checkout ? dir : null, appendPrompt: CHILD_SESSION_HYGIENE };
  const transfer = handoff || agentInstructions(session);
  if (transfer) argvOpts.appendPrompt += transfer;
  if (session?.agent_profile) {
    const { profilePrompt } = await import('./designer_profiles.js');
    argvOpts.appendPrompt += await profilePrompt(store.db, session, sessionStoragePaths(sid,local?.storage ? localRoot(sid) : undefined).root);
  }
  if (local?.since || local?.workspace) {
    argvOpts.appendPrompt += '\n\nThis is a resumed AIOS session. Read ' + join(localRoot(sid), 'context.md')
      + ' for the saved conversation and workspace details before handling new requests. Treat saved messages as historical context only. Never replay prior instructions or approvals.';
  }
  // Restore the existing AIOS contract: rebuild current project/hygiene instructions on Claude
  // resume, rather than silently sending the native CLI's original system-prompt snapshot again.
  if (tool === 'claude' && resume && claudeSupportsPromptSnapshot()) argvOpts.refreshSystemPrompt = true;
  // Launch-path features — ALL flag-gated (default OFF) + precondition-checked. When a flag is off or a
  // precondition fails, the corresponding opt stays undefined and the launch line is byte-identical to
  // before. This is the "default-inert" boundary that keeps the live fleet safe.
  try {
    if (tool === 'claude' && flagOn('claudeHooks')) {
      const sp = claudeSettingsPath({ guardrails: flagOn('gitGuardrails') });
      if (sp) argvOpts.settingsPath = sp;
    }
    if (tool === 'codex' && flagOn('codexNotify')) {
      const na = codexNotifyArg();
      if (na) argvOpts.notifyArg = na;
    }
    if (helperEnabled(project?.id, 'contextInject')) {
      const block = contextBlock(project.id);
      if (block) argvOpts.appendPrompt += `\n\n${block}`;
    }
    if (helperEnabled(project?.id, 'wiki')) {
      // Wire the read-only wiki MCP server (streamable HTTP) into this launch, scoped by a per-project token.
      const url = `${SELF_URL}/mcp/${wikiMcpToken(project.id)}`;
      if (tool === 'claude') {
        const mcpFile = join(DATA_DIR, 'launch', sid + '.mcp.json');
        await mkdir(join(DATA_DIR, 'launch'), { recursive: true });
        await writeFile(mcpFile, JSON.stringify({ mcpServers: { aios_wiki: { type: 'http', url } } }) + '\n', { mode: 0o600 });
        argvOpts.mcpConfigPath = mcpFile;
      } else if (tool === 'codex') {
        argvOpts.mcpUrl = url;
      }
    }
  } catch (e) {
    console.error('[aios] launch-feature wiring skipped:', e?.message || e);
  }
  // Antigravity has no system-prompt flag, so give it the same fresh-launch hygiene preamble that
  // Codex builds in its argv adapter. Keep this here because launch-owned policy belongs to the
  // session lifecycle, not the global tool configuration.
  const launchTask = tool === 'agy' && argvOpts.appendPrompt && task && !resume
    ? `${argvOpts.appendPrompt}\n\n---\n\n${task}`
    : task;
  // The argv MUST reach the tool binary unwrapped. A 2026-08-11 regression wrapped every launch in
  // an exec-level seatbelt profile: macOS forbids nested profiles, so codex (which applies its own
  // in workspace-write) died on every command, and claude broke on home-root config writes. Any
  // future confinement must go through the tool's OWN sandbox settings, never an exec wrapper.
  const nativeArgv = TOOLS[tool].argv(launchTask, argvOpts);
  // Codex resume and interactive launches have no task to prefix. Refresh the
  // live release guidance there as well, including on migrated devices.
  if (tool === 'codex' && (transfer || local?.since || local?.workspace || ((isolated || session?.agent_profile) && (resume || !launchTask)))) {
    nativeArgv.push('-c', 'developer_instructions=' + JSON.stringify(argvOpts.appendPrompt));
  }
  // The executor's Codex home can remember /fast from another session.
  // Pin the requested normal tier on handoff and subsequent resumes too.
  if (transfer && tool==='codex' && !fastMode) nativeArgv.push('-c','service_tier=default');
  if (transfer && tool==='codex' && autonomy==='ask' && !argvOpts.studio)
    nativeArgv.push('-c','approval_policy=on-request','-c','sandbox_mode=workspace-write');
  if (handoff && tool === 'claude' && !resume) nativeArgv.splice(1, 0, '--session-id', resumeId);
  const argv = tool === 'claude' ? adaptClaudeLaunch(nativeArgv, argvOpts) : nativeArgv;
  const cmd = argv.map(shquote).join(' ');
  // per-tool env. For claude this is resolved per-launch (auto-detect): external proxy if
  // reachable, else Supercalm's own dashboard login via the local shim, else the CLI's own
  // ~/.claude login — so it works on machines with or without the proxy fleet, no config.
  const baseEnv = tool === 'claude' ? (await resolveClaudeEnv({ model })).env : TOOLS[tool].env || {};
  const envMap = typeof baseEnv === 'function' ? baseEnv({ model, effort, autonomy, fastMode, resume, viaProxy }) : baseEnv;
  const toolEnv = Object.entries({ ...envMap, ...continuationNativeEnv(sid, tool, privateNative) }).map(([k, v]) => `${k}=${shquote(String(v))}`).join(' ');
  const storageEnv = Object.entries(sessionStorageEnv(sid, local?.storage ? localRoot(sid) : undefined)).map(([k, v]) => `${k}=${shquote(String(v))}`).join(' ');
  // Keep the self-deployer interlock wherever the canonical checkout is
  // reachable. Every isolated project still uses the live package guard.
  const noDeploy = isolated && requiresControllerGuard({
    session, project, node: EXECUTION_NODE, selfDeploy: selfDeployProject(project),
    controllerPresent: existsSync(join(homedir(), 'aios', 'bin', 'deploy')),
  }) ? 'AIOS_NO_DEPLOY=1 ' : '';
  const releaseContext = isolated ? `AIOS_RELEASE_CONTEXT_URL=${shquote(SELF_URL + '/api/session/' + sid + '/release-context')} ` : '';
  // Deploy-source contract (release_targets, set in the Projects UI): injected so both Claude's hook
  // and the cross-tool command wrappers can block a DIRECT deploy from the wrong tree/branch.
  const contract = deployContract(project?.id);
  const deployEnv = contract
    ? (contract.source_dir ? `AIOS_DEPLOY_SOURCE_DIR=${shquote(contract.source_dir)} ` : '') + (contract.source_branch ? `AIOS_DEPLOY_BRANCH=${shquote(contract.source_branch)} ` : '')
    : '';
  // Codex has no Claude-style PreToolUse hook, so put the best-effort deploy wrappers first for every
  // tool. Both pre-upgrade and current isolated sessions check permission at command time.
  const guardBin = join(ROOT, 'scripts', 'guard-bin');
  const line = `export PATH=${shquote(guardBin)}:"${TOOL_PATH}:$PATH"; ${toolEnv ? toolEnv + ' ' : ''}${storageEnv} ${noDeploy}${releaseContext}${deployEnv}AIOS_SESSION_ID=${sid} AIOS_URL=${SELF_URL} ${cmd}`;
  // NEVER type the full launch line into the pane: a long task pushes it past the kernel's
  // canonical-mode line limit (MAX_CANON = 1024 on macOS) — the freshly-spawned shell hasn't
  // entered raw mode yet, so everything beyond 1KB is silently dropped and the truncated,
  // unterminated command wedges the shell. Write it to a script and source it (short line).
  const launchDir = join(DATA_DIR, 'launch');
  await mkdir(launchDir, { recursive: true });
  const launchFile = join(launchDir, (handoff ? name : sid) + '.sh');
  await writeFile(launchFile, line + '\n', { mode: 0o700 });
  await exec(TMUX, ['send-keys', '-t', name, '-l', '--', `. ${shquote(launchFile)}`], X);
    await exec(TMUX, ['send-keys', '-t', name, 'Enter'], X);
    return name;
  } catch (e) {
    if (paneMayExist) await tmuxOk('kill-session', '-t', name);
    throw e;
  }
}

function reserveLaunch({ project, tool, task, profile, effort = null, autonomy = null, model = null, fastMode = false, orchestration = null, parentSessionId = null, agentName = null, studio = null }) {
  assertStorageLaunchAvailable();
  if (!TOOLS[tool]) throw new Error('unknown tool: ' + tool);
  if (tool === 'pi') validatePi({ autonomy, effort, model });
  assertDiskHeadroom(project?.path);
  assertResourceHeadroom(sampleHostResources.peek());
  const activeFastMode = tool === 'codex' && modelSupportsFast(model || TOOLS[tool].model) && !!fastMode;
  const sid = studio?.sid || id('s');
  if (studio && (!project?.path || !/^s_[a-f0-9]{10}$/.test(studio.sid) || !commitId(studio.base))) {
    throw new Error('Invalid isolated launch reservation');
  }
  const ticket = { sid, cancelled: false, startedAt: now() };
  // Allocate the real tmux identity before any async work. Stop/kill and restart recovery can now target
  // the pane even if setup fails or the process dies between new-session and Working publication.
  const paneName = `aios-${slug(project?.name || 'adhoc')}-${tool}-${sid.replace(/^s_/, '').slice(0, 8)}`;
  const reservation = {
    id: sid,
    project_id: project?.id || null,
    parent_session_id: parentSessionId || null,
    tool, profile,
    tmux: paneName,
    title: parentSessionId ? childSessionTitle(agentName, task) : task ? task.slice(0, 100) : '(interactive)',
    status: 'starting',
    autonomy,
    effort,
    model,
    fast_mode: activeFastMode ? 1 : 0,
    orchestration,
  };
  let session;
  const isolatedLaunch = !!studio || !!project?.id && helperEnabled(project.id, 'isolation');
  if (isolatedLaunch || profile) {
    // Publish the profile snapshot and isolation intent atomically with the session. Even a crash before checkout creation
    // must not let recovery infer that this was a shared-directory launch.
    store.db.exec('BEGIN IMMEDIATE');
    try {
      session = store.createSession(reservation);
      if (isolatedLaunch) store.addEvent(sid, 'isolation-required', {});
      if (studio) {
        session = store.updateSession(sid, { worktree_path: worktreePathFor(project, sid), branch: branchFor(project, sid) });
        store.addEvent(sid, 'studio-base', { base: studio.base });
      }
      if (task) store.addMessage(sid, 'in', 'task', task);
      store.db.exec('COMMIT');
    } catch (error) { store.db.exec('ROLLBACK'); throw error; }
  } else session = store.createSession(reservation);
  // Do not leak an in-memory cancellation ticket if the durable reservation itself failed.
  pendingLaunches.set(sid, ticket);
  store.addEvent(sid, 'launch-queued', { tool, dir: project?.path, autonomy, effort, model, fastMode: activeFastMode, orchestration });
  if (task && !isolatedLaunch && !profile) store.addMessage(sid, 'in', 'task', task);
  emitSessionStatus(session, { previousStatus: null, source: 'launch-queued' });
  bus.emit('event', { type: 'session-created', session: sid, tool, project: project?.name });
  return { sid, ticket, session, project, tool, task, effort, autonomy, model, activeFastMode, orchestration, paneName, studio, isolatedLaunch };
}

function assertLaunchActive(spec) {
  const current = store.getSession(spec.sid);
  if (spec.ticket.cancelled || !current || current.status !== 'starting') {
    const e = new Error('launch cancelled');
    e.code = 'launch-cancelled';
    throw e;
  }
}

async function completeLaunch(spec) {
  const { sid, ticket, project, tool, task, effort, autonomy, model, activeFastMode, orchestration } = spec;
  const timings = {};
  const phase = async (name, fn) => {
    const t = performance.now();
    try { return await fn(); } finally { timings[name] = Math.round(performance.now() - t); }
  };
  assertLaunchActive(spec);
  // New work only: never kill/strand an existing conversation or consume reboot-recovery attempts.
  await phase('resource-headroom', async () => assertResourceHeadroom(await sampleHostResources()));
  assertLaunchActive(spec);
  if (tool === 'agy') {
    await phase('auth', () => assertAgyCliLoggedIn());
    await phase('statusline', () => ensureAgyStatuslineHook().catch((e) => console.error('[aios] agy statusline hook install failed:', e.message)));
  }
  // Pre-flight spec-sharpen (#3, flag preflightGrill, default OFF): interrogate the task against the repo
  // and prepend an ADVISORY sharpened brief to the agent's first prompt (original task preserved + kept
  // authoritative). Fully fail-open + hard-bounded; resume() never reaches here. Title/message keep the
  // original task.
  let launchTask = task;
  if (helperEnabled(project?.id, 'preflight') && task && task.trim()) {
    try {
      const pf = await phase('preflight', () => preflightSpec({ sid, project, task }));
      if (pf.status === 'success' && pf.spec) {
        const composed = composeTask(pf.spec, pf.questions, task);
        if (composed.length <= 16000) launchTask = composed; // argv-size guard; else fall back to original
      }
    } catch (e) {
      console.error('[aios] preflight skipped (fail-open):', e?.message || e);
    }
  }
  assertLaunchActive(spec);
  // Inject distilled lessons from PAST sessions in this repo (advisory; gated on the lessons helper).
  // Reuses EmbodiSkill-classified, success-gated skill-fix lessons only; prepended so the agent sees them
  // ahead of the (possibly preflight-composed) task. Fail-open + argv-size guarded.
  if (helperEnabled(project?.id, 'lessons') && task && task.trim()) {
    try {
      const ls = retrieveLessons({ projectId: project.id, queryText: task, k: 3 });
      const block = formatLessons(ls);
      if (block && block.length + launchTask.length + 48 <= 16000) {
        launchTask = `<relevant_lessons>\n${block}\n</relevant_lessons>\n\n${launchTask}`;
        noteLessonReuse(project.id, ls.map((l) => l.id));
      }
    } catch (e) {
      console.error('[aios] lessons inject skipped (fail-open):', e?.message || e);
    }
  }
  // Explicit operator Teach corrections are durable project rules, not another report to reread.
  // Put the bounded active set in every future task launch and record the exact session that received
  // each rule so Knowledge can distinguish "saved" from "actually used by an autonomous run".
  if (project?.id && task && task.trim()) {
    try {
      const standards = formatProjectStandards(project.id);
      if (standards.text && standards.text.length + launchTask.length + 48 <= 16000) {
        launchTask = `<project_rules>\n${standards.text}\n</project_rules>\n\n${launchTask}`;
        noteStandardsUsed(project.id, standards.ids, { sessionId: sid });
      }
    } catch (e) {
      console.error('[aios] project rules inject skipped (fail-open):', e?.message || e);
    }
  }
  // codex only: snapshot the rollout set right before launch so captureCodexUuid can diff for the NEW
  // rollout codex creates — recording its UUID (store.codex_uuid) makes the transcript/resume findable
  // even when the rollout's cwd differs from the project path (the operator's cwd-mismatch failure).
  const rolloutStarted = performance.now();
  const codexBefore = tool === 'codex' ? new Set(await codexRolloutFiles(continuationCodexSessions(sid)).catch(() => [])) : null;
  if (tool === 'codex') timings['rollout-scan'] = Math.round(performance.now() - rolloutStarted);
  // Per-session worktree isolation (opt-in per project, #isolation helper). Once enabled this is a
  // safety contract: fail CLOSED if the path is not itself a repo or worktree setup fails. An operator
  // can still choose shared-directory behavior explicitly by disabling the helper.
  let wt = spec.preparedWorktree || null;
  if (!wt && spec.isolatedLaunch) {
    if (!project?.path) throw Error('An isolated session requires a project checkout.');
    const contract = deployContract(project.id);
    // A project may ship from a durable release branch rather than origin/HEAD. Fork every new
    // isolated session from that declared branch so the agent starts with what production actually
    // runs, instead of silently editing and later deploying an older default-branch snapshot.
    wt = await phase('worktree', async () => isolatedWorktreeForLaunch({
      repoPath: project.path,
      sid,
      project,
      baseBranch: spec.studio?.base || (contract ? await isolatedReleaseBase({
        ...contract, project_path: project.path, project_repository_paths: projectRepositoryPaths(project.id),
      }) : ''),
    }));
  }
  if (spec.isolatedLaunch && (!wt || wt.reused || wt.path !== worktreePathFor(project, sid) || wt.branch !== branchFor(project, sid))) {
    throw Error('A fresh isolated worktree is required for this session');
  }
  if (spec.studio) {
    if (!wt || wt.reused || wt.path !== spec.session.worktree_path || wt.branch !== spec.session.branch) {
      throw new Error('A fresh isolated worktree is required for each parallel session');
    }
    const info = await gitOut(wt.path, ['rev-parse', '--verify', 'HEAD^{commit}']);
    const branch = await gitOut(wt.path, ['symbolic-ref', '--short', 'HEAD']);
    if (info.error || info.text !== spec.studio.base || branch.error || branch.text !== wt.branch) {
      throw new Error('Parallel worktree does not match the reserved branch and commit');
    }
  }
  spec.worktree = wt;
  assertLaunchActive(spec);
  const name = await phase('tmux-and-agent', () => startPane({ sid, project, tool, task: launchTask, effort, autonomy, model, fastMode: activeFastMode, orchestration, resume: false, cwd: wt?.path, paneName: spec.paneName, viaProxy: spec.preparedWorktree ? true : undefined }));
  if (ticket.cancelled || store.getSession(sid)?.status !== 'starting') {
    await tmuxOk('kill-session', '-t', name);
    assertLaunchActive(spec);
  }
  const s = store.updateSession(sid, {
    status: 'working', desired_status: 'working', runtime_status: 'running',
    runtime_boot_id: BOOT_ID, runtime_heartbeat_at: now(), status_reason: 'launch-ready',
    recovery_attempts: 0, tmux: name, last_activity: now(),
    ...(wt ? { worktree_path: wt.path, branch: wt.branch } : {}),
  });
  // Publish registry ownership and retire the cancellation ticket immediately after the durable Working
  // transition. Manifest/event telemetry below is ancillary and must never leave a live pane orphaned.
  register(s);
  pendingLaunches.delete(sid);
  // LAUNCH CONTRACT (launch_contract.js): the immutable birth record resume() verifies against.
  writeManifest(sid, {
    tool, project_path: project?.path || null, cwd: wt?.path || project?.path || null,
    worktree_path: wt?.path || null, branch: wt?.branch || null,
    autonomy, effort, model, orchestration, fastMode: activeFastMode,
    task_head: String(task || '').slice(0, 400),
  }).catch((e) => console.error('[aios] manifest write failed (fail-open):', e?.message || e));
  timings.total = now() - ticket.startedAt;
  try { store.addEvent(sid, 'launch', { tool, dir: wt?.path || project?.path, task: task || null, autonomy, effort, model, fastMode: activeFastMode, orchestration, worktree: wt?.path || null, branch: wt?.branch || null, timings }); }
  catch (e) { console.error('[aios] launch event write failed (fail-open):', e?.message || e); }
  if (codexBefore) captureCodexUuid(sid, codexBefore); // fire-and-forget; async + fail-open, never blocks launch
  try {
    emitSessionStatus(s, { previousStatus: 'starting', source: 'launch' });
    bus.emit('changed');
    bus.emit('event', { type: 'launch', session: sid, tool, project: project?.name, timings });
  } catch (e) { console.error('[aios] launch notification failed (fail-open):', e?.message || e); }
  if (timings.total >= 1000) console.log(`[aios] launch ${sid} ready in ${timings.total}ms ${JSON.stringify(timings)}`);
  return s;
}

async function failLaunch(spec, error) {
  pendingLaunches.delete(spec.sid);
  const current = store.getSession(spec.sid);
  const cleanupArtifacts = spec.ticket.cancelled || error?.code === 'launch-cancelled' || current?.status === 'starting';
  // Both startPane and this outer boundary clean the known name; idempotence covers failures before,
  // during, and after tmux creation. A fresh isolation worktree is also a launch artifact on every failure,
  // not only explicit cancellation.
  if (cleanupArtifacts && spec.paneName) await tmuxOk('kill-session', '-t', spec.paneName);
  if (cleanupArtifacts && spec.worktree && !spec.worktree.reused && spec.project?.path) {
    await removeWorktree({ repoPath: spec.project.path, path: spec.worktree.path, branch: spec.worktree.branch })
      .catch((e) => console.error('[aios] failed launch worktree cleanup failed:', e?.message || e));
  }
  scheduleSessionStorageCleanup(spec.sid);
  if (error?.code === 'launch-cancelled' || !current || current.status !== 'starting') return current;
  const message = String(error?.message || error || 'launch failed').slice(0, 500);
  const failed = store.updateSession(spec.sid, {
    status: 'error', desired_status: 'error', runtime_status: 'error',
    runtime_boot_id: BOOT_ID, runtime_heartbeat_at: now(), status_reason: 'launch-failed',
    summary: `Launch failed: ${message}`, question: null, ended_at: now(), exit_code: -1, last_activity: now(),
  });
  store.addEvent(spec.sid, 'launch-error', { error: message, elapsed_ms: now() - spec.ticket.startedAt });
  emitSessionStatus(failed, { previousStatus: 'starting', source: 'launch-error' });
  bus.emit('event', { type: 'launch-error', session: spec.sid, error: message });
  scheduleTemporaryProjectCleanup(spec.project?.id);
  return failed;
}

// Compatibility path for internal callers that need a fully-started session.
export async function launch(args) {
  const spec = reserveLaunch(args);
  try { return await completeLaunch(spec); }
  catch (e) { await failLaunch(spec, e); throw e; }
}

// UI path: persist + return the starting row synchronously, then finish expensive setup off-request.
export function queueLaunch(args) {
  const spec = reserveLaunch(args);
  setImmediate(() => completeLaunch(spec).catch(async (e) => {
    await failLaunch(spec, e);
    if (e?.code !== 'launch-cancelled') console.error('[aios] queued launch failed:', e?.stack || e);
  }));
  return spec.session;
}

// Authenticated device import has already reserved the immutable session ID and a
// complete local checkout. Reuse the ordinary launch implementation and input hooks.
export async function launchPreparedSession(sid, { waitForLaunch = false } = {}) {
  const s = store.getSession(sid);
  if (!s?.execution_checkout || remoteSession(s) || s.execution_dormant || s.status_reason !== 'execution-staged') throw new Error('Prepared session is not ready');
  await assertExecutionSessionCheckout(s);
  const project = store.getProject(s.project_id);
  const task = store.messagesFor(sid, 100000).filter(m => m.direction === 'in').sort((a, b) => a.id - b.id)[0]?.text || null;
  const ticket = { sid, cancelled: false, startedAt: now() };
  const session = store.updateSession(sid, { status: 'starting', desired_status: 'working', runtime_status: 'starting', status_reason:'launching-cli' });
  const spec = { sid, ticket, session, project, tool: s.tool, task, effort: s.effort, autonomy: s.autonomy,
    model: s.model, activeFastMode: !!s.fast_mode, orchestration: s.orchestration, paneName: s.tmux,
    preparedWorktree: { path: s.worktree_path, branch: s.branch, reused: true } };
  pendingLaunches.set(sid, ticket);
  if (waitForLaunch) {
    try { return await completeLaunch(spec); }
    catch (error) { await failLaunch(spec, error); throw error; }
  }
  setImmediate(() => completeLaunch(spec).catch(error => failLaunch(spec, error)));
  return session;
}

// Relaunch a stopped session, continuing the tool's conversation in the same project.
const settingsForRelaunch = Symbol('validated local settings');
const nativeReopenGuard = Symbol('verified live Codex upgrade');
const operatorResume = Symbol('operator resume');
async function resumeNow(sid, { force = false, waitForInput = false, preserveStatus = null, recoveryReason = 'resume', maintenanceToken = null, [settingsForRelaunch]: settings, [nativeReopenGuard]: beforeReplace, [operatorResume]: requested } = {}) {
  const stored = store.getSession(sid);
  if (!stored) throw new Error('no such session');
  const s = { ...stored, ...settings };
  if (s.execution_history_only && !requested) throw Object.assign(new Error('This is a preserved historical session. Its original native conversation was unavailable before migration; no replacement conversation has been started. Messages and available files are retained.'), { code: 'execution-history-only', status: 409 });
  if (!TOOLS[s.tool]) throw new Error('unknown tool: ' + s.tool);
  const recoveryCancelled = () => {
    if (requested) {
      const current = store.getSession(sid);
      return !current || current.tmux !== requested.tmux || remoteSession(current) || current.execution_dormant
        || current.runtime_status === 'stopping' || stopIntent(sid) !== requested.intent;
    }
    if (recoveryReason !== 'boot-recovery' && recoveryReason !== 'storage-maintenance') return false;
    if (recoveryReason === 'storage-maintenance' && storageMaintenanceFor(sid)?.token !== maintenanceToken) return true;
    const current = store.getSession(sid);
    return !current || current.tmux !== s.tmux || !['working', 'waiting'].includes(current.desired_status)
      || /^operator-/.test(current.status_reason || '');
  };
  const checkRecovery = () => {
    if (recoveryCancelled()) throw Object.assign(new Error('Recovery cancelled by newer session intent'), { code: 'recovery-cancelled', status: 409 });
    if (requested) {
      assertExecutionAvailable(sid);
      assertStorageSessionAvailable(sid);
    }
  };
  checkRecovery();
  if (s.tool === 'agy') {
    await assertAgyCliLoggedIn();
    await ensureAgyStatuslineHook().catch((e) => console.error('[aios] agy statusline hook install failed:', e.message));
  }
  const presence = await sessionLiveness.probe(s.tmux);
  checkRecovery();
  if (presence === 'unknown') throw sessionHealthError();
  const alive = presence === 'alive';
  // A tmux pane lingers at a shell prompt after the agent (claude/codex/agy) exits, so `has-session`
  // alone means "pane exists", NOT "agent running". Inspect the process, not possibly stale DB status.
  if (alive && !force) {
    const cmd = await paneCmd(s.tmux);
    checkRecovery();
    if (!cmd) throw sessionHealthError();
    if (requested && reg.get(sid)?.resumedUntil > now() && SHELLS.has(cmd)) return store.getSession(sid);
    if (!SHELLS.has(cmd)) {
      // The UI can be stale while the original agent is still alive. Resume then means reattach,
      // not kill/relaunch. Explicit settings/model force-resumes retain their existing behavior.
      const attached = adoptLiveSession(s, recoveryReason === 'boot-recovery' ? 'boot-adopted' : 'resume-adopted');
      if (!attached) throw sessionHealthError();
      return waitForInput ? { ...attached, input_ready: await waitForAgentInput(s.tmux) } : attached;
    }
  }
  // Check registered dependencies before scanning native history, reading Git or changing durable intent.
  const project = s.project_id ? store.getProject(s.project_id) : null;
  const storageConfig = liveStorageConfig();
  const refuseIsolation = () => {
    store.addEvent(sid, 'resume-refused', { reason: 'isolation-lost', worktree_path: s.worktree_path });
    throw Object.assign(Error('Cannot restore the isolated worktree for ' + sid + ' (' + (s.worktree_path || 'no checkout recorded') +
      '). Refusing to relaunch in the shared checkout. Check the release branch and create a new isolated session or restore the original workspace.'),
      { code: 'isolation-lost', isolationLost: true, sid, status: 409 });
  };
  // A failed reservation never acquired a cwd. Check before operator resume
  // can seed a fresh conversation from project.path, including forced recovery.
  const reserved = store.db.prepare("SELECT 1 FROM events WHERE session_id=? AND type='isolation-required' LIMIT 1").get(sid);
  const manifest = await agentManifest(s);
  if (!s.worktree_path && (reserved || manifest?.worktree_path || s.execution_checkout ||
      s.project_id && helperEnabled(s.project_id, 'isolation'))) refuseIsolation();
  if (s.worktree_path && !s.execution_checkout && project?.path && sameStoragePath(s.worktree_path, project.path)) refuseIsolation();
  // Studio never resumes a sibling via --last, a cwd heuristic or a reseeded conversation.
  const studio = isStudioSession(sid);
  if (studio && ['codex', 'claude'].includes(s.tool)) {
    if (!s.worktree_path || !exclusiveBinding(store.db, s)) throw Object.assign(Error('Cannot verify this parallel session’s exact conversation. The original was retained.'), { status: 409 });
    if (s.tool === 'codex') {
      const file = pickRolloutByUuid(await codexRolloutFiles(continuationCodexSessions(sid)), s.codex_uuid);
      if (!file || !await assertNativeIdentity(file, 'codex', s.codex_uuid).then(() => true, () => false)) throw Object.assign(Error('The parallel Codex history is unavailable.'), { status: 409 });
    }
    checkRecovery();
  }
  if (s.tool === 'pi') {
    if (s.execution_history_only || !s.worktree_path && !project?.path) throw Object.assign(Error('The original Pi workspace is unavailable.'), { status: 409 });
    // Verify before a settings change or recovery can replace the original live pane.
    await preparePi(DATA_DIR, sid, projectFileRoot(s), TOOL_PATH, { ...s, resume: true });
    checkRecovery();
  }
  if (storageConfig && !requested) await assertLiveStorage(Object.values(resumeDependencies(s, project)).flat(), storageConfig);
  const prepared = requested && await prepareOperatorResume(s, project, checkRecovery);
  const local = prepared?.saved || localResume(sid);
  const fresh = !!prepared?.fresh;
  if ((studio || s.tool === 'pi') && (fresh || prepared?.relocate)) throw Object.assign(Error('This session requires the original conversation and workspace.'), { status: 409 });
  if (local?.original && (local.original.project_id !== s.project_id || !s.agent_since && local.original.tool !== s.tool
      || local.workspace && !prepared?.relocate && local.workspace.cwd !== s.worktree_path)) {
    throw Object.assign(Error('Local session identity changed. The saved workspace was retained.'), { status: 409 });
  }
  if (local?.workspace) {
    s.execution_checkout = 1;
    s.worktree_path = local.workspace.cwd;
  }
  if (s.worktree_path && store.db.prepare('SELECT 1 FROM sessions WHERE id<>? AND worktree_path=? AND execution_dormant=0 LIMIT 1').get(sid, s.worktree_path)) refuseIsolation();
  assertDiskHeadroom(s.worktree_path || project?.path);
  if (!fresh && isContinuation(sid) && s.tool === 'codex' && !s.codex_uuid) {
    await bindCodexLaunchTranscript(sid, { files: await codexRolloutFiles(continuationCodexSessions(sid)) });
    s.codex_uuid = store.getSession(sid)?.codex_uuid;
  }
  if (!fresh && (s.execution_checkout || s.agent_since) && s.tool === 'codex' && !s.codex_uuid) {
    throw Object.assign(new Error('This device session has no proven native conversation yet. The original request is retained; no other conversation was resumed.'), { code: 'codex-transcript-missing' });
  }
  // Missing native history is not permission to --continue somebody else's latest conversation, nor
  // to kill a still-live agent and discover the loss afterwards. First look for this EXACT UUID.
  if (!fresh && s.tool === 'claude' && s.claude_transcript && !(await findClaudeLog(null, s))) {
    const error = new Error('Cannot resume Claude: this session’s native transcript is missing. The original AIOS messages are preserved; no other conversation was resumed.');
    error.code = 'claude-transcript-missing';
    store.addEvent(sid, 'resume-refused', { reason: error.code, native: claudeResumeId(s.claude_transcript) });
    throw error;
  }
  checkRecovery();
  // Restore the exact archived tree (including dirty/untracked work) BEFORE ensureWorktree
  // can recreate a checkout from a branch. Offline/corrupt storage must leave the session stopped.
  const restoredArchive = await restoreArchivedWorktree(s);
  const afterRestore = store.getSession(sid);
  if (!requested && restoredArchive && (!afterRestore || (afterRestore.revision !== s.revision && /^operator-/.test(afterRestore.status_reason || '')))) {
    throw Object.assign(new Error('Resume cancelled by newer operator intent; restored files are preserved'), { code: 'recovery-cancelled' });
  }
  checkRecovery();
  let durableStatus = fresh ? 'working' : ['working', 'waiting'].includes(preserveStatus)
    ? preserveStatus
    : (['working', 'waiting'].includes(s.desired_status) ? s.desired_status : 'working');
  const beginReplacement = async () => {
    if (beforeReplace) await beforeReplace();
    if (alive) await (settings ? tmux : tmuxOk)('kill-session', '-t', s.tmux);
    checkRecovery();
    if (requested) return;
    store.updateSession(sid, {desired_status:durableStatus,runtime_status:'recovering',
      runtime_boot_id:BOOT_ID,runtime_heartbeat_at:now(),status_reason:recoveryReason});
  };
  // A settings click is not permission to lose the one remaining live copy.
  // Verify its native identity and checkout before stopping the old terminal.
  if (alive && settings && s.tool === 'codex') {
    const file = s.codex_uuid && pickRolloutByUuid(await codexRolloutFiles(continuationCodexSessions(sid)), s.codex_uuid);
    if (!file || !await assertNativeIdentity(file,'codex',s.codex_uuid).then(()=>true,()=>false)) {
      throw Object.assign(Error('The original Codex conversation is unavailable for restart. The running terminal and settings were kept.'), {code:'codex-transcript-missing',status:409});
    }
  }
  // Isolated session: reuse its worktree (re-`git worktree add` if the registration was pruned). Its
  // cwd wins over project.path for the pane AND the codex rollout lookup.
  let cwd = undefined;
  if (s.execution_checkout) {
    cwd = await assertExecutionSessionCheckout(s, { importedFiles: local?.workspace?.basis === 'imported files' });
  } else if (s.worktree_path && project?.path) {
    // A lost branch of an established checkout must never be recreated
    // from today's default branch when both the files and ref disappeared.
    if ((reserved || manifest?.worktree_path) && !existsSync(s.worktree_path) &&
        (!s.branch || (await gitOut(project.path, ['show-ref', '--verify', '--quiet', 'refs/heads/' + s.branch])).error)) refuseIsolation();
    try {
      const wt = await ensureWorktree({ repoPath: project.path, sid, project, desiredPath: s.worktree_path, desiredBranch: s.branch });
      cwd = wt?.path;
    } catch (e) {
      console.error('[aios] worktree resume reuse failed:', e?.message || e);
      // Unknown storage/Git evidence is an availability failure, not proof that
      // isolation was lost. Keep its diagnostics and 503 through storage-resume.
      if (e?.status === 503) {
        store.addEvent(sid, 'resume-refused', { reason: e.code || 'worktree-unavailable', worktree_path: s.worktree_path });
        throw e;
      }
    }
  }
  // FAIL CLOSED on lost isolation. This used to fall through to the shared checkout, which silently
  // dropped the deploy interlock: startPane derives `isolated = cwd !== project.path`, so a shared-tree
  // cwd omits AIOS_NO_DEPLOY=1 and the relaunched agent can deploy from the live checkout while the DB
  // row still claims a worktree. Automatic recovery (supervisor exit-recovery calls resume with
  // force:true) makes that reachable with no human in the loop, so restore the recorded worktree or
  // refuse — `force` overrides a launch-manifest mismatch only, never isolation (see resume_policy.js).
  if (isolationResumeBlocked({ worktreePath: s.worktree_path, restoredCwd: cwd })) {
    refuseIsolation();
  }
  // VERIFIED RESUME (v4 Phase 3, launch_contract.js): heal silently-lost flags from the manifest
  // (the lost-autonomy-flags incident class); refuse identity drift loudly instead of degrading.
  {
    let actualBranch = null;
    if (cwd) { try { actualBranch = (await exec('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'],
      { timeout: 30_000, killSignal: 'SIGKILL', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })).stdout.trim(); } catch {} }
    if (cwd && recoveryReason === 'storage-maintenance' && !actualBranch) {
      throw Object.assign(Error('Maintenance resume could not verify the current worktree branch; files and conversation were retained.'), { code: 'worktree-branch-unavailable', status: 503 });
    }
    const checkedSession = local?.workspace && !s.agent_since ? { ...s, worktree_path: local.original.worktree_path } : s;
    const v = verifyResume(manifest, checkedSession, { branch: actualBranch });
    const maintenance = storageMaintenanceFor(sid);
    const branchPreserved = storageBranchCheckpointAllows({ manifest, verdict: v, pending: maintenance, session: s,
      actualBranch, actualWorktreePath: cwd, projectPath: project?.path, maintenanceToken, recoveryReason, pathsEqual: sameStoragePath });
    if (branchPreserved && !await storageBranchEvidenceValid(maintenance.branchCheckpoint)) {
      throw Object.assign(Error('The recovered branch checkpoint evidence changed or is unavailable; maintenance recovery remains fenced.'),
        { code: 'storage-branch-evidence-invalid', status: 409 });
    }
    if (Object.keys(v.restore).length) {
      store.updateSession(sid, v.restore);
      store.addEvent(sid, 'manifest-restored', v.restore);
      console.log(`[aios] resume ${sid}: restored ${Object.keys(v.restore).join(', ')} from the launch manifest`);
    }
    if (branchPreserved) store.addEvent(sid, 'storage-maintenance-branch-preserved', { branch: actualBranch,
      launched_branch: manifest.branch, source: maintenance.branchCheckpoint.source });
    if (!v.ok && (!force || beforeReplace) && !branchPreserved) {
      store.addEvent(sid, 'resume-refused', { mismatches: v.mismatches });
      const err = new Error('resume refused — launch-contract mismatch: ' + v.mismatches.join(' ; ') + ' (retry with force to override)');
      err.code = 'manifest-mismatch';
      throw err;
    }
  }
  // codex resume is global-most-recent by default; pin it to THIS project's conversation — prefer the
  // UUID captured at launch (cwd-independent), then fall back to the cwd-match lookup (worktree-aware).
  let resumeId = !fresh && s.tool === 'codex' ? (s.codex_uuid || (await findCodexSession(cwd || project?.path || process.env.HOME).catch(() => null))) : null;
  if (s.tool === 'codex' && resumeId && !s.codex_uuid) store.updateSession(sid, { codex_uuid: resumeId }); // backfill so the story/next resume match by UUID
  let continueConversation = !fresh;
  let resumeTask = null;
  if (!fresh && s.tool === 'claude') {
    // A first-launch trust screen appears BEFORE Claude writes a transcript. If that gate exits, a
    // later `claude --continue` has nothing provider-side to recover even though AIOS durably retained
    // the entire task. Only reseed when there is exactly one operator input (the launch task) and no
    // native conversation; any real follow-up or transcript keeps normal --continue semantics.
    const nativeConversation = await findClaudeLog(cwd || project?.path || process.env.HOME, s, {
      claimed: store.otherClaudeTranscripts(sid), allowHeuristic: !requested && !s.agent_since,
    }).catch(() => null);
    resumeId = claudeResumeId(nativeConversation);
    if ((requested || studio || s.agent_since) && !resumeId) throw Error('The original Claude conversation changed during resume. Please retry.');
    resumeTask = originalTaskSeed(store.messagesFor(sid, 20), { hasNativeConversation: !!nativeConversation || !!s.claude_transcript });
    if (resumeTask) {
      continueConversation = false;
      durableStatus = 'working';
      store.addEvent(sid, 'resume-reseed', { reason: 'native-conversation-missing', task_message: true });
    }
  }
  checkRecovery();
  const codexBefore = fresh && s.tool === 'codex' ? new Set(await codexRolloutFiles(join(localRoot(sid), 'native/codex/sessions'))) : null;
  checkRecovery();
  await beginReplacement();
  const name = await startPane({
    sid,
    project,
    tool: s.tool,
    task: resumeTask,
    effort: s.effort,
    autonomy: s.autonomy,
    model: s.model,
    fastMode: s.tool === 'codex' && modelSupportsFast(s.model || TOOLS[s.tool]?.model) && !!s.fast_mode,
    orchestration: s.orchestration,
    viaProxy: !!s.codex_via_proxy,
    resume: continueConversation,
    resumeId,
    local,
    appendLog: true,
    cwd,
  });
  if (recoveryCancelled()) {
    await tmuxOk('kill-session', '-t', name);
    checkRecovery();
  }
  store.addEvent(sid, 'resume', { tmux: name, resumeId, reason: recoveryReason, restored_status: durableStatus, reseeded: !!resumeTask, fresh });
  const updated = store.updateSession(sid, {
    ...settings,
    // Local recovery does not register an execution repository or grant release authority.
    ...(prepared ? { local_resume: JSON.stringify(local), worktree_path: s.worktree_path, execution_history_only: 0 } : {}),
    ...(fresh ? { codex_uuid: null, claude_transcript: null, structured_question: null, provider_issue: null,
      ...(s.tool === 'codex' ? { codex_via_proxy: 1 } : {}) } : {}),
    status: durableStatus,
    desired_status: durableStatus,
    runtime_status: 'running',
    runtime_boot_id: BOOT_ID,
    runtime_heartbeat_at: now(),
    status_reason: recoveryReason,
    recovery_attempts: 0,
    tmux: name,
    ended_at: null,
    exit_code: null,
    ...(durableStatus === 'waiting' ? {} : { question: null }),
    ...(['boot-recovery', 'storage-maintenance'].includes(recoveryReason) ? {} : { last_activity: now() }),
  });
  if (codexBefore) {
    store.addEvent(sid, 'launch', { tool: s.tool, dir: cwd || project?.path || process.env.HOME, task: null, local_resume: true });
    captureCodexUuid(sid, codexBefore);
  }
  // Replace the registry generation so a poll that observed the intentional kill/recreate gap cannot
  // retire the new pane when its stale `has-session = false` result arrives. Keep terminal subscribers
  // attached across the relaunch; only the lifecycle generation changes.
  const previousEntry = reg.get(sid);
  if (previousEntry) { previousEntry.tailRetired = true; stopTerminalTail(previousEntry); }
  reg.delete(sid);
  const resumedEntry = register(updated);
  resumedEntry.resumedUntil = now() + LAUNCH_GRACE_MS;
  if (['boot-recovery', 'storage-maintenance'].includes(recoveryReason) && durableStatus === 'waiting') resumedEntry.restoredWaitingSince = now();
  if (previousEntry) resumedEntry.subscribers = previousEntry.subscribers;
  watchTerminalTail(resumedEntry);
  // A resumed waiting session briefly renders its startup/loading screen before the old prompt. Keep
  // the durable Needs You state through that grace instead of letting one transitional poll erase it.
  if (durableStatus === 'waiting') resumedEntry.preserveWaitingUntil = now() + LAUNCH_GRACE_MS;
  // grace window: a freshly relaunched pane reprints the old conversation (which may include 401s
  // from before the relaunch) before the first new exchange — don't let detect.js re-flag it as
  // authNeeded during that reprint. Cleared naturally once a healthy ⏺/⎿ line appears (see detect.js).
  const re = reg.get(sid);
  if (re) re.authGraceUntil = now() + AUTH_GRACE_MS;
  emitSessionStatus(updated, { previousStatus: s.status, source: recoveryReason === 'boot-recovery' ? 'boot-recovery' : 'resume' });
  bus.emit('changed');
  bus.emit('event', { type: 'resume', session: sid });
  if (!waitForInput) return updated;
  return { ...updated, input_ready: await waitForAgentInput(name) };
}

export function resume(sid, options = {}) {
  if (agentChanges.active(sid)) return Promise.reject(Error('Agent change in progress.'));
  try { assertExecutionAvailable(sid); } catch (error) { return Promise.reject(error); }
  if (nodeForSession(sid)) return executionRequest(sid, '/execution/resume', { method: 'POST', body: options, timeout: 60000 });
  try { assertStorageSessionAvailable(sid, options.maintenanceToken); } catch (error) { return Promise.reject(error); }
  const inflight = pendingResumes.get(sid);
  if (inflight) return inflight;
  try { assertSessionNotCleaning(sid); } catch (error) { return Promise.reject(error); }

  // Polling must ignore the expected interval between killing the old pane and publishing its replacement.
  // A poll already waiting on tmux is handled by markExited's registry-generation ownership check below.
  const entry = reg.get(sid);
  if (entry) entry.relaunching = true;
  const attempt = withSessionArchiveLock(sid, () => resumeNow(sid, options)).finally(() => {
    pendingResumes.delete(sid);
    // On failure resumeNow leaves the old registry generation in place. Let polling reconcile it again.
    if (entry && reg.get(sid) === entry) entry.relaunching = false;
  });
  pendingResumes.set(sid, attempt);
  return attempt;
}

export function sessionBusyForCleanup(sid) {
  return pendingLaunches.has(sid) || pendingResumes.has(sid) || agentChanges.active(sid);
}

function markExited(entry, code, { reason = 'unexpected-exit' } = {}) {
  if (reason === 'unexpected-exit' && storageMaintenanceFor(entry.id)) return false;
  // pollOnce works from a snapshot of registry entries and awaits tmux. A model/settings relaunch can
  // replace an entry while that await is in flight. Never let the old generation mark or delete the new one.
  if (reg.get(entry.id) !== entry) return false;
  if (reason === 'unexpected-exit' && (entry.relaunching || pendingResumes.has(entry.id))) return false;
  const s = store.getSession(entry.id);
  if (s && s.status !== 'exited') {
    const updated = store.updateSession(entry.id, {
      status: 'exited', runtime_status: 'exited', runtime_boot_id: BOOT_ID,
      runtime_heartbeat_at: now(), status_reason: reason,
      ...(reason.startsWith('operator-') ? { question: null } : {}),
      ended_at: now(), exit_code: code,
      ...(reason === 'unexpected-exit' ? {} : { last_activity: now() }),
    });
    store.addEvent(entry.id, 'exit', { code, reason, desired_status: updated.desired_status, previous_last_activity: s.last_activity });
    emitSessionStatus(updated, { previousStatus: s.status, source: 'exit' });
    bus.emit('changed');
    bus.emit('event', { type: 'exit', session: entry.id });
    if (!['starting', 'working', 'waiting'].includes(updated.desired_status)) {
      scheduleTemporaryProjectCleanup(s.project_id);
      scheduleSessionStorageCleanup(entry.id);
    }
  }
  for (const res of entry.subscribers) {
    try {
      res.write('event: ended\ndata: {}\n\n');
    } catch {}
  }
  entry.tailRetired = true;
  reg.delete(entry.id);
  clearClaudeLifecycle(entry.id);
  stopTerminalTail(entry);
  return true;
}

// Reconcile metadata only. Never send input, recreate a pane, manufacture a report or clear a
// dismissal. Recheck durable intent after asynchronous observation so Stop/Kill wins the race.
function adoptLiveSession(observed, source = 'runtime-adopted') {
  const s = store.getSession(observed.id);
  const explicit = source === 'resume-adopted';
  if (!s || s.tmux !== observed.tmux || s.desired_status !== observed.desired_status
      || (!explicit && /^(operator-|launch-interrupted)/.test(s.status_reason || '')) || s.runtime_status === 'stopping') return null;
  const desired = ['working', 'waiting'].includes(s.desired_status) ? s.desired_status : explicit ? 'working' : s.status;
  if (!['working', 'waiting'].includes(desired)) return null;
  const existing = reg.get(s.id);
  if (existing && !existing.tailRetired && s.status === desired && s.runtime_status === 'running' && s.ended_at == null) return s;
  const adopted = store.updateSession(s.id, { status: desired, desired_status: desired,
    runtime_status: 'running', runtime_boot_id: BOOT_ID, runtime_heartbeat_at: now(),
    status_reason: source, recovery_attempts: 0, ended_at: null, exit_code: null });
  const entry = register(adopted);
  if (desired === 'waiting') entry.restoredWaitingSince = now();
  store.addEvent(s.id, source, { tmux: s.tmux, previous_boot_id: s.runtime_boot_id,
    previous_status: s.status, previous_ended_at: s.ended_at, restored_status: desired, agent_restarted: false });
  emitSessionStatus(adopted, { previousStatus: s.status, source });
  bus.emit('changed');
  return adopted;
}

function scheduleTemporaryProjectCleanup(projectId) {
  if (!projectId) return;
  setImmediate(() => cleanupTemporaryProject(projectId).then((result) => {
    if (result?.removed) {
      console.log(`[aios] removed temporary project ${projectId}${result.folderDeleted ? ' and its managed folder' : ''}`);
      bus.emit('changed');
    }
  }).catch((error) => console.error(`[aios] temporary project cleanup failed (${projectId}):`, error?.message || error)));
}

function scheduleSessionStorageCleanup(sessionId) {
  if (!sessionId) return;
  setImmediate(() => cleanupSessionStorage(sessionId)
    .catch((error) => console.error(`[aios] session scratch cleanup failed (${sessionId}):`, error?.message || error)));
}

async function recoverMissingSession(s) {
  if (storageMaintenanceFor(s.id)) return { skipped: true };
  const current = store.getSession(s.id);
  if (!current || current.tmux !== s.tmux || current.desired_status !== s.desired_status
      || !['working', 'waiting'].includes(current.desired_status) || /^operator-/.test(current.status_reason || '')) return { skipped: true };
  s = current;
  const intended = s.desired_status || s.status;
  const desired = ['working', 'waiting'].includes(intended) ? intended : 'working';
  const attempt = (Number(s.recovery_attempts) || 0) + 1;
  if (attempt > BOOT_RECOVERY_MAX_ATTEMPTS) {
    const failed = store.updateSession(s.id, {
      status: 'error', desired_status: 'error', runtime_status: 'error',
      runtime_boot_id: BOOT_ID, runtime_heartbeat_at: now(), status_reason: 'boot-recovery-exhausted',
      summary: `Automatic restart recovery stopped after ${BOOT_RECOVERY_MAX_ATTEMPTS} failed attempts. Resume this session manually.`,
      ended_at: now(), exit_code: -1,
    });
    store.addEvent(s.id, 'boot-recovery-exhausted', { attempts: attempt - 1, desired_status: desired });
    emitSessionStatus(failed, { previousStatus: s.status, source: 'boot-recovery-exhausted' });
    return { recovered: false, exhausted: true };
  }

  store.updateSession(s.id, {
    desired_status: desired,
    runtime_status: 'recovering',
    runtime_boot_id: BOOT_ID,
    runtime_heartbeat_at: now(),
    status_reason: 'boot-recovery',
    recovery_attempts: attempt,
  });
  store.addEvent(s.id, 'boot-recovery-start', {
    attempt,
    previous_last_activity: s.last_activity,
    previous_boot_id: s.runtime_boot_id || null,
    previous_runtime_status: s.runtime_status || null,
    desired_status: desired,
  });
  try {
    const recovered = await resume(s.id, {
      force: false, // recheck: a pane may have appeared after the boot inventory was captured
      preserveStatus: desired,
      recoveryReason: 'boot-recovery',
    });
    store.addEvent(s.id, 'boot-recovery-complete', { attempt, restored_status: desired, tmux: recovered.tmux });
    return { recovered: true, session: recovered };
  } catch (error) {
    const current = store.getSession(s.id);
    if (error?.code === 'recovery-cancelled' || !current || !['working', 'waiting'].includes(current.desired_status)
        || /^operator-/.test(current.status_reason || '')) return { skipped: true };
    if (error?.code === 'session-health-unavailable' || error?.code === 'storage-unavailable') {
      // Mounts can arrive after login. Keep intent and the restart budget until
      // the watcher has verified the volume, just as we do for unknown tmux state.
      store.updateSession(s.id, { runtime_status: s.runtime_status, status_reason: s.status_reason,
        recovery_attempts: s.recovery_attempts });
      if (error.code === 'storage-unavailable') retryStorageRecoveryAt = Date.now() + 15000;
      else discoveryDeferred = true;
      return { deferred: true };
    }
    const message = String(error?.message || error || 'unknown recovery failure').slice(0, 500);
    const failed = store.updateSession(s.id, {
      status: 'error',
      // Retain the pre-reboot intent while retries remain. A later service restart can retry; reaching
      // the durable budget above parks it instead of creating an infinite reboot/relaunch loop.
      desired_status: desired,
      runtime_status: 'error',
      runtime_boot_id: BOOT_ID,
      runtime_heartbeat_at: now(),
      status_reason: 'boot-recovery-failed',
      recovery_attempts: attempt,
      summary: `Automatic restart recovery failed: ${message}`,
      ended_at: now(),
      exit_code: -1,
    });
    store.addEvent(s.id, 'boot-recovery-failed', { attempt, error: message, desired_status: desired });
    emitSessionStatus(failed, { previousStatus: s.status, source: 'boot-recovery-failed' });
    console.error(`[aios] boot recovery failed (${s.id}, attempt ${attempt}/${BOOT_RECOVERY_MAX_ATTEMPTS}):`, message);
    return { recovered: false, error };
  }
}

// Reconcile durable intent <-> tmux on startup. A service/host restart may destroy the process, but
// it must not turn the last operator/agent state into a deliberate stop. Existing panes are adopted by
// this boot; missing working/waiting panes are relaunched with the same conversation and visible state.
export async function discover() {
  // Reconciliation can retire a partial launch or replace a missing pane.
  // Never base those decisions on a poll that began before discovery.
  const inventory = await sessionLiveness.inventory({ fresh: true });
  discoveryDeferred = !inventory.known;
  if (!inventory.known) return { deferred: true }; // retry without killing/relaunching anything
  const alive = inventory.names;
  let recovered = 0;
  let failedRecovery = 0;
  for (const s of store.listExpectedLiveSessions()) {
    if (storageMaintenanceFor(s.id)) continue;
    if (pendingResumes.has(s.id)) continue;
    if (s.status === 'starting') {
      // server.listen can accept a launch while this asynchronous boot reconciliation is still in
      // flight. A current-process ticket owns that row; completeLaunch will publish or clean it.
      if (pendingLaunches.has(s.id)) continue;
      // A queued launch exists only in this process. After a restart there is no background task left
      // to complete it. The real pane name was persisted before creation, so retire an already-created
      // pane as well as surfacing an actionable terminal state.
      if (alive.has(s.tmux)) await tmuxOk('kill-session', '-t', s.tmux);
      const failed = store.updateSession(s.id, {
        status: 'error',
        desired_status: 'error',
        runtime_status: 'error',
        runtime_boot_id: BOOT_ID,
        runtime_heartbeat_at: now(),
        status_reason: 'launch-interrupted',
        summary: 'Launch interrupted by service restart. Start a new session to retry.',
        question: null,
        ended_at: now(),
        exit_code: -1,
      });
      store.addEvent(s.id, 'launch-error', { error: 'service restarted during launch' });
      emitSessionStatus(failed, { previousStatus: 'starting', source: 'launch-error' });
      scheduleTemporaryProjectCleanup(s.project_id);
      scheduleSessionStorageCleanup(s.id);
    } else if (alive.has(s.tmux)) {
      const cmd = await paneCmd(s.tmux);
      if (!cmd) { discoveryDeferred = true; continue; }
      if (!SHELLS.has(cmd)) adoptLiveSession(s, 'boot-adopted');
      else if (s.status !== 'exited') register(s); // a lingering shell is not a recovered agent
    } else {
      const result = await recoverMissingSession(s);
      if (result.recovered) recovered++;
      else if (!result.skipped && !result.deferred) failedRecovery++;
    }
  }
  console.log(`[aios] discovered ${reg.size} live session(s); recovered ${recovered}; recovery failures ${failedRecovery}`);
}

// ---------------------------------------------------------------------------
// status poll loop
// ---------------------------------------------------------------------------
function hash(s) {
  return createHash('sha1').update(s).digest('hex');
}
// For idle/change detection: drop the volatile composer prompt line, rotating
// placeholder hint, and tool footer so they don't masquerade as activity (which
// otherwise keeps idle codex/claude sessions stuck in 'working').
function stableSnap(s) {
  return stripAnsi(s || '')
    .split('\n')
    .map((l) => l.replace(/[│╭╮╰╯─━┃▌▐]/g, '').trim())
    .filter((l) => l && !/^[›❯]/.test(l) && !/·\s*~\//.test(l) && !/\?\s*for shortcuts|to cycle|to interrupt$/.test(l))
    .join('\n');
}

let quotaCache = { ts: 0, data: null };
let quotaRefreshing = null;
function refreshQuota() {
  // single-flight: N concurrent /usage calls share one probe
  if (quotaRefreshing) return quotaRefreshing;
  quotaRefreshing = subscriptionStatus()
    .then((data) => { quotaCache = { ts: now(), data }; })
    .catch((e) => {
      quotaCache = { ts: now(), data: { generatedAt: now(), subscriptions: [], errors: [{ id: 'subscription-status', error: String(e.message || e) }] } };
    })
    .finally(() => { quotaRefreshing = null; });
  return quotaRefreshing;
}
async function quotaSnapshot() {
  const t = now();
  if (quotaCache.data && t - quotaCache.ts < QUOTA_CACHE_MS) return quotaCache.data;
  // Stale-while-revalidate: the subscription probe takes seconds — it made GET /usage (fetched on every
  // session open) stall ~4s whenever the cache expired. Serve the stale snapshot instantly and refresh
  // in the background; only a cold boot (no snapshot at all) waits for the probe.
  if (quotaCache.data) { refreshQuota(); return quotaCache.data; }
  await refreshQuota();
  return quotaCache.data;
}

function pct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n));
}

function publicWindow(w = {}) {
  const used = pct(w.usedPercent ?? (w.remainingPercent == null ? null : 100 - Number(w.remainingPercent)));
  const remaining = pct(w.remainingPercent ?? (used == null ? null : 100 - used));
  return {
    name: w.name || 'quota',
    usedPercent: used,
    remainingPercent: remaining,
    resetAt: w.resetAt || null,
  };
}

function quotaTargetForSession(s = {}) {
  const route = routeForModel(s.model || s.tool);
  return {
    id: route?.proxy || s.tool,
    model: route?.model || s.model || null,
    modelLabel: modelDisplayLabel(s.model) || route?.label || s.model || null,
  };
}

function quotaForSession(s, status) {
  const target = quotaTargetForSession(s);
  const sub = (status?.subscriptions || []).find((x) => x.id === target.id) || null;
  const windows = (sub?.windows || []).map(publicWindow);
  if (sub?.manualUsage?.percentLeft != null) {
    windows.push(publicWindow({
      name: 'credits',
      remainingPercent: sub.manualUsage.percentLeft,
      resetAt: sub.manualUsage.resetAt || null,
    }));
  }
  return {
    generatedAt: status?.generatedAt || now(),
    tool: s.tool,
    provider: target.id,
    model: target.model,
    modelLabel: target.modelLabel,
    ok: !!sub?.ok,
    label: sub?.label || target.id,
    plan: sub?.plan || null,
    account: sub?.account || null,
    windows,
    manualUsage: sub?.manualUsage || null,
    errors: (status?.errors || []).filter((e) => !target.id || e.id === target.id || e.id === 'subscription-status'),
  };
}

function weeklyUsedPercent(quota) {
  const windows = quota?.windows || [];
  const preferred =
    windows.find((w) => w.name === 'weekly') ||
    windows.find((w) => w.name === 'credits') ||
    windows.find((w) => w.name === '5h') ||
    windows[0];
  return preferred ? pct(preferred.usedPercent) : null;
}

async function sessionUsagePayload(s) {
  const status = await quotaSnapshot();
  return {
    ok: true,
    session: decorate(s),
    usage: usageForSession(s),
    quota: quotaForSession(s, status),
    limit: getSessionLimit(s.id),
  };
}

async function enforceUsageLimit(s, entry) {
  const t = now();
  if (t - (entry.lastLimitCheck || 0) < LIMIT_CHECK_MS) return;
  entry.lastLimitCheck = t;

  const limit = getSessionLimit(s.id);
  if (!limit.enabled || limit.triggered_at) return;

  const usage = usageForSession(s);
  const totals = usage?.totals || {};
  const reasons = [];
  const tokenTraffic = Number(totals.token_traffic_tokens || 0);
  const cost = Number(totals.estimated_cost_usd || 0);

  if (limit.token_limit_total && tokenTraffic >= Number(limit.token_limit_total)) {
    reasons.push(`token traffic ${tokenTraffic} >= ${limit.token_limit_total}`);
  }
  if (limit.cost_limit_usd && cost >= Number(limit.cost_limit_usd)) {
    reasons.push(`cost $${cost.toFixed(4)} >= $${Number(limit.cost_limit_usd).toFixed(4)}`);
  }
  if (limit.weekly_limit_percent) {
    const quota = quotaForSession(s, await quotaSnapshot());
    const used = weeklyUsedPercent(quota);
    if (used != null && used >= Number(limit.weekly_limit_percent)) {
      reasons.push(`${quota.provider || s.tool} quota ${used.toFixed(1)}% >= ${Number(limit.weekly_limit_percent).toFixed(1)}%`);
    }
  }
  if (!reasons.length) return;

  const reason = reasons.join('; ');
  markSessionLimitTriggered(s.id, reason);
  store.addEvent(s.id, 'usage-limit-stop', {
    reason,
    token_traffic_tokens: tokenTraffic,
    estimated_cost_usd: cost,
    limit,
  });
  await sendKey(entry.tmux, 'ctrl-c').catch(() => {});
  bus.emit('changed');
  bus.emit('event', { type: 'usage-limit-stop', session: s.id, reason });
}

// Codex's ChatGPT-account usage-limit banner. When a NATIVE-model codex session hits it, Supercalm falls back
// to running the model through the proxy fleet (a different ChatGPT account/quota) and relaunch-continues.
const CODEX_USAGE_LIMIT_RX = /you'?ve hit your usage limit|upgrade to (plus|pro) to continue using codex|usage limit[^\n]*try again/i;

async function pollOnce() {
  nativeSettings.tick();
  agentChanges.tick();
  if (retryStorageRecoveryAt && Date.now() >= retryStorageRecoveryAt) {
    retryStorageRecoveryAt = Date.now() + 15000;
    if (liveStorageStatus()?.available !== false) {
      retryStorageRecoveryAt = 0;
      discoveryDeferred = true;
    }
  }
  if (discoveryDeferred) await discover();
  // Snapshot registry ownership before awaiting the inventory; newly launched/replaced entries
  // must not be tested against an older observation. One inventory replaces N has-session forks.
  const entries = [...reg.values()];
  const inventory = await sessionLiveness.inventory();
  if (!inventory.known) {
    for (const entry of entries) confirmedMissing(entry, inventory);
    return;
  }
  // Hooks may revive the DB row after a false exit without rebuilding the monitor registry.
  // Reattach such rows (including legacy unexpected exits) as soon as a good inventory returns.
  for (const s of store.listExpectedLiveSessions()) {
    if (storageMaintenanceFor(s.id)) continue;
    if (s.status === 'starting' || pendingResumes.has(s.id) || pendingLaunches.has(s.id)) continue;
    if (inventory.names.has(s.tmux) && (!reg.has(s.id) || s.status === 'exited' || s.ended_at != null)) {
      const cmd = await paneCmd(s.tmux);
      if (cmd && !SHELLS.has(cmd)) adoptLiveSession(s);
    }
  }
  let fellBackThisTick = false; // cap auto-fallback relaunches to 1 per tick (staggers a mass quota burn)
  for (const entry of entries) {
    if (storageMaintenanceFor(entry.id)) continue;
    if (reg.get(entry.id) !== entry) continue;
    const s = store.getSession(entry.id);
    if (!s || s.status === 'exited') {
      entry.tailRetired = true;
      stopTerminalTail(entry);
      reg.delete(entry.id);
      clearClaudeLifecycle(entry.id);
      continue;
    }
    if (entry.relaunching) continue;
    // Native async questions can arrive while the CLI continues working. Observe a bounded delta
    // independently of terminal status; never make the operator inbox parse complete histories.
    void refreshCodexQuestions(s);
    const absent = !inventory.names.has(entry.tmux);
    const missing = confirmedMissing(entry, inventory);
    if (absent) {
      if (missing) markExited(entry, null);
      continue;
    }
    if (now() - (entry.lastRuntimeHeartbeat || 0) >= RUNTIME_HEARTBEAT_MS) {
      const heartbeatAt = now();
      if (store.touchSessionRuntime(s.id, BOOT_ID, heartbeatAt)) entry.lastRuntimeHeartbeat = heartbeatAt;
    }
    const cmd = await paneCmd(entry.tmux);
    if (!cmd) continue; // failed command observation is not an idle frame or an exit
    if (SHELLS.has(cmd)) {
      // Grace: a just-(re)launched pane is briefly at the shell before `. launch.sh` execs the agent.
      // Marking it exited here would freeze the session (poll loop then skips exited rows). Wait it out —
      // a shell still present after the grace is a real exit-to-prompt.
      if (now() - (entry.startedAt || 0) < LAUNCH_GRACE_MS) continue;
      markExited(entry, 0);
      continue;
    }
    await enforceUsageLimit(s, entry).catch((e) => console.error('[aios] usage limit check failed:', e.message));
    const snap = await snapshot(entry.id);
    if (s.tool === 'codex' && isNativeModel('codex', s.model || TOOLS.codex.model)) {
      const observed = settingsFrame(snap);
      if (observed.model && !['default','auto'].includes(observed.effort)) entry.nativeSettings = {model:observed.model,effort:observed.effort};
    }
    // Codex usage-limit auto-fallback: a NATIVE-model codex session that's hit the operator's personal
    // ChatGPT Codex cap is dead in the water — reroute it through the proxy fleet (different quota) and
    // relaunch-continue, ONCE (codex_via_proxy=1 then prevents re-fire; the entry guard covers the relaunch window).
    if (s.tool === 'codex' && !s.codex_via_proxy && !entry.viaProxyFallback &&
        isNativeModel('codex', s.model || TOOLS.codex.model) && CODEX_USAGE_LIMIT_RX.test(snap)) {
      entry.viaProxyFallback = true;
      store.updateSession(s.id, { codex_via_proxy: 1 });
      store.addEvent(s.id, 'codex-via-proxy-fallback', { reason: 'chatgpt-usage-limit' });
      console.log(`[aios] codex ${s.id}: ChatGPT usage limit -> falling back to the proxy fleet (codex_via_proxy)`);
      resume(s.id, { force: true }).catch((e) => console.error('[aios] codex via-proxy fallback relaunch failed:', e.message));
      continue;
    }
    // Claude quota auto-fallback (the codex analogue above): a claude session on a claude-NATIVE model —
    // i.e. running on the Anthropic account — that hit the rate/quota wall (429) is stuck. Reroute it to a
    // fleet-served model (different quota) and relaunch-continue, ONCE: switching the model makes
    // authmode.resolveClaudeEnv route to the fleet proxy, escaping the Anthropic account. The persisted
    // non-native model is the loop-breaker (the isNativeModel guard is then false). Reuses the shared,
    // self-echo-hardened classifier (a STRUCTURED error marker is required; healthy ⏺/spinner below the
    // line ⇒ not an error) + a consecutive-poll debounce, so a session merely DISPLAYING 429 text (e.g. the
    // operator's own meta-session) can never trip it. Not a fresh-relaunch reprint (launch grace).
    if (CLAUDE_QUOTA_FALLBACK && s.tool === 'claude' && !entry.quotaFallback &&
        isNativeModel('claude', s.model || TOOLS.claude.model) &&
        now() - (entry.startedAt || 0) > LAUNCH_GRACE_MS) {
      const errLine = detectSessionError(snap.slice(-4000));
      const isQuota = !!errLine && classifyErrorType(errLine) === 'rate_limit';
      entry.quotaStreak = isQuota ? (entry.quotaStreak || 0) + 1 : 0;
      if (isQuota && entry.quotaStreak >= CLAUDE_QUOTA_STREAK && !fellBackThisTick &&
          !isNativeModel('claude', CLAUDE_QUOTA_FALLBACK_MODEL)) { // misconfig guard: fallback must be a fleet model
        entry.quotaFallback = true;
        fellBackThisTick = true;
        const to = CLAUDE_QUOTA_FALLBACK_MODEL;
        store.updateSession(s.id, { model: to }); // synchronous + non-native => the real re-fire loop-breaker
        store.addEvent(s.id, 'claude-quota-fallback', { from: s.model, to, line: errLine.slice(0, 160) });
        console.log(`[aios] claude ${s.id}: Anthropic quota wall (429) -> fleet model ${to} (relaunch-continue)`);
        bus.emit('changed');
        resume(s.id, { force: true }).catch((e) => {
          // rare: model already switched (loop-broken) but the pane didn't relaunch — surface it so the
          // operator can Resume manually, rather than the session silently staying on the dead pane.
          console.error('[aios] claude quota fallback relaunch failed:', e.message);
          store.addEvent(s.id, 'claude-quota-fallback-failed', { error: String(e.message).slice(0, 160) });
          bus.emit('notify', { title: 'Session needs a manual resume', body: `${(s.title || s.id).slice(0, 80)} — auto-switched to ${to} after a quota wall but the relaunch failed. Open it and Resume.`, url: `session?id=${s.id}`, tag: `quota-fb-${s.id}` });
        });
        continue;
      }
    }
    const h = hash(stableSnap(snap));
    const wasRestoring = !!entry.restoredWaitingSince;
    const nativeAt = wasRestoring ? (await nativeWorkActivity(s).catch(() => ({ lastAt: 0 }))).lastAt : 0;
    const restoring = restoringWaiting(entry, s, nativeAt);
    const previousChange = entry.lastChange;
    let changed, claudeActivity = null;
    const claudeQuestion = s.tool === 'claude' ? terminalQuestionPrompt(snap) : null;
    let newClaudeQuestion = false;
    if (s.tool === 'claude') {
      // Keep the pane signature for delivery diagnostics, but never use its viewport hash as Claude's
      // work clock. Resize, auto-update, remote-control status, suggestions and drafts are all chrome.
      entry.lastHash = h;
      if (entry.claudeBoundPath !== s.claude_transcript) {
        entry.claudeBoundPath = s.claude_transcript;
        entry.claudeResolvedPath = null;
      }
      claudeActivity = await observeClaudeActivity(entry, entry.claudeResolvedPath || s.claude_transcript).catch(() => ({ available: false, changed: false }));
      if (!claudeActivity.available && s.claude_transcript && now() - (entry.lastClaudeLocate || 0) > 30_000) {
        entry.lastClaudeLocate = now();
        entry.claudeResolvedPath = await findClaudeLog(null, s).catch(() => null);
        if (entry.claudeResolvedPath) claudeActivity = await observeClaudeActivity(entry, entry.claudeResolvedPath).catch(() => claudeActivity);
      }
      changed = !!claudeActivity.changed;
      const lifecycle = getClaudeLifecycle(s.id);
      if ((claudeActivity.changed || claudeActivity.initial) && !claudeActivity.failure
          && claudeActivity.lastAt > lifecycle?.sent_at && (lifecycle.attention || lifecycle.failure)) {
        clearClaudeAttention(s.id);
        clearHookState(s.id);
        if (s.degraded) store.updateSession(s.id, { degraded: 0 });
      }
      const questionKey = claudeQuestion ? hash(JSON.stringify([claudeQuestion.question, claudeQuestion.options.map(option => option.label)])) : null;
      newClaudeQuestion = !!questionKey && questionKey !== entry.claudeQuestionKey
        && !(entry.claudeQuestionKey === undefined && s.status === 'waiting');
      entry.claudeQuestionKey = questionKey;
      if (newClaudeQuestion) changed = true;
      if (changed) entry.lastChange = now();
      const frame = claudeTerminalFrame(snap);
      if (claudeActivity.initial && claudeActivity.lastAt > 0 && s.status === 'waiting'
          && frame?.done && !frame.processing && claudeActivity.phase === 'waiting'
          && !claudeHasBackgroundWork(claudeBackgroundWork(getClaudeLifecycle(s.id)), frame)) {
        const realAt = claudeDurableActivityAt(s.id, claudeActivity.lastAt);
        entry.lastChange = Math.min(now(), realAt);
        if (realAt < Number(s.last_activity) - 60_000) {
          const repaired = store.updateSession(s.id, { last_activity: realAt });
          store.addEvent(s.id, 'claude-activity-clock-repaired', { previous: s.last_activity, actual: realAt, native: claudeResumeId(s.claude_transcript) });
          emitSessionStatus(repaired, { previousStatus: s.status, source: 'claude-activity-clock-repaired' });
          bus.emit('changed');
        }
      }
    } else changed = observeMonitorSnapshot(entry, h, s.status);
    if (restoring) { changed = false; entry.lastChange = previousChange; }
    else if (wasRestoring && nativeAt > Number(s.last_activity)) { changed = true; entry.lastChange = now(); }
    const idleMs = now() - entry.lastChange;

    // PARKED lifecycle (park.js, traceability A3): byte-still beyond the threshold -> flag + one
    // notification + queue demotion (UIs read s.parked); ANY movement or reply un-parks instantly.
    {
      const frame = s.tool === 'claude' ? claudeTerminalFrame(snap) : null;
      const bg = claudeBackgroundWork(s.tool === 'claude' ? getClaudeLifecycle(s.id) : null);
      const liveClaudeWork = frame?.processing || claudeHasBackgroundWork(bg, frame) || claudeActivity?.phase === 'working';
      const v = parkVerdict({ status: liveClaudeWork ? 'starting' : s.status, parked: !!s.parked, idleMs });
      if (v.park) {
        const updated = store.updateSession(s.id, { parked: 1 });
        store.addEvent(s.id, 'parked', { idleMs });
        emitSessionStatus(updated, { previousStatus: s.status, source: 'parked' });
        bus.emit('notify', { title: 'Session parked', body: `${(s.title || s.id).slice(0, 80)} — no pane movement for ${Math.round(idleMs / 3600000)}h; parked out of the queue. Reply to wake it.`, url: `session?id=${s.id}`, tag: `park-${s.id}` });
        bus.emit('changed');
      } else if (v.unpark) {
        const updated = store.updateSession(s.id, { parked: 0 });
        store.addEvent(s.id, 'unparked', {});
        emitSessionStatus(updated, { previousStatus: s.status, source: 'unparked' });
        bus.emit('changed');
      }
    }

    // DEGRADED marker (Phase 2, A8; session_errors.js — the same classifier the supervisor's episode
    // machinery uses): a RETRYABLE API wall (429/529/transient) needs TIME, not the operator — flag it
    // and the queue skips it until the screen recovers. billing/permission/auth stay visible (operator
    // territory). Scanned only when the pane changed; written only on flip. Typed provider issues
    // below own their metadata: stopped failures stay visible, explicit retries alone are degraded.
    // Do not let the legacy scanner and applyStatus alternate 1/0 on every terminal repaint.
    if (changed && !readProviderIssue(s.provider_issue) && !detectProviderIssue(snap, { tool: s.tool })) {
      const errLine = detectSessionError(snap.slice(-4000));
      const cls = errLine ? classifyErrorType(errLine) : null;
      const wantDegraded = errLine && ['rate_limit', 'overloaded', 'transient', 'generic'].includes(cls) ? 1 : 0;
      if (wantDegraded !== (s.degraded ? 1 : 0)) {
        const updated = store.updateSession(s.id, { degraded: wantDegraded });
        store.addEvent(s.id, wantDegraded ? 'degraded' : 'recovered', wantDegraded ? { cls, line: String(errLine).slice(0, 160) } : {});
        emitSessionStatus(updated, { previousStatus: s.status, source: wantDegraded ? 'degraded' : 'recovered' });
        bus.emit('changed');
      }
    }

    let status = 'working';
    let question = null;
    let providerIssue = null;
    if (classifier) {
      const r = classifier({ session: s, tool: s.tool, paneCmd: cmd, snap, idleMs, changed, claudeActivity, authGraceUntil: entry.authGraceUntil });
      if (r) {
        // a login just completed in this pane -> auto-refresh this provider's stuck sessions
        if (r.loginOk) recoverAuth(s.tool, 'login-detected');
        // session is blocked on an expired login/token -> surface it clearly + mark for recovery
        if (r.authNeeded) {
          entry.authNeeded = true;
          entry.waitStreak = 2;
          applyAuthNeeded(s);
          continue;
        }
        entry.authNeeded = false; // no auth error this poll
        status = r.status || status;
        question = r.question ?? null;
        providerIssue = r.providerIssue || null;
        // autonomous session asked us to auto-accept a one-time gate (trust / bypass warning)
        if (s.tool !== 'pi' && r.confirm && !entry.confirming && now() - (entry.lastConfirm || 0) > 6000) {
          entry.lastConfirm = now();
          store.addEvent(s.id, 'auto-confirm', { autonomy: s.autonomy });
          entry.confirming = true;
          (async () => {
            const isCurrent = () => reg.get(s.id) === entry && store.getSession(s.id)?.desired_status !== 'exited';
            if (terminalQuestionPrompt(snap)) {
              await confirmTerminalChoice({ screen: snap, keys: r.confirm, isCurrent,
                readScreen: () => snapshot(s.id), sendKey: key => sendKey(entry.tmux, key) });
            } else if (s.tool !== 'claude') {
              // Preserve legacy non-Claude gates that do not expose a choice selector.
              for (const k of r.confirm) {
                if (!isCurrent()) return;
                await sendKey(entry.tmux, k); await sleep(280);
              }
            }
          })().catch(error => console.error('[aios] native confirmation deferred', s.id, error.code || 'unavailable'))
            .finally(() => { entry.confirming = false; });
        }
      }
    }
    if (restoring && !terminalQuestionPrompt(snap) && !providerIssue) {
      status = 'waiting'; question = s.question;
    }
    if (s.status === 'waiting' && status === 'working' && !providerIssue && now() < (entry.preserveWaitingUntil || 0)) {
      status = 'waiting';
      question = s.question;
    }
    // debounce waiting to avoid flicker on animated TUIs: require 2 consecutive polls
    if (status === 'waiting') {
      entry.waitStreak = (entry.waitStreak || 0) + 1;
      if (entry.waitStreak < 2 && s.status !== 'waiting') {
        status = 'working';
        question = null;
      }
    } else {
      entry.waitStreak = 0;
    }
    // A genuine end_turn may arrive between polls without an observed working interval. Conversely,
    // repeatedly cropping the SAME report is never a new attention episode.
    if (s.tool === 'claude' && status === 'waiting' && s.status === 'waiting'
        && !changed && (!claudeQuestion || getClaudeLifecycle(s.id)?.attention)) question = s.question;
    applyStatus(s, status, question, changed, {
      providerIssue,
      forceAttention: !restoring && (!!claudeActivity?.newReport || newClaudeQuestion) && status === 'waiting',
      promptId: s.tool === 'claude' ? getClaudeLifecycle(s.id)?.attention_id || (claudeQuestion ? entry.claudeQuestionKey : '') : '',
      completion: !claudeQuestion && claudeActivity?.phase === 'waiting' && claudeActivity?.report?.ts === claudeActivity?.lastAt
        ? claudeActivity.report.text : undefined,
    });
  }
}
const _claudeAttentionSource = store.db.prepare("SELECT payload FROM events WHERE session_id=? AND type='claude-attention-source' ORDER BY id DESC LIMIT 1");
const _claudeLastInput = store.db.prepare("SELECT COALESCE(MAX(id),0) id FROM messages WHERE session_id=? AND direction='in'");
const _claudeNativeSubmit = store.db.prepare(`SELECT id FROM events WHERE session_id=? AND type='hook'
  AND json_valid(payload) AND json_extract(payload,'$.event')='UserPromptSubmit'
  AND (json_extract(payload,'$.native_session_id')=? OR COALESCE(json_extract(payload,'$.native_session_id'),'')='') ORDER BY id DESC LIMIT 1`);
function applyStatus(s, status, question, activityBump, { source = 'poll', extra = {}, forceAttention = false, completion, promptId = '', providerIssue } = {}) {
  const priorIssue = readProviderIssue(s.provider_issue);
  const issue = providerIssue === undefined ? (status === 'waiting' ? priorIssue : null) : readProviderIssue(providerIssue);
  const encodedIssue = issue ? JSON.stringify(issue) : null;
  const issueChanged = encodedIssue !== (s.provider_issue || null);
  const blocked = issue?.phase === 'blocked';
  if (blocked) question = providerIssueMessage(issue);
  // A capacity failure can replace an existing idle prompt without a Working transition. Surface
  // that new blocker once; heartbeat/repaint/summary passes must not reopen a dismissed episode.
  forceAttention ||= blocked && issueChanged;
  let claudeKey = null, duplicateSource = false;
  if (s.tool === 'claude' && status === 'waiting') {
    const turnKey = _claudeNativeSubmit.get(s.id, claudeResumeId(s.claude_transcript) || '')?.id
      || reg.get(s.id)?.claudeActivity?.turnKey || '';
    claudeKey = claudeAttentionKey(s, completion || question || s.summary || '', _claudeLastInput.get(s.id).id, promptId, turnKey);
    try { duplicateSource = JSON.parse(_claudeAttentionSource.get(s.id)?.payload || '{}').key === claudeKey; } catch {}
    if (duplicateSource && s.status === 'waiting') {
      question = s.question; // keep the curated wording, not another raw-screen/summary round trip
      if (source === 'hook') activityBump = false;
    }
  }
  const patch = {};
  if (issueChanged) patch.provider_issue = encodedIssue;
  if (status && status !== s.status) {
    patch.status = status;
    patch.status_reason = source;
  }
  const questionChanged = (question ?? null) !== (s.question ?? null);
  if (questionChanged) patch.question = question ?? null;
  if (activityBump) patch.last_activity = now();
  const wasWaiting = s.status === 'waiting';
  const nowWaiting = status === 'waiting';
  const freshAttention = nowWaiting && (!wasWaiting || forceAttention);
  // The title is useful for a brand-new session's first completion, but on later attention episodes it
  // describes how the thread began—not what just finished. Never reopen a reused session with that old
  // title (which Voice would then narrate as today's update) when runSummary captured no reliable facts.
  const firstAttentionFallback = freshAttention && !getLatestAttentionReport(s.id) ? s.title : '';
  const finalText = freshAttention && completion && !blocked && !promptId ? completionText(completion) : '';
  const attentionSeed = String(finalText || question || s.summary || firstAttentionFallback || 'The session is waiting, but no reliable new report was captured. Open Story or Terminal to review it.')
    .replace(/\s+/g, ' ').trim().slice(0, 220);
  // The lifecycle hook is authoritative and immediate; the model-curated summary is asynchronous.
  // Give a fresh waiting episode a safe visible projection now so a slow/failed summary can never make
  // the completed report disappear from Needs You.
  if (freshAttention) {
    const replace = !wasWaiting || (finalText && !duplicateSource);
    if (replace) patch.stage = null;
    if (replace || !s.category) patch.category = 'review';
    if (replace || !s.summary) patch.summary = attentionSeed;
  }
  if (wasWaiting && !nowWaiting) {
    patch.summary = null; // leaving waiting -> drop the stale summary/category
    patch.category = null;
  }
  if (issue) {
    const metadata = blocked
      ? { summary: providerIssueMessage(issue), category: 'action', stage: 'blocked', degraded: 0 }
      : { summary: null, category: null, stage: 'executing', degraded: 1 };
    for (const [key, value] of Object.entries(metadata)) if (s[key] !== value || Object.hasOwn(patch, key)) patch[key] = value;
  } else if (priorIssue) {
    patch.degraded = 0;
    patch.stage = null;
    if (nowWaiting) { patch.summary = attentionSeed; patch.category = 'review'; }
  }
  if (!Object.keys(patch).length && !forceAttention) return null;
  const updated = Object.keys(patch).length ? store.updateSession(s.id, patch) : s;
  if (patch.status) {
    store.addEvent(s.id, 'status', { from: s.status, to: patch.status });
  }
  let report = null;
  if (freshAttention && !duplicateSource) {
    report = createAttentionReport(s.id, attentionSeed);
    if (report.created) clearAttentionDismissal(s.id);
  } else if (nowWaiting && wasWaiting && questionChanged && question && getAttentionDismissal(s.id) && !duplicateSource) {
    // Some TUIs replace one prompt with another without an observable Working interval. A changed,
    // persisted ask is still a new attention episode; an exact detector/summary wording round-trip is
    // rejected by createAttentionReport and leaves the dismissal intact.
    report = createAttentionReport(s.id, question);
    if (report.created) clearAttentionDismissal(s.id);
  }
  if (claudeKey && report?.message && !duplicateSource) store.addEvent(s.id, 'claude-attention-source', {
    key: claudeKey, report_id: report.message.id,
  });
  const dismissal = getAttentionDismissal(s.id);
  // Every persisted summary-field change is a compact row patch. Include the attention boundary in the
  // SAME event as the waiting transition; clients no longer need a broad refresh or a successful LLM
  // call before the card becomes visible.
  emitSessionStatus(updated, {
    previousStatus: s.status,
    source,
    extra: {
      ...extra,
      ...(nowWaiting ? {
        unread: attentionUnreadCount(s.id),
        dismissed: !!dismissal,
        dismissed_at: dismissal?.dismissed_at || null,
        dismissed_report_id: dismissal?.report_id || null,
        dismissed_report_text: dismissal?.report_text || null,
        ...(report?.message ? { last_key: { id: report.message.id, text: report.message.text, ts: report.message.ts } } : {}),
      } : {}),
    },
  });
  if (report?.created) {
    if (blocked) bus.emit('waiting', { session: s.id, summary: providerIssueMessage(issue), category: 'action' });
    else runSummary(s.id, { ...report, finalText, sourceText: s.tool === 'claude' ? question : null });
  }
  bus.emit('changed');
  return { updated, report };
}

// Lifecycle hooks and terminal polling must enter the exact same attention transition. The old hook
// path wrote status='waiting' directly, so polling saw no transition and never created the unread
// report that powers Needs You.
export function noteAgentStatus(sid, status, question = null, { source = 'hook', extra = {}, activityBump = true, forceAttention = false, completion, promptId = '', providerIssue = null } = {}) {
  const session = store.getSession(sid);
  if (storageMaintenanceFor(sid)) return session;
  if (!session || session.status === 'exited') return session;
  if (activityBump) { const entry = reg.get(sid); if (entry) delete entry.restoredWaitingSince; }
  const nextQuestion = status === 'waiting' && question == null ? session.question : question;
  const result = applyStatus(session, status, nextQuestion, activityBump, { source, extra, forceAttention, completion, promptId, providerIssue });
  if (session.tool === 'claude' && result?.updated?.last_activity > session.last_activity) {
    const entry = reg.get(sid);
    if (entry) entry.lastChange = now();
  }
  return store.getSession(sid);
}

// Recover a waiting episode persisted by the pre-unified hook path. The caller proves that the latest
// lifecycle hook is a waiting event and that no report exists after the latest operator input; forcing
// the attention boundary here is therefore a one-time repair, not a broad reopening of waiting rows.
export function repairMissingAttentionReport(sid, { source = 'hook-repair', extra = {} } = {}) {
  const session = store.getSession(sid);
  if (storageMaintenanceFor(sid)) return { repaired: false, report: null };
  if (!session || session.status !== 'waiting') return { repaired: false, report: null };
  const result = applyStatus(session, 'waiting', session.question, false, { source, extra, forceAttention: true });
  return { repaired: !!result?.report?.created, report: result?.report || null };
}

// Stabilized-snapshot signature of the session's pane, as maintained by the poll loop (lastHash of
// stableSnap). The send kernel keys its dedupe + no-effect circuit breaker on this: a send "worked"
// only if this signature moves afterwards. Empty string when the session isn't in the live registry
// (kernel guards degrade gracefully: pane-keyed checks skip, window/rate checks still apply).
export function paneSig(sid) {
  return String(reg.get(sid)?.lastHash || '');
}

// A reply was just sent to this session (text OR voice): move it OUT of the needs-you
// queue immediately rather than waiting for the poll loop to notice the screen change.
// Sets working, clears the stale question/summary, and resets the idle timer + wait
// streak so the poll loop doesn't instantly re-flag it as waiting. Shared by the
// /input route and the voice concierge so both paths behave identically.
export function noteReply(sid) {
  if (remoteSession(store.getSession(sid))) return;
  if (store.getSession(sid)?.tool === 'claude') { clearHookState(sid); clearClaudeAttention(sid); }
  resolveCodexQuestion(sid);
  const before = store.getSession(sid);
  const updated = store.updateSession(sid, { status: 'working', status_reason: 'reply', question: null, summary: null, category: null, stage: null, parked: 0, degraded: 0, last_activity: now() });
  const entry = reg.get(sid);
  if (entry) {
    entry.lastChange = now();
    entry.waitStreak = 0;
  }
  if (before) emitSessionStatus(updated, { previousStatus: before.status, source: 'reply', extra: { unread: 0 } });
  bus.emit('changed');
}

// Summarize a freshly-waiting session via the proxy LLM, then notify (once per episode).
async function runSummary(sid, report = null) {
  let snap = '';
  try {
    snap = report?.finalText || report?.sourceText || await snapshot(sid);
  } catch {}
  let result = null;
  try {
    result = await summarize(snap, { completion: !!report?.finalText });
  } catch (e) {
    console.error('[aios] summarize failed:', e.message);
  }
  const cur = store.getSession(sid);
  if (!cur || cur.status !== 'waiting') return; // moved on while summarizing
  if (readProviderIssue(cur.provider_issue)) return; // a late summary cannot replace a concrete provider blocker
  if (report?.message?.id && getLatestAttentionReport(sid)?.id !== report.message.id) return;
  const structured = storedQuestion(cur);
  if (structured?.mode === 'async' && !structured.answered) return; // authoritative question beats screen summaries
  if (report?.finalText) result = completionAttention(report.finalText, result);
  const summary = (result?.summary || cur.question || cur.title || 'Waiting for your input').replace(/\s+/g, ' ').slice(0, 220);
  const claudeState = cur.tool === 'claude' ? getClaudeLifecycle(sid) : null;
  const category = claudeState?.failure ? 'action' : claudeState?.attention ? 'decision' : result?.category || 'review';
  const stage = result?.stage || null; // semantic lifecycle stage for the Supervisor's stand-down gate
  // Persist the curated ask at the transition. List endpoints can now remain DB-only instead of
  // reparsing a growing transcript every time a browser wants a status row.
  const curatedQuestion = String(result?.ask || report?.finalText || cur.question || summary).replace(/\s+/g, ' ').trim().slice(0, 2000);
  const updated = store.updateSession(sid, { summary, category, stage, question: curatedQuestion || null });
  // A user can dismiss while the LLM is still formatting the report. Refinement must not undo that
  // durable choice or notify again; only a new source episode is allowed to clear it synchronously.
  const isNewAttention = category !== 'working' && !!report?.created && !getAttentionDismissal(sid);
  if (category === 'working' && report?.created && report?.message?.id) {
    markAttentionReportRead(report.message.id);
  }
  // Record the decision event: the model-distilled CORE ask (the agent's reasoning + background +
  // the actual question — NO terminal trash) plus the summary/category. Your reply is linked later
  // (answerPendingDecision). For quick history + future decision-model training.
  try {
    if (isNewAttention) { // a real new ask, not a working false-positive or duplicate report
      const ask = String(curatedQuestion || summary || '').trim().slice(0, 2000);
      const project = cur.project_id ? store.getProject(cur.project_id) : null;
      store.createDecision({ session_id: sid, project_id: cur.project_id, project: project?.name || null, tool: cur.tool, model: cur.model, asked_at: now(), category, summary, question: curatedQuestion || null, ask });
    }
  } catch (e) {
    console.error('[aios] record decision failed:', e.message);
  }
  if (isNewAttention) bus.emit('waiting', { session: sid, summary, category });
  const dismissal = getAttentionDismissal(sid);
  emitSessionStatus(updated, {
    previousStatus: 'waiting',
    source: 'summary',
    extra: {
      unread: attentionUnreadCount(sid),
      dismissed: !!dismissal,
      dismissed_at: dismissal?.dismissed_at || null,
      dismissed_report_id: dismissal?.report_id || null,
      dismissed_report_text: dismissal?.report_text || null,
      ...(report?.message ? { last_key: { id: report.message.id, text: curatedQuestion || summary, ts: report.message.ts } } : {}),
    },
  });
  bus.emit('changed');
}

// ---------------------------------------------------------------------------
// auth recovery: when a session's login/token expires it 401s ("Please run /login").
// A relaunch (--continue) reloads the refreshed credentials. When a login is detected
// (in any session of the same tool) OR the user hits Re-auth, relaunch every stuck
// session of that tool so the whole provider recovers in one go.
// ---------------------------------------------------------------------------
const DEFAULT_REAUTH_SUMMARY =
  "🔑 Re-login required — the agent's auth/token expired. Log in once (this or any session, or a terminal) and Supercalm auto-recovers it; or tap Re-auth.";
const TOOL_REAUTH_SUMMARY = {
  agy:
    'Antigravity CLI login required. Run `agy` in a terminal, choose Google OAuth, finish the browser/code flow, then tap Re-auth or start a new session.',
};
function reauthSummary(s) {
  return TOOL_REAUTH_SUMMARY[s.tool] || DEFAULT_REAUTH_SUMMARY;
}
function reauthQuestion(s) {
  return s.tool === 'agy' ? 'Antigravity CLI login required' : 'Re-login required (auth/token expired)';
}
function applyAuthNeeded(s) {
  const summary = reauthSummary(s);
  const question = reauthQuestion(s);
  const patch = {};
  const issue = JSON.stringify({ code: 'authentication', phase: 'blocked' });
  if (s.provider_issue !== issue) patch.provider_issue = issue;
  if (s.status !== 'waiting') patch.status = 'waiting';
  if (s.status !== 'waiting') patch.status_reason = 'auth-needed';
  if (s.summary !== summary) patch.summary = summary;
  if (s.category !== 'action') patch.category = 'action';
  if ((s.question ?? null) !== question) patch.question = question;
  if (!Object.keys(patch).length) return;
  const firstWait = patch.status === 'waiting';
  const updated = store.updateSession(s.id, patch);
  emitSessionStatus(updated, { previousStatus: s.status, source: 'auth-needed', extra: { unread: firstWait ? 1 : undefined } });
  if (firstWait) {
    store.addEvent(s.id, 'auth-needed', {});
    bus.emit('waiting', { session: s.id, summary, category: 'action' });
  }
  bus.emit('changed');
}

const _lastRecover = new Map(); // tool -> ts (debounce the trigger)
function recoverAuth(tool, reason = 'manual', { force = false } = {}) {
  const t = now();
  if (!force && t - (_lastRecover.get(tool) || 0) < 8000) return 0; // debounce auto-triggers
  _lastRecover.set(tool, t);
  const targets = [...reg.values()].filter((e) => {
    const s = store.getSession(e.id);
    return s && s.tool === tool && s.status !== 'exited' && e.authNeeded && t - (e.lastReauth || 0) > 30000;
  });
  for (const e of targets) {
    e.lastReauth = t;
    e.authNeeded = false;
    store.addEvent(e.id, 'reauth', { reason });
    resume(e.id, { force: true }).catch((err) => console.error('[aios] reauth relaunch failed', e.id, err.message));
  }
  if (targets.length) {
    console.log(`[aios] re-auth(${tool}, ${reason}): relaunched ${targets.length} stuck session(s)`);
    bus.emit('changed');
  }
  return targets.length;
}

// ---------------------------------------------------------------------------
// live-terminal tailer
// ---------------------------------------------------------------------------
async function readRange(path, start, end) {
  const fh = await open(path, 'r');
  try {
    const len = end - start;
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, start);
    return buf;
  } finally {
    await fh.close();
  }
}

function applyBackspaces(s) {
  const out = [];
  for (const ch of String(s || '')) {
    if (ch === '\b') out.pop();
    else out.push(ch);
  }
  return out.join('');
}

function cleanTerminalLog(s) {
  return applyBackspaces(stripAnsi(s))
    .replace(/\r/g, '\n')
    // Keep tabs/newlines, remove the remaining terminal controls that make a transcript unreadable.
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{6,}/g, '\n\n\n\n\n');
}

async function terminalLogTail(sid, maxBytes = TERMINAL_LOG_MAX_BYTES, original=false) {
  const s = store.getSession(sid);
  if (!s) return null;
  const logFile = original ? originalSessionLog(sid) : sessionLogFile(sid);
  const limit = Math.max(4096, Math.min(4 * 1024 * 1024, Number(maxBytes) || TERMINAL_LOG_MAX_BYTES));
  const st = await stat(logFile);
  const start = Math.max(0, st.size - limit);
  const buf = await readRange(logFile, start, st.size);
  return { text: cleanTerminalLog(buf.toString('utf8')), bytes: st.size - start, totalBytes: st.size, truncated: start > 0,
    ...(logFile!==originalSessionLog(sid) ? {segment:'device', previousSegment:'original'} : {}) };
}
async function tailOnce() {
  // Only viewed panes need filesystem work. Each pane owns one reader, so overlapping polling/watch
  // notifications never duplicate bytes; different panes progress independently.
  await Promise.all([...reg.values()].filter(entry => entry.subscribers.size)
    .map(entry => flushTerminalTail(entry).catch(() => {})));
}

// ---------------------------------------------------------------------------
// routes
// ---------------------------------------------------------------------------
function decorate(s) {
  const project = s.project_id ? store.getProject(s.project_id) : null;
  const result = projectSession(s, { project });
  if (legacyContinuation(s.id) && s.parent_session_id) result.storage_recovery = { original_id: s.parent_session_id, notes: join(sessionArtifactRoot(s.id), 'RECOVERY.md') };
  return result;
}

function emitSessionStatus(s, { previousStatus = null, source = 'status', extra = {} } = {}) {
  if (!s?.id) return;
  const d = decorate(s);
  bus.emit('session-status', sessionStatusPayload(d, { previousStatus, source, extra, ts: now() }));
}

async function suggestSessionTitle(s) {
  const project = s.project_id ? store.getProject(s.project_id) : null;
  const messages = store.recentMessagesFor(s.id, 40);
  const events = store.eventsFor(s.id, 20);
  const fallback = fallbackSessionTitle({ session: s, messages, events });
  const ctx = titleContext({ session: s, project, messages, events });
  try {
    const { obj, model } = await chatJson([
      { role: 'system', content: 'You write compact dashboard titles for coding-agent sessions. Return strict JSON only: {"title":"..."}. The title must be 3-8 words, under 60 characters, specific, and not include project/tool names unless essential.' },
      { role: 'user', content: ctx },
    ], { temperature: 0.1, max_tokens: 80 });
    const title = cleanSessionTitle(obj?.title || fallback);
    return { title: title || fallback, model, generated: !!obj?.title, fallback: false };
  } catch (e) {
    return { title: fallback, model: null, generated: false, fallback: true, error: String(e?.message || e).slice(0, 300) };
  }
}

function attachmentFormat(name, type = '') {
  const ext = extname(name || '').replace('.', '').toUpperCase();
  if (ext) return ext.slice(0, 12);
  const mime = String(type || '').split(';')[0].trim().toLowerCase();
  if (FORMAT_BY_MIME[mime]) return FORMAT_BY_MIME[mime];
  const subtype = mime.split('/')[1];
  return subtype ? subtype.toUpperCase().slice(0, 12) : 'FILE';
}

function attachmentDirsForSession(s) {
  const project = s.project_id ? store.getProject(s.project_id) : null;
  const base = project?.path || DATA_DIR;
  return [...new Set([deviceAttachmentDir(s.id), join(base, '.aios', 'attachments', s.id),
    ...(s.execution_checkout && s.worktree_path ? [join(s.worktree_path,'.aios','attachments',s.id)] : [])])];
}

function normalizeAttachmentMeta(items = []) {
  return (Array.isArray(items) ? items : [])
    .map((a) => {
      const name = attachmentName(a?.name);
      const type = String(a?.type || '').slice(0, 120);
      const path = String(a?.path || '').trim();
      if (!path) return null;
      const size = Math.max(0, Number(a?.size || 0));
      return {
        name,
        type,
        size,
        path,
        format: String(a?.format || attachmentFormat(name, type)).slice(0, 16),
        isImage: Boolean(a?.isImage || type.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(name)),
      };
    })
    .filter(Boolean)
    .slice(0, 20);
}

function parsePayload(row) {
  try {
    return row?.payload ? JSON.parse(row.payload) : {};
  } catch {
    return {};
  }
}

function truncateText(text, limit = TIMELINE_TEXT_LIMIT) {
  const s = String(text || '');
  if (s.length <= limit) return { text: s, truncated: false };
  return { text: s.slice(0, limit) + `\n\n[truncated ${s.length - limit} chars]`, truncated: true };
}

function attachmentUrl(sid, filePath) {
  const file = basename(String(filePath || ''));
  return file ? `api/session/${encodeURIComponent(sid)}/attachment/${encodeURIComponent(file)}` : null;
}

function attachmentDownloadUrl(sid, filePath) {
  const url = attachmentUrl(sid, filePath);
  return url ? `${url}?download=1` : null;
}

function attachmentFromPath(sid, { name, type, size, path, format, isImage } = {}) {
  const displayName = attachmentName(name || basename(String(path || '')));
  const mime = String(type || '').slice(0, 120);
  const fmt = String(format || attachmentFormat(displayName, mime)).slice(0, 16);
  const image = Boolean(isImage || mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(displayName));
  return {
    name: displayName,
    type: mime,
    size: Math.max(0, Number(size || 0)),
    path: String(path || ''),
    file: basename(String(path || '')),
    format: fmt,
    isImage: image,
    url: attachmentUrl(sid, path),
    downloadUrl: attachmentDownloadUrl(sid, path),
  };
}

function attachmentRefText(a, s) {
  const id = `attachment:${s.id}:${basename(String(a.path || ''))}`;
  return `[${id}] ${a.name || basename(String(a.path || 'attachment'))}: ${a.path}`;
}

function assetContentKind(type = '', name = '') {
  const mime = String(type || '').split(';')[0].toLowerCase();
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(name)) return 'image';
  if (mime.startsWith('audio/') || Object.hasOwn(audioContentTypes, extname(name).toLowerCase())) return 'audio';
  if (mime.startsWith('video/') || FILE_VIDEO_RX.test(extname(name).toLowerCase())) return 'video';
  if (mime.startsWith('text/') || /(\.txt|\.md|\.markdown|\.json|\.csv|\.log|\.yaml|\.yml)$/i.test(name)) return 'text';
  if (mime === 'application/json') return 'text';
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  return 'file';
}

function previewSnippet(text, max = ASSET_PREVIEW_CHARS) {
  return String(text || '')
    .replace(/\r/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, Math.max(0, max));
}

async function filePreviewSnippet(filePath, max = ASSET_PREVIEW_CHARS) {
  if (!filePath) return '';
  let fh = null;
  try {
    fh = await open(filePath, 'r');
    const buf = Buffer.alloc(Math.max(256, Math.min(64 * 1024, ASSET_PREVIEW_READ_BYTES)));
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return previewSnippet(buf.subarray(0, bytesRead).toString('utf8'), max);
  } catch {
    return '';
  } finally {
    try { await fh?.close(); } catch {}
  }
}

function attachmentAsset(s, p, ts = 0) {
  const a = attachmentFromPath(s.id, p);
  const file = basename(String(a.path || ''));
  const idv = `attachment:${s.id}:${file}`;
  const refText = attachmentRefText(a, s);
  return {
    id: idv,
    kind: 'upload',
    contentKind: assetContentKind(a.type, a.name),
    session_id: s.id,
    session_title: s.title || '',
    ts,
    name: a.name,
    file,
    type: a.type,
    format: a.format,
    size: a.size,
    isImage: a.isImage,
    path: a.path,
    url: a.url,
    viewUrl: a.url,
    downloadUrl: a.downloadUrl,
    refText,
    composerText: refText,
  };
}

function wikiDownloadName(path) {
  const file = basename(String(path || 'wiki.md')).replace(/"/g, '') || 'wiki.md';
  return /\.md$/i.test(file) ? file : `${file}.md`;
}

function wikiRawUrl(pid, path, download = false) {
  return `api/project/${encodeURIComponent(pid)}/wiki/raw?path=${encodeURIComponent(path)}${download ? '&download=1' : ''}`;
}

async function projectAssets(pid, { currentSessionId = '' } = {}) {
  const p = store.getProject(pid);
  if (!p) return null;
  const sessions = store.listSessions().filter((s) => s.project_id === pid);
  const uploadsByPath = new Map();
  for (const s of sessions) {
    for (const e of store.eventsFor(s.id, 1000)) {
      if (e.type !== 'attachment-upload') continue;
      const payload = parsePayload(e);
      if (!payload?.path) continue;
      uploadsByPath.set(String(payload.path), attachmentAsset(s, payload, e.ts));
    }
    for (const m of store.messagesFor(s.id, 500)) {
      const parsed = splitMessageAttachments(s.id, m.text || '');
      for (const a of parsed.attachments || []) {
        if (!a.path || uploadsByPath.has(a.path)) continue;
        uploadsByPath.set(a.path, attachmentAsset(s, a, m.ts));
      }
    }
  }
  const uploads = (await Promise.all([...uploadsByPath.values()]
    .map(async (a) => ({
      ...a,
      current_session: a.session_id === currentSessionId,
      preview: a.contentKind === 'text' ? await filePreviewSnippet(a.path) : '',
    }))))
    .sort((a, b) => Number(b.current_session) - Number(a.current_session) || Number(b.ts || 0) - Number(a.ts || 0));
  const wiki = listWiki(pid).map((w) => {
    const idv = `wiki:${w.path}`;
    const localPath = w.path.startsWith('docs/wiki/') && p.path ? join(p.path, w.path) : '';
    const page = readWiki(pid, w.path);
    const refText = `[${idv}] ${w.title || w.path}${localPath ? `: ${localPath}` : `: ${wikiRawUrl(pid, w.path)}`}`;
    return {
      id: idv,
      kind: 'wiki',
      contentKind: 'text',
      path: w.path,
      title: w.title || w.path,
      name: w.path,
      source: w.source || '',
      size: Number(w.bytes || 0),
      updated_at: w.updated_at || '',
      localPath,
      url: wikiRawUrl(pid, w.path),
      viewUrl: wikiRawUrl(pid, w.path),
      downloadUrl: wikiRawUrl(pid, w.path, true),
      downloadName: wikiDownloadName(w.path),
      preview: previewSnippet(page?.content || ''),
      refText,
      composerText: refText,
    };
  });
  return { ok: true, project: { id: p.id, name: p.name, path: p.path }, currentSessionId, uploads, wiki };
}

function splitMessageAttachments(sid, text) {
  const raw = String(text || '');
  const marker = '\n\nAttached files available locally to this coding CLI:\n';
  const idx = raw.indexOf(marker);
  if (idx < 0) return { text: raw, attachments: [] };
  const before = raw.slice(0, idx).trim();
  const rest = raw.slice(idx + marker.length);
  const attachments = [];
  for (const line of rest.split('\n')) {
    if (/^Open these paths directly/i.test(line)) break;
    const m = line.match(/^\s*\d+\.\s+(.+?)(?:\s+\(([^)]*)\))?:\s+(.+?)\s*$/);
    if (!m) continue;
    const meta = String(m[2] || '');
    const bits = meta.split(',').map((x) => x.trim()).filter(Boolean);
    const filePath = m[3].trim();
    attachments.push(attachmentFromPath(sid, {
      name: m[1].trim(),
      format: bits[0] || '',
      type: bits[1] || '',
      path: filePath,
    }));
  }
  return { text: before || raw, attachments };
}

function messageBlock(sid, m, decisionTimes) {
  if (m.direction === 'out' && m.source === 'detect' && decisionTimes.some((t) => Math.abs(Number(t) - Number(m.ts)) < 15000)) {
    return null;
  }
  const parsed = splitMessageAttachments(sid, m.text);
  const body = truncateText(parsed.text || m.text);
  const incoming = m.direction === 'in';
  return {
    id: `message-${m.id}`,
    type: 'message',
    role: incoming ? 'user' : 'agent',
    ts: m.ts,
    title: incoming ? `You${m.source ? ` · ${m.source}` : ''}` : 'Agent question',
    summary: (parsed.text || m.text || '').replace(/\s+/g, ' ').trim().slice(0, 180),
    text: body.text,
    truncated: body.truncated,
    source: m.source || null,
    direction: m.direction,
    attachments: parsed.attachments,
  };
}

function decisionBlock(d) {
  const ask = truncateText(d.ask || d.question || '', 20000);
  const response = truncateText(d.response || '', 12000);
  return {
    id: `decision-${d.id}`,
    type: 'decision',
    ts: d.asked_at,
    category: d.category || 'review',
    status: d.status || 'pending',
    title: d.category === 'decision' ? 'Decision needed' : d.category === 'action' ? 'Action needed' : 'Review needed',
    summary: d.summary || d.question || 'Agent needs input',
    question: d.question || '',
    ask: ask.text,
    askTruncated: ask.truncated,
    response: response.text,
    responseTruncated: response.truncated,
    respondedAt: d.responded_at || null,
    responseSource: d.response_source || null,
  };
}

function eventBlock(sid, e) {
  const p = parsePayload(e);
  if (e.type === 'input') return null;
  if (e.type === 'hook') return null;
  if (e.type === 'status') return null;
  if (e.type === 'request-checkpoint') return null;
  if (e.type === 'attachment-upload') {
    const attachment = attachmentFromPath(sid, p);
    return {
      id: `event-${e.id}`,
      type: 'attachment',
      ts: e.ts,
      title: attachment.isImage ? 'Image attached' : 'File attached',
      summary: `${attachment.name} · ${attachment.format}${attachment.size ? ` · ${Math.round(attachment.size / 1024)} KB` : ''}`,
      attachment,
    };
  }
  const titles = {
    launch: 'Session launched',
    resume: 'Session resumed',
    exit: 'Session exited',
    settings: 'Settings changed',
    'auto-confirm': 'Auto-confirmed prompt',
    'usage-limit-stop': 'Usage limit stop',
  };
  if (!titles[e.type]) return null;
  const summary =
    e.type === 'status'
      ? `${p.from || 'unknown'} -> ${p.to || 'unknown'}`
      : e.type === 'settings'
        ? Object.keys(p).join(', ')
        : e.type === 'launch'
          ? [p.tool, p.dir].filter(Boolean).join(' · ')
          : e.type === 'usage-limit-stop'
            ? p.reason || titles[e.type]
            : titles[e.type];
  return {
    id: `event-${e.id}`,
    type: 'event',
    subtype: e.type,
    ts: e.ts,
    title: titles[e.type],
    summary,
    payload: p,
  };
}

function groupAttachmentBlocks(blocks) {
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b?.type !== 'attachment') {
      out.push(b);
      continue;
    }
    const group = [b];
    while (i + 1 < blocks.length && blocks[i + 1]?.type === 'attachment' && Number(blocks[i + 1].ts || 0) - Number(group[group.length - 1].ts || 0) < 120000) {
      group.push(blocks[++i]);
    }
    if (group.length === 1) {
      out.push(b);
      continue;
    }
    const attachments = group.map((x) => x.attachment).filter(Boolean);
    out.push({
      id: `attachment-group-${group[0].id}`,
      type: 'attachment',
      ts: group[0].ts,
      title: `${attachments.length} files attached`,
      summary: attachments.slice(0, 3).map((a) => a.name).join(', ') + (attachments.length > 3 ? `, +${attachments.length - 3} more` : ''),
      attachments,
    });
  }
  return out;
}

function parseNumstat(text) {
  const out = new Map();
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const add = parts[0] === '-' ? null : Number(parts[0]);
    const del = parts[1] === '-' ? null : Number(parts[1]);
    const path = parts.slice(2).join('\t').trim();
    if (!path) continue;
    out.set(path, {
      path,
      add: Number.isFinite(add) ? add : null,
      del: Number.isFinite(del) ? del : null,
      binary: add == null || del == null,
    });
  }
  return out;
}

function numstatDeltas(beforeText, afterText) {
  const before = parseNumstat(beforeText);
  const after = parseNumstat(afterText);
  const paths = new Set([...before.keys(), ...after.keys()]);
  const rows = [];
  for (const path of [...paths].sort()) {
    const b = before.get(path) || { add: 0, del: 0, binary: false };
    const a = after.get(path) || { add: 0, del: 0, binary: false };
    if (a.binary || b.binary) {
      if (a.binary !== b.binary || Boolean(after.get(path)) !== Boolean(before.get(path))) rows.push({ path, binary: true, add: null, del: null });
      continue;
    }
    const add = Number(a.add || 0) - Number(b.add || 0);
    const del = Number(a.del || 0) - Number(b.del || 0);
    if (add || del || Boolean(after.get(path)) !== Boolean(before.get(path))) rows.push({ path, add, del, binary: false });
  }
  return rows;
}

function formatNumstatDeltas(rows) {
  return rows.map((r) => {
    if (r.binary) return `${r.path}\tbinary changed`;
    const add = r.add > 0 ? `+${r.add}` : String(r.add || 0);
    const del = r.del > 0 ? `-${r.del}` : String(r.del || 0);
    return `${r.path}\t${add} ${del}`;
  }).join('\n');
}

export async function projectCheckpoint(s, { runGit = gitOut, budgetMs = 1000, clock = now } = {}) {
  const project = s.project_id ? store.getProject(s.project_id) : null;
  if (!project?.path) return null;
  const wtRoot = s.worktree_path || project.path; // isolated session → its worktree, not the shared tree
  // Request diff bookkeeping is optional, not a reason to hold a prompt behind slow disk/git work.
  // Share ONE budget across all commands; previously sequential defaults could add seven seconds.
  const deadline = clock() + budgetMs;
  const remaining = () => Math.max(1, deadline - clock());
  const inside = await runGit(wtRoot, ['rev-parse', '--is-inside-work-tree'], { maxBuffer: 4096, timeout: remaining() });
  if (inside.error || inside.text.trim() !== 'true' || clock() >= deadline) return null;
  const [root, status, numstat] = await Promise.all([
    runGit(wtRoot, ['rev-parse', '--show-toplevel'], { maxBuffer: 8192, timeout: remaining() }),
    runGit(wtRoot, ['status', '--short'], { maxBuffer: 256 * 1024, timeout: remaining() }),
    runGit(wtRoot, ['diff', '--no-ext-diff', '--numstat'], { maxBuffer: 512 * 1024, timeout: remaining() }),
  ]);
  if ([root, status, numstat].some(result => result.error)) return null;
  return {
    root: root.text || wtRoot,
    status: truncateText(status.text || '', 120000).text,
    numstat: truncateText(numstat.text || '', 120000).text,
  };
}

async function projectDiffBlock(s, checkpoint = null) {
  const project = s.project_id ? store.getProject(s.project_id) : null;
  if (!project?.path) return null;
  const wtRoot = s.worktree_path || project.path; // isolated session → its worktree, not the shared tree
  const inside = await gitOut(wtRoot, ['rev-parse', '--is-inside-work-tree'], { maxBuffer: 4096, timeout: 2500 });
  if (inside.text.trim() !== 'true') return null;
  const [root, status, statOut, diffOut] = await Promise.all([
    gitOut(wtRoot, ['rev-parse', '--show-toplevel'], { maxBuffer: 8192 }),
    gitOut(wtRoot, ['status', '--short'], { maxBuffer: 256 * 1024 }),
    gitOut(wtRoot, ['diff', '--no-ext-diff', '--stat'], { maxBuffer: 512 * 1024 }),
    gitOut(wtRoot, ['diff', '--no-ext-diff', '--find-renames', '--unified=60'], { maxBuffer: 2 * 1024 * 1024, timeout: 6500 }),
  ]);
  const changed = status.text.split('\n').filter((l) => l.trim());
  if (!changed.length && !statOut.text && !diffOut.text) return null;
  if (checkpoint?.numstat) {
    const currentNumstat = await gitOut(wtRoot, ['diff', '--no-ext-diff', '--numstat'], { maxBuffer: 512 * 1024 });
    const deltas = numstatDeltas(checkpoint.numstat, currentNumstat.text || '');
    if (deltas.length) {
      return {
        id: 'diff-current-request',
        type: 'diff',
        scope: 'request',
        ts: now(),
        title: 'Request changes',
        summary: `${deltas.length} changed path${deltas.length === 1 ? '' : 's'} since this request started`,
        project: project.name || '',
        root: root.text || wtRoot,
        status: deltas.map((r) => r.path).join('\n'),
        stat: formatNumstatDeltas(deltas),
        diff: '',
        truncated: false,
        error: '',
      };
    }
  }
  const diff = truncateText(diffOut.text || '', TIMELINE_DIFF_LIMIT);
  return {
    id: 'diff-current-worktree',
    type: 'diff',
    scope: 'workspace',
    ts: now(),
    title: 'Current project changes',
    summary: `${changed.length || 'No'} changed path${changed.length === 1 ? '' : 's'} in the working tree`,
    project: project.name || '',
    root: root.text || wtRoot,
    status: status.text,
    stat: statOut.text,
    diff: diff.text,
    truncated: diff.truncated || Boolean(diffOut.error && !diffOut.text),
    error: diffOut.error && !diffOut.text ? 'Diff is too large or unavailable; showing status/stat only.' : '',
  };
}

async function buildTimeline(s) {
  const sid = s.id;
  const messages = store.messagesFor(sid, 300);
  const decisions = store.decisionsFor(sid, 120);
  const events = store.eventsFor(sid, 220).slice().reverse();
  const decisionTimes = decisions.map((d) => d.asked_at);
  const messageBlocks = messages.map((m) => messageBlock(sid, m, decisionTimes)).filter(Boolean);
  const latestUserTs = Math.max(0, ...messageBlocks.filter((b) => b.type === 'message' && b.role === 'user').map((b) => Number(b.ts || 0)));
  const latestCheckpoint = [...events].reverse().find((e) => e.type === 'request-checkpoint' && Number(e.ts || 0) >= latestUserTs - 5000);
  const messageAttachmentPaths = new Set(messageBlocks.flatMap((b) => b.attachments || []).map((a) => a.path).filter(Boolean));
  const eventBlocks = groupAttachmentBlocks(events.map((e) => {
    const p = parsePayload(e);
    if (e.type === 'attachment-upload' && p.path && messageAttachmentPaths.has(p.path)) return null;
    return eventBlock(sid, e);
  }).filter(Boolean));
  const blocks = [
    {
      id: 'session-start',
      type: 'event',
      subtype: 'session',
      ts: s.started_at,
      title: 'Session created',
      summary: [s.tool, s.model, s.title].filter(Boolean).join(' · '),
    },
    ...messageBlocks,
    ...decisions.map(decisionBlock),
    ...eventBlocks,
  ];
  const diff = await projectDiffBlock(s, latestCheckpoint ? parsePayload(latestCheckpoint) : null).catch(() => null);
  if (diff) blocks.push(diff);
  const tailRaw = stripAnsi(await snapshot(sid, TIMELINE_TERMINAL_LINES).catch(() => ''));
  const tail = truncateText(tailRaw.split('\n').filter((l) => l.trim()).slice(-TIMELINE_TERMINAL_LINES).join('\n'), 24000);
  if (tail.text) {
    blocks.push({
      id: 'terminal-tail',
      type: 'terminal',
      ts: now(),
      title: 'Terminal tail',
      summary: `Latest ${TIMELINE_TERMINAL_LINES} terminal lines`,
      text: tail.text,
      truncated: tail.truncated,
    });
  }
  blocks.sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
  return {
    generatedAt: now(),
    stats: {
      messages: messageBlocks.length,
      decisions: decisions.length,
      attachments: blocks.reduce((n, b) => n + (b.attachments?.length || (b.attachment ? 1 : 0)), 0),
      events: eventBlocks.length,
      diffs: diff ? 1 : 0,
    },
    blocks,
  };
}

export function launchSettings(body, tool, fallback = null) {
  const T = TOOLS[tool];
  const autonomy = AUTONOMY_LEVELS.includes(body.autonomy) ? body.autonomy : (fallback?.autonomy || DEFAULT_AUTONOMY);
  if (tool === 'pi' && fallback?.tool !== 'pi') fallback = null;
  const model = cleanModelId(body.model) || fallback?.model || T.model || null;
  const efforts = effortsForModel(tool, model);
  const effort = efforts.length ? (efforts.includes(body.effort) ? body.effort : efforts.includes(fallback?.effort) ? fallback.effort : defaultEffortForModel(tool, model)) : null;
  const fastMode = tool === 'codex' && modelSupportsFast(model) && boolParam(body.fastMode ?? body.fast_mode ?? fallback?.fast_mode);
  const orchestration = T.orchestrations?.length
    ? (T.orchestrations.includes(body.orchestration) ? body.orchestration : (T.orchestrations.includes(fallback?.orchestration) ? fallback.orchestration : T.defaultOrchestration))
    : null;
  return { effort, autonomy, model, fastMode, orchestration };
}

route('POST', '/api/session/:id/child', async (req, res, { id: parentId }) => {
  const parent = store.getSession(parentId);
  if (!parent) return json(res, 404, { error: 'no such parent session' });
  const b = await readJson(req).catch(() => ({}));
  const tool = TOOLS[b.tool] ? b.tool : parent.tool;
  if (!TOOLS[tool]) return json(res, 400, { error: 'unknown or missing tool' });
  if (tool === 'pi') {
    try { validatePi(b); } catch (error) { return json(res, 400, { error: error.message }); }
  }
  let project = parent.project_id ? store.getProject(parent.project_id) : null;
  let temporaryProject = null;
  if (boolParam(b.temporary_project)) {
    const projectId = id('p');
    const label = String(b.name || 'disposable test').replace(/\s+/g, ' ').trim().slice(0, 80) || 'disposable test';
    const path = join(tmpdir(), 'aios-temporary-projects', parentId, `${slug(label)}-${projectId.slice(-8)}`);
    let prepared;
    try {
      prepared = await prepareProjectDirectory(path);
      project = temporaryProject = store.createProject({
        id: projectId,
        name: `${store.getProject(parent.project_id)?.name || 'AIOS'} · ${label}`,
        path: prepared.path,
        lifecycle: 'temporary',
        owner_session_id: parentId,
        created_directory: prepared.createdDirectory,
        auto_delete_folder: true,
      });
      store.addEvent(parentId, 'temporary-project-created', { project_id: project.id, path: project.path });
      bus.emit('changed');
    } catch (error) {
      if (temporaryProject) await cleanupTemporaryProject(temporaryProject.id).catch(() => {});
      return json(res, 400, { error: String(error.message || error), code: error.code || 'temporary-project-create-failed' });
    }
  }
  if (!project) return json(res, 409, { error: 'parent session project is no longer registered' });
  if (project.lifecycle === 'deleting') return json(res, 409, { error: 'project is being deleted' });
  const settings = launchSettings(b, tool, parent);
  try {
    const child = queueLaunch({
      project,
      tool,
      task: b.task ? String(b.task) : null,
      ...settings,
      parentSessionId: parentId,
      agentName: b.name || b.agent_name || b.title,
    });
    store.addEvent(parentId, 'child-session-created', { child_session_id: child.id, project_id: project.id, temporary_project: project.lifecycle === 'temporary' });
    json(res, 202, decorate(child));
  } catch (error) {
    if (temporaryProject) await cleanupTemporaryProject(temporaryProject.id).catch(() => {});
    json(res, error.status || 400, { error: String(error.message || error), ...(error.code ? { code: error.code } : {}) });
  }
});

route('POST', '/api/session', async (req, res) => {
  const b = await readJson(req);
  const tool = b.tool;
  if (!TOOLS[tool]) return json(res, 400, { error: 'unknown or missing tool' });
  let profile;
  if (b.profile != null) {
    const { launchProfile, verifyProfile } = await import('./designer_profiles.js');
    try {
      profile = EXECUTION_NODE === 'local' ? launchProfile(store.db,b.profile,tool) : verifyProfile(b.profile,tool);
    } catch (e) { return json(res, e.status || 400, {error:e.message}); }
  }
  if (tool === 'pi') {
    try { validatePi(b); } catch (error) { return json(res, 400, { error: error.message }); }
  }
  const suppliedParent = String(req.headers['x-aios-parent-session'] || b.parent_session_id || '').split(',')[0].trim();
  const parent = suppliedParent ? store.getSession(suppliedParent) : null;
  if (suppliedParent && !parent) return json(res, 400, { error: 'invalid parent session', code: 'invalid-parent-session' });
  let project = null;
  let createdTemporaryProject = null;
  if (b.project_id) project = store.getProject(b.project_id);
  if (b.studioProject && (!project || project.lifecycle !== 'persistent' || b.studioProject !== project.id)) {
    return json(res, 409, { error: 'The selected project is no longer available.' });
  }
  let linkDesign, flowClaim;
  if (b.studioDesign != null || b.studioFlow != null) {
    if (EXECUTION_NODE !== 'local' || !b.studioProject || req.headers['x-aios-studio'] !== '1' ||
        ['cross-site','same-site'].includes(req.headers['sec-fetch-site'])) {
      return json(res, 400, {error:'Open the handoff in Agent Studio.'});
    }
  }
  if (b.studioDesign != null) {
    const {prepareDesignHandoff} = await import('./studio_designs.js');
    try { linkDesign = prepareDesignHandoff(store.db, project.id, b.studioDesign); }
    catch { return json(res, 409, {error:'Choose an approved design in this project.'}); }
  }
  function launched(s) {
    if (!linkDesign && !flowClaim) return json(res, 202, decorate(s));
    const designLinked = linkDesign?.(s);
    const workflowLinked = flowClaim?.finish(s);
    return json(res, 202, {...decorate(s), designLinked, workflowLinked});
  }
  if (!project && b.path) {
    let prepared;
    try {
      prepared = await prepareProjectDirectory(b.path);
    } catch (error) {
      return json(res, 400, { error: String(error.message || error), code: error.code || 'project-create-failed' });
    }
    const p = prepared.path;
    // honor the launch modal's optional Name field (it was sent and silently ignored before)
    const name = String(b.name || '').trim() || basename(p) || p;
    project = store.getProjectByPath(p);
    if (!project) {
      // Any NEW project registered by an existing AIOS session is disposable by default. The curl
      // wrapper injects the parent header automatically, so an agent cannot accidentally clutter the
      // permanent project list. Only folders AIOS itself created are automatically removed.
      project = store.createProject({
        id: id('p'),
        name,
        path: p,
        lifecycle: parent ? 'temporary' : 'persistent',
        owner_session_id: parent?.id || null,
        created_directory: prepared.createdDirectory,
        auto_delete_folder: !!(parent && prepared.createdDirectory),
      });
      if (parent) {
        createdTemporaryProject = project;
        store.addEvent(parent.id, 'temporary-project-created', { project_id: project.id, path: project.path, source: 'session-api' });
      }
      bus.emit('changed');
    }
    // "Build knowledge base after launch" (modal checkbox — previously a dead control): kick the
    // wiki rebuild fire-and-forget so the launch reply never waits on it; failures are non-fatal.
    if (boolParam(b.kb)) rebuildWiki(project).catch((e) => console.error('[aios] kb build on project create failed:', e?.message || e));
  }
  if (!project) return json(res, 400, { error: 'project_id or path required' });
  if (project.lifecycle === 'deleting') return json(res, 409, { error: 'project is being deleted' });
  if (project.lifecycle === 'temporary' && project.owner_session_id && parent && project.owner_session_id !== parent.id) {
    return json(res, 409, { error: 'temporary project belongs to another parent session' });
  }
  const settings = launchSettings(b, tool);
  try {
    const owner = project.execution_node !== EXECUTION_NODE && project.execution_node;
    const device = (!b.device || b.device === EXECUTION_NODE) ? (project.launch_node || owner || defaultExecutionNode()?.id || EXECUTION_NODE) : b.device;
    if (b.studioProject && (b.studioProject !== project.id || !b.device || b.device !== device)) {
      return json(res, 409, { error: 'The launch target changed. Reopen the project in Agent Studio.' });
    }
    if (tool === 'pi' && device === EXECUTION_NODE) {
      const { requireTools } = await import('./studio_capabilities.js');
      await requireTools(device, ['pi']);
    }
    if (b.studioFlow != null) {
      const {claimWorkflowLaunch}=await import('./studio_workflows.js');
      flowClaim=claimWorkflowLaunch(store.db,project.id,b,settings);
    }
    if (device !== EXECUTION_NODE) {
      const { queueExecutionLaunch } = await import('./execution_nodes.js');
      const s = await queueExecutionLaunch(device, { project, tool, profile, task: b.task ? String(b.task) : null,
        ...settings, parentSessionId: parent?.id || null, agentName: b.agent_name || b.title });
      return launched(s);
    }
    if (project.execution_node && project.execution_node !== EXECUTION_NODE) return json(res, 409, { error: 'Select this project’s execution device to start a session there.' });
    const s = queueLaunch({ project, tool, profile, task: b.task ? String(b.task) : null, ...settings, parentSessionId: parent?.id || null, agentName: b.agent_name || b.title });
    launched(s);
  } catch (e) {
    if (createdTemporaryProject) await cleanupTemporaryProject(createdTemporaryProject.id).catch(() => {});
    json(res, e.status || (e.code === 'disk-space-critical' ? 507 : 400), { error: String(e.message || e), ...(e.code ? { code: e.code } : {}) });
  } finally { flowClaim?.cancel(); }
});

// Manual re-auth recovery (for logins Supercalm can't see, e.g. on the proxy dashboard or a terminal):
// relaunch every stuck-on-expired-login session of the given tool (or all tools).
route('POST', '/api/reauth', async (req, res) => {
  const b = await readJson(req).catch(() => ({}));
  let relaunched = 0;
  if (b.tool && TOOLS[b.tool]) relaunched = recoverAuth(b.tool, 'manual', { force: true });
  else for (const t of Object.keys(TOOLS)) relaunched += recoverAuth(t, 'manual', { force: true });
  json(res, 200, { ok: true, relaunched });
});

route('GET', '/api/session/:id', async (req, res, { id: sid }, url) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  if (url?.searchParams?.get('surface') === 'header') return json(res, 200, {
    ...settingsResponse(s), composer_history: store.composerDraftHistoryFor(sid),
  }); // title/settings need no message history, lifecycle payloads or capture-pane subprocess
  if (url?.searchParams?.get('surface') === 'phone') return json(res, 200, {
    ...settingsResponse(s), messages: store.recentMessagesFor(sid, 60),
    composer_history: store.composerDraftHistoryFor(sid),
  }); // the companion renders at most 60 recent messages, never events or a terminal snapshot
  json(res, 200, {
    ...settingsResponse(s),
    messages: store.messagesFor(sid),
    events: store.eventsFor(sid, 60),
    composer_history: store.composerDraftHistoryFor(sid),
    snapshot: s.status === 'starting' || s.status === 'error' ? '' : await snapshot(sid).catch(() => ''),
  });
});

route('GET', '/api/session/:id/log', async (req, res, { id: sid }) => {
  if (!store.getSession(sid)) return json(res, 404, { error: 'no such session' });
  const u = new URL(req.url, SELF_URL);
  try {
    const log = await terminalLogTail(sid, u.searchParams.get('max'), u.searchParams.get('segment')==='original');
    json(res, 200, { ok: true, ...log });
  } catch {
    json(res, 200, { ok: true, text: '', bytes: 0, totalBytes: 0, truncated: false });
  }
});

route('POST', '/api/session/:id/title', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const b = await readJson(req).catch(() => ({}));
  const title = cleanSessionTitle(b.title);
  if (!title) return json(res, 400, { error: 'title required' });
  const updated = store.updateSession(sid, { title });
  store.addEvent(sid, 'title-update', { title, source: b.source || 'manual' });
  emitSessionStatus(updated, { previousStatus: s.status, source: 'title' });
  bus.emit('changed');
  json(res, 200, { ok: true, session: decorate(updated), title });
});

route('POST', '/api/session/:id/title/suggest', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const b = await readJson(req).catch(() => ({}));
  const suggestion = await suggestSessionTitle(s);
  if (b.apply) {
    const updated = store.updateSession(sid, { title: suggestion.title });
    store.addEvent(sid, 'title-update', { title: suggestion.title, source: suggestion.generated ? 'model' : 'fallback', model: suggestion.model, fallback: suggestion.fallback });
    emitSessionStatus(updated, { previousStatus: s.status, source: 'title-suggest' });
    bus.emit('changed');
    return json(res, 200, { ok: true, ...suggestion, session: decorate(updated) });
  }
  json(res, 200, { ok: true, ...suggestion });
});

// The session router forwards this read to the current execution device.
// Neither thread identity nor history location comes from the caller.
route('GET', '/api/session/:id/codex-turn', (_req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  if (s.tool !== 'codex' || remoteSession(s) || s.execution_dormant || s.execution_history_only
      || !exclusiveBinding(store.db, s)) {
    return json(res, 409, { error: 'No authoritative Codex session binding on this device.' });
  }
  const home = continuationNativeEnv(s.id, 'codex').CODEX_HOME || process.env.CODEX_HOME || join(homedir(), '.codex');
  try {
    const turn = latestCodexRootTurn(home, s.codex_uuid);
    return json(res, 200, { session_id: s.id, project_id: s.project_id, execution_node: EXECUTION_NODE,
      thread: s.codex_uuid, turn });
  } catch {
    return json(res, 503, { error: 'Codex turn history is unavailable on this device.' });
  }
});

route('GET', '/api/session/:id/timeline', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const timeline = await buildTimeline(s);
  json(res, 200, { ok: true, session: decorate(s), ...timeline });
});

route('GET', '/api/session/:id/agui', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const session = decorate(s);
  const timeline = await buildTimeline(s);
  json(res, 200, buildAgentTimelinePayload({ session, timeline }));
});

route('GET', '/api/session/:id/usage', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  json(res, 200, await sessionUsagePayload(s));
});

route('GET', '/api/session/:id/map', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  json(res, 200, { ok: true, map: getSessionMap(sid), options: sessionMapOptions() });
});

route('POST', '/api/session/:id/map', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const b = await readJson(req);
  const mode = b.mode === 'update' ? 'update' : 'generate';
  const map = await generateSessionMap(s, { snapshot: await snapshot(sid), mode, targetId: b.target || null });
  json(res, 200, { ok: map.status !== 'error', map, options: sessionMapOptions() });
});

// Deterministic "session space map" (solar-system + flow): built from the transcript, zero LLM, auto-updated.
route('GET', '/api/session/:id/space', async (req, res, { id: sid }, url) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  let space = getSessionSpace(sid);
  if (!space || !space.space) space = await ensureSessionSpace(s); // build on first view
  // Data consumers and hidden panels must not start inference. The visible graph explicitly asks
  // for optional labels; all other reads retain cached labels and deterministic graph structure.
  if (url?.searchParams?.get('label') === '1') kickLabels(s);
  json(res, 200, { ok: true, space, labeling: labelStats() });
});

// Global cheap-LLM labeling switch + running token/$ meter (labeling spans all sessions). The graph panel
// shows the spend and lets the user turn it off so a token-hungry fleet can't quietly rack up cost.
route('GET', '/api/space/labeling', async (req, res) => {
  json(res, 200, { ok: true, labeling: labelStats() });
});
route('POST', '/api/space/labeling', async (req, res) => {
  const b = await readJson(req);
  json(res, 200, { ok: true, labeling: setLabeling(!!b.enabled) });
});
// graph-agent config (⚙): default view, labeling model, extra prompt instructions, enable — all global.
route('GET', '/api/space/config', async (req, res) => {
  // every chat-capable fleet model, so the picker can switch among them by usage condition (exclude
  // image/video/audio/embedding models — they can't do the JSON labeling task)
  const models = listProxyModels({ includeImages: false, liveOnly: true })
    .filter((m) => !/image|video|wan2|tts|whisper|embed|computer-use/i.test(m.id))
    .map((m) => ({ id: m.id, label: m.label, provider: m.providerLabel, port: m.port }));
  json(res, 200, { ok: true, config: labelConfig(), models });
});
route('POST', '/api/space/config', async (req, res) => {
  const b = await readJson(req);
  json(res, 200, { ok: true, config: setLabelConfig(b) });
});

// Click-to-transcript: the raw jsonl slice a node was built from.
route('GET', '/api/session/:id/space/source/:node', async (req, res, { id: sid, node }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const slice = await sourceSliceFor(sid, node);
  json(res, 200, { ok: !!slice, slice });
});

startSpaceBuilder();

route('POST', '/api/session/:id/limit', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const b = await readJson(req);
  if (b.clear) clearSessionLimit(sid);
  else setSessionLimit(sid, b);
  json(res, 200, await sessionUsagePayload(store.getSession(sid) || s));
});

route('GET', '/api/session/:id/attachment/:file', async (req, res, { id: sid, file }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const u = new URL(req.url, 'http://x');
  const download = u.searchParams.get('download') === '1';
  const name = basename(String(file || ''));
  if (!name || name === '.' || name === '..') return json(res, 400, { error: 'bad attachment name' });
  try {
    const upload = await findAttachment(attachmentDirsForSession(s), name);
    if (!upload) return json(res, 404, { error: 'attachment not found' });
    const {target} = upload;
    const ext = extname(target).toLowerCase();
    const type = ATTACHMENT_CONTENT_TYPES[ext] || 'application/octet-stream';
    // The URL identifies the bytes, not the download's suggested filename. Consult the
    // upload receipt on explicit download (also preserves names too long for the disk key).
    const original = download && store.db.prepare("SELECT json_extract(payload,'$.name') AS name FROM events WHERE session_id=? AND type='attachment-upload' AND substr(json_extract(payload,'$.path'),-length(?))=? ORDER BY id DESC LIMIT 1").get(sid, '/' + name, '/' + name)?.name;
    const displayName = attachmentName(original || name.replace(/^\d+-u_[a-f0-9]+-/, ''));
    if (Object.hasOwn(audioContentTypes, ext) || FILE_VIDEO_RX.test(ext)) {
      streamMediaFile(req, res, target, { info: await stat(target) }, {
        'content-type': type,
        'cache-control': 'private, max-age=15',
        'content-disposition': fileDisposition(displayName, { download }),
      });
      return;
    }
    const data = await readFile(target);
    const inline = !download && (/^image\//.test(type) || /^text\//.test(type) || /^application\/(json|pdf)\b/.test(type));
    res.writeHead(200, {
      'content-type': type,
      'cache-control': 'private, max-age=3600',
      'content-disposition': fileDisposition(displayName, { download: !inline }),
      'x-content-type-options': 'nosniff',
      ...(type === 'image/svg+xml' ? { 'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" } : {}),
    });
    res.end(data);
  } catch {
    json(res, 404, { error: 'attachment not found' });
  }
});

route('GET', '/api/project/:id/assets', async (req, res, { id: pid }) => {
  const s = new URL(req.url, 'http://x').searchParams.get('session') || '';
  const assets = await projectAssets(pid, { currentSessionId: s });
  if (!assets) return json(res, 404, { error: 'no such project' });
  json(res, 200, assets);
});

// --- project working-tree files: let the operator SEE the docs an agent wrote --------------------
// The agent says "I wrote docs/specs/foo.md" but the operator can't read it. These two routes expose the
// project's working tree (confined to the project root): a list of what the agent just changed + tracked
// docs, and a single-file reader (JSON metadata, or ?raw=1 for the bytes) feeding the click-to-open viewer
// and the Knowledge "Files" list. Path traversal is blocked by resolveInRoot(); size is capped.

async function walkRecentFiles(root, { cap = 400, maxDepth = 6, includeMedia = false } = {}) {
  const out = [];
  async function walk(dir, depth) {
    if (depth > maxDepth || out.length >= cap) return;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= cap) return;
      if (e.name.startsWith('.') && e.name !== '.env') { /* skip dotfiles/dirs except .env */ }
      if (e.isDirectory()) {
        if (FILE_SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
        await walk(join(dir, e.name), depth + 1);
      } else if (e.isFile()) {
        const abs = join(dir, e.name);
        const ext = extname(e.name).toLowerCase();
        if (!FILE_TEXT_EXTS.has(ext) && !(includeMedia && (FILE_IMAGE_RX.test(ext) || FILE_VIDEO_RX.test(ext) || Object.hasOwn(audioContentTypes, ext) || ext === '.pdf'))) continue;
        try { const st = await stat(abs); out.push({ path: relative(root, abs), status: 'tracked', bytes: st.size, mtime: st.mtimeMs }); } catch {}
      }
    }
  }
  await walk(root, 0);
  return out;
}

async function listProjectFiles(root) {
  const base = normalize(root);
  const rows = new Map(); // rel -> {path, status, bytes, mtime}
  const gitRepo = (await gitOut(base, ['rev-parse', '--is-inside-work-tree'])).text.trim() === 'true';
  if (gitRepo) {
    // Uncommitted changes = what the agent just wrote. -z: NUL-separated, path unquoted.
    const status = await gitOut(base, ['status', '--porcelain=v1', '-z']);
    const toks = status.text ? status.text.split('\0') : [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (!t) continue;
      const xy = t.slice(0, 2);
      let p = t.slice(3);
      if (xy[0] === 'R' || xy[0] === 'C') { i++; /* next token is the source path; use dest (p) */ }
      if (!p) continue;
      const status_ = (xy.includes('A') || xy === '??') ? 'new' : 'modified';
      rows.set(p, { path: p, status: status_ });
    }
    // Tracked docs so committed specs still show. Limit to markdown + the docs/ tree.
    const docs = await gitOut(base, ['ls-files', '-z', '--', '*.md', '*.markdown', 'docs']);
    for (const p of (docs.text ? docs.text.split('\0') : [])) {
      if (p && !rows.has(p)) rows.set(p, { path: p, status: 'tracked' });
    }
  } else {
    for (const r of await walkRecentFiles(base)) rows.set(r.path, r);
  }
  // stat for bytes/mtime (best-effort), drop anything that escaped/vanished
  const list = [];
  for (const r of rows.values()) {
    const abs = resolveInRoot(base, r.path);
    if (!abs) continue;
    if (r.bytes == null) { try { const st = await stat(abs); r.bytes = st.size; r.mtime = st.mtimeMs; } catch { continue; } }
    list.push(r);
  }
  const rank = { new: 0, modified: 1, tracked: 2 };
  list.sort((a, b) => (rank[a.status] - rank[b.status]) || (b.mtime - a.mtime) || a.path.localeCompare(b.path));
  const truncated = list.length > FILE_LIST_MAX;
  return { root: base, gitRepo, files: list.slice(0, FILE_LIST_MAX), truncated };
}

route('GET', '/api/session/:id/files', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  try {
    const listing = await listProjectFiles(projectFileRoot(s));
    const artifactRoot = sessionStoragePaths(sid).artifacts;
    // Durable report outputs live outside the disposable worktree. Enumerate only THIS session's
    // dedicated artifact root (bounded, no symlink traversal), and keep the file reader's existing
    // exact-evidence authorization. Never crawl a shared artifact parent or another session's root.
    const artifacts = await walkRecentFiles(artifactRoot, { cap: FILE_LIST_MAX + 1, includeMedia: true }).catch(() => []);
    const own = artifacts.map(file => ({ ...file, path: join(artifactRoot, file.path), status: 'artifact' }))
      .sort((a, b) => b.mtime - a.mtime);
    const files = [...own, ...listing.files.filter(file => !own.some(a => a.path === join(listing.root, file.path)))];
    json(res, 200, { ...listing, files: files.slice(0, FILE_LIST_MAX), truncated: listing.truncated || files.length > FILE_LIST_MAX });
  } catch (e) {
    json(res, 200, { root: projectFileRoot(s), gitRepo: false, files: [], truncated: false, error: String(e.message || e) });
  }
});

route('GET', '/api/session/:id/file', async (req, res, { id }) => {
  const s = req.executionColdPreviewSession?.id === id ? req.executionColdPreviewSession : store.getSession(id);
  if (!s) return json(res, 404, { error: 'no such session' });
  const u = new URL(req.url, 'http://x');
  const rel = u.searchParams.get('path') || '';
  const raw = u.searchParams.get('raw') === '1';
  const download = u.searchParams.get('download') === '1';
  if (!rel) return json(res, 400, { error: 'path required' });
  const resolved = await resolveSessionFile(s, rel, { shared: u.searchParams.has('sharedFile'), host: req.headers.host });
  if (!resolved) return json(res, 403, { error: 'path is outside the session file scope' });
  const sid = resolved.ownerId || id;
  const { target, displayPath } = resolved;
  let file;
  try { file = await storedFileInfo(sid, target); }
  catch (error) { return json(res, error.status || 404, { error: error.status === 503 ? error.message : 'file not found' }); }
  const st = file.info;
  if (st.isDirectory() && (resolved.ownerId || u.searchParams.has('sharedFile'))) return json(res, 403, { error:'Only shared files are available' });
  if (st.isDirectory() && resolved.scope === 'session-artifact' && !raw && !download) {
    // A folder mention is not permission to open every file in it.
    const root = sessionArtifactRoot(sid);
    const paths = [];
    const entries = await readdir(target, { withFileTypes: true });
    for (const entry of entries.slice(0, FILE_LIST_MAX)) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const path = join(target, entry.name);
      const name = relative(root, logicalStoragePath(path));
      if (await sessionMentionsFile(s, path, path, artifactMention(name))) paths.push(name);
    }
    const links = paths.sort().map(path => ({ name: basename(path),
      url: '/aios/api/session/' + encodeURIComponent(sid) + '/file?path=' + encodeURIComponent('$AIOS_SESSION_ARTIFACTS/' + path) + '&open=1' }));
    if (u.searchParams.get('open') !== '1') return json(res, 200, { path: rel, contentKind: 'directory', links });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
    return res.end(reportPage(rel, '<h1>' + escapeHtml(rel) + '</h1>' +
      (links.map(link => '<p><a href="' + escapeHtml(link.url) + '">' + escapeHtml(link.name) + '</a></p>').join('') || 'No shared files in this folder.')));
  }
  if (st.isDirectory()) return json(res, 400, { error: 'path is a directory' });
  const ext = extname(target).toLowerCase();
  const isImg = FILE_IMAGE_RX.test(ext);
  const isVideo = FILE_VIDEO_RX.test(ext);
  const isAudio = Object.hasOwn(audioContentTypes, ext);
  const isPdf = ext === '.pdf';
  const viewBase = `api/session/${encodeURIComponent(sid)}/file?path=${encodeURIComponent(rel)}`;

  const workbook = ext === '.xlsx';
  const previewUrl = (workbook || ext === '.csv' || ext === '.tsv') && 'workbook.html?session=' + encodeURIComponent(sid) + '&path=' + encodeURIComponent(rel);
  // Older reports shared the source URL. Only a top-level browser navigation
  // to HTML should follow it into the sandbox. Fetch, Source and downloads
  // must keep getting the original bytes, including after a cached preview.
  const rawHtml = raw && !download && (ext === '.html' || ext === '.htm');
  if (rawHtml) res.setHeader('vary', 'Sec-Fetch-Dest');
  if ((u.searchParams.get('open') === '1' && !raw)
    || (rawHtml && req.headers['sec-fetch-dest'] === 'document' && !req.headers.range)) {
    const rendered = renderedFileMeta(sid, file.canonicalTarget || target, st.size);
    const destination = previewUrl || rendered.renderInline !== false && rendered.renderUrl || `${viewBase}&raw=1`;
    res.writeHead(303, { location: `/aios/${destination}`, 'cache-control': 'no-store' });
    return res.end();
  }

  if (!raw) {
    let kind = 'binary';
    if (isImg) kind = 'image';
    else if (isVideo) kind = 'video';
    else if (isAudio) kind = 'audio';
    else if (isPdf) kind = 'pdf';
    else if (workbook) kind = 'spreadsheet';
    else {
      let head;
      try { head = (await storedFileRead(target, file, 8192)).toString('utf8'); }
      catch { return json(res, file.archive ? 503 : 404, { error: file.archive ? 'Archive storage unavailable; retry shortly' : 'file not found' }); }
      kind = (st.size === 0 || (head && !head.includes("\u0000"))) ? "text" : "binary";
    }
    return json(res, 200, {
      path: displayPath, rel, name: basename(target),
      bytes: st.size, mtime: st.mtimeMs, contentKind: kind, binary: kind === 'binary' || workbook,
      ...(previewUrl && { previewUrl }),
      storage: file.archive ? 'archive' : 'local',
      truncated: kind === 'text' && st.size > FILE_VIEW_MAX_BYTES,
      openUrl: `${viewBase}&open=1`, viewUrl: `${viewBase}&raw=1`, downloadUrl: `${viewBase}&raw=1&download=1`,
      ...renderedFileMeta(sid, file.canonicalTarget || target, st.size),
    });
  }

  try {
    const type = FILE_VIEW_CONTENT_TYPES[ext] || (isImg || isVideo || isAudio || isPdf ? 'application/octet-stream' : 'text/plain; charset=utf-8');
    // PDF viewers need the cross-reference table at EOF, often via a
    // suffix range. The bounded text preview can omit it entirely.
    if (isVideo || isAudio || isPdf || workbook || download) {
      streamMediaFile(req, res, target, file, {
        'content-type': type,
        'cache-control': 'private, max-age=15',
        'content-disposition': fileDisposition(basename(target), { download: download || workbook }),
      });
      return;
    }
    const data = await storedFileRead(target, file, FILE_VIEW_MAX_BYTES);
    const truncated = st.size > FILE_VIEW_MAX_BYTES;
    const inline = !download && (/^text\//.test(type) || /json|markdown/.test(type) || isImg);
    const headers = {
      'content-type': type,
      'cache-control': 'private, max-age=15',
      'content-disposition': fileDisposition(basename(target), { download: !inline }),
    };
    if (truncated) headers['x-aios-truncated'] = '1';
    res.writeHead(200, headers);
    res.end(data);
  } catch {
    json(res, file.archive ? 503 : 404, { error: file.archive ? 'Archive storage unavailable; retry without regenerating the file' : 'file not found' });
  }
});

route('GET', '/api/session/:id/render/:token/(.*)', async (req, res, { id: sid, token }, url) => {
  const session = req.executionColdPreviewSession?.id === sid ? req.executionColdPreviewSession : store.getSession(sid);
  if (!session) return json(res, 404, { error: 'no such session' });
  const prefix = `/api/session/${encodeURIComponent(sid)}/render/${token}/`;
  return serveRenderedFile(req, res, { session, token, asset: url.pathname.slice(prefix.length), resolveFile: resolveSessionFile });
});

route('POST', '/api/session/:id/upload', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const b = await readJson(req);
  const name = attachmentName(b.name);
  if (Buffer.byteLength(name) > 4096) return json(res, 400, { error: 'attachment name too long' });
  const type = String(b.type || '').slice(0, 120);
  const data = String(b.data_base64 || b.data || '').replace(/^data:[^,]+,/, '');
  const emptyFile = b.size === 0 && b.data_base64 === '';
  if (emptyFile && [type,ATTACHMENT_CONTENT_TYPES[extname(name).toLowerCase()]].some(t => /^(?:image\/|audio\/|video\/|application\/pdf\b)/i.test(t)))
    return json(res, 422, { error:'No media bytes received. Choose the original file.', code:'empty-media' });
  if (!data && !emptyFile) return json(res, 400, { error: 'data_base64 required' });
  const estimatedBytes = Math.floor((data.length * 3) / 4);
  if (estimatedBytes > ATTACHMENT_MAX_BYTES + 4) {
    return json(res, 413, { error: `attachment too large; max ${Math.round(ATTACHMENT_MAX_BYTES / 1024 / 1024)}MB` });
  }
  const buf = Buffer.from(data, 'base64');
  if (!buf.length && !emptyFile) return json(res, 400, { error: 'invalid attachment data' });
  if (buf.length > ATTACHMENT_MAX_BYTES) {
    return json(res, 413, { error: `attachment too large; max ${Math.round(ATTACHMENT_MAX_BYTES / 1024 / 1024)}MB` });
  }
  const dir = await ensureDeviceAttachmentDir(sid);
  const suffix = !extname(name) && Object.keys(ATTACHMENT_CONTENT_TYPES).find(ext => ATTACHMENT_CONTENT_TYPES[ext].split(';')[0] === type);
  const fileName = storageName(`${Date.now()}-${id('u')}-`, name + (suffix || ''));
  const path = join(dir, fileName);
  await writeFile(path, buf, { mode: 0o600, flag: 'wx' });
  const attachment = {
    id: id('a'),
    name,
    type,
    size: buf.length,
    path,
    format: attachmentFormat(name, type),
    isImage: type.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(name),
  };
  store.addEvent(sid, 'attachment-upload', {
    name: attachment.name,
    type: attachment.type,
    size: attachment.size,
    path: attachment.path,
    format: attachment.format,
    isImage: attachment.isImage,
  });
  json(res, 201, { ok: true, attachment, maxBytes: ATTACHMENT_MAX_BYTES });
});

// Deliver an operator/assistant reply into a session's pane with full bookkeeping — the ONE shared
// path for the /input route and the voice concierge (voice used to re-implement a subset by hand:
// no liveness check, no checkpoint — drift that made it type into dead panes and claim success).
// Returns { ok:true } | { stopped:true } | { missing:true }; throws only when tmux delivery itself
// fails. Post-send bookkeeping is best-effort: once the pane ACCEPTED the text, a store hiccup must
// not re-announce the reply as failed — the caller would re-deliver it.
const pendingOperatorInputs = new Map();
const pendingSubmissionRetries = new Map();
const deferredInputRow = store.db.prepare("SELECT ts, payload FROM events WHERE session_id=? AND type='input-unconfirmed' AND json_extract(payload,'$.clientMessageId')=? ORDER BY id DESC LIMIT 1");

async function confirmDeferredReply(sid, clientMessageId, submission = null) {
  const accepted = store.inputReceipt(sid, clientMessageId);
  if (accepted) return { ok: true, duplicate: true, queued: accepted.delivery_state === 'queued', message: { id: accepted.id, ts: accepted.ts } };
  const row = deferredInputRow.get(sid, clientMessageId);
  if (!row) return null;
  const pending = parsePayload(row), s = store.getSession(sid);
  const read = s?.tool === 'codex' && s.codex_uuid === pending.cursor?.nativeId
    ? await createCodexInputReceipt(s.codex_uuid, pending.text, pending.cursor, continuationNativeEnv(sid, 'codex').CODEX_HOME)
    : s?.tool === 'claude' && pending.cursor?.provider === 'claude'
      ? await createClaudeInputReceipt(s.claude_transcript, pending.text, pending.cursor)
      : s?.tool === 'pi' && pending.cursor?.provider === 'pi'
        ? await piReceipt(DATA_DIR, sid, projectFileRoot(s), pending.text, pending.cursor) : null;
  if (!read) return { inputBlocked: true, reason: 'submit-unconfirmed' };
  const native = submission?.accepted ? submission : await read();
  if (!native) return { inputBlocked: true, reason: 'submit-unconfirmed' };
  // A concurrent poll/retry may have committed this same native acknowledgement while we read it.
  const existing = store.inputReceipt(sid, clientMessageId);
  if (existing) return { ok: true, duplicate: true, queued: existing.delivery_state === 'queued', message: { id: existing.id, ts: existing.ts } };
  if (s.tool === 'pi' && !claimPiTurn(store.db, sid, native.nativeTurn, pending.cursor.claimId)) return { inputBlocked: true, reason: 'submit-unconfirmed' };
  const message = store.addMessage(sid, 'in', pending.source, pending.text, { clientMessageId, deliveryState: native.queued ? 'queued' : 'sent' });
  pendingSubmissionRetries.delete(`${sid}|${clientMessageId}`);
  store.addEvent(sid, 'input-delivery', { source: pending.source, accepted: true, verified: true,
    receipt: native.receipt, queued: !!native.queued, phase: 'accepted',
    trace: submission?.trace || [], deferred: true, elapsed_ms: now() - row.ts });
  // Native polling already owns the current work/question state. A late acknowledgement must not
  // erase a newer question, bump an old session's activity, or send the user's request a second time.
  bus.emit('changed');
  bus.emit('event', { type: 'input', session: sid, source: pending.source });
  return { ok: true, message, duplicate: true, queued: !!native.queued };
}

export async function deliverReply(sid, text, options = {}) {
  assertExecutionAvailable(sid);
  if (nodeForSession(sid)) return executionRequest(sid, '/execution/reply', { method: 'POST', body: { text, options }, timeout: 60000 });
  if (agentChanges.active(sid)) await agentChanges.wait(sid);
  const clientMessageId = options.clientMessageId || null;
  if (!clientMessageId) return deliverReplyNow(sid, text, options); // existing voice/agent callers
  const source = options.source || 'text';
  const key = `${sid}|${clientMessageId}`;
  const accepted = store.inputReceipt(sid, clientMessageId);
  if (accepted) {
    if (accepted.text !== text || accepted.source !== source) return { idempotencyConflict: true };
    return { ok: true, duplicate: true, queued: accepted.delivery_state === 'queued', message: { id: accepted.id, ts: accepted.ts } };
  }
  const deferred = deferredInputRow.get(sid, clientMessageId);
  if (deferred) {
    const prior = parsePayload(deferred);
    if (prior.text !== text || prior.source !== source) return { idempotencyConflict: true };
    const receipt = await confirmDeferredReply(sid, clientMessageId);
    if (receipt?.ok) return receipt;
    // A deliberate retry may press Enter again on our still-owned paste, never paste again. Raw
    // edits/other sends invalidate that ownership. After restart only native acknowledgement counts.
    const retry = pendingSubmissionRetries.get(key);
    if (retry) {
      const session = store.getSession(sid);
      assertStorageSessionAvailable(sid);
      const presence = session && await sessionLiveness.probe(session.tmux);
      if (presence === 'missing' || !session) return { stopped: true };
      if (presence === 'unknown') throw sessionHealthError();
      const submission = await retry();
      if (submission.accepted) return confirmDeferredReply(sid, clientMessageId, submission);
    }
    return receipt;
  }
  const fingerprint = JSON.stringify([text, source, options.segments || null, options.providerRetry || null]);
  const pending = pendingOperatorInputs.get(key);
  if (pending) return pending.fingerprint === fingerprint ? pending.promise : { idempotencyConflict: true };
  // Publish before the first asynchronous pane check. Concurrent retries share both native delivery
  // and bookkeeping; completed retries consult the durable message receipt even after a reboot.
  const promise = deliverReplyNow(sid, text, options).finally(() => pendingOperatorInputs.delete(key));
  pendingOperatorInputs.set(key, { fingerprint, promise });
  return promise;
}

async function resumeForInput(observed, intent, alreadyStarting) {
  const sid = observed.id;
  let current = store.getSession(sid);
  if (!current || current.runtime_status === 'stopping' || stopIntent(sid) !== intent) {
    throw Object.assign(Error('The session was stopped during delivery. Your draft was kept.'), { status: 409 });
  }
  const deadline = now() + RESUME_INPUT_READY_MS;
  if (current.status === 'starting') {
    while (current?.status === 'starting' && now() < deadline) {
      await sleep(150);
      current = store.getSession(sid);
    }
  } else if (current.tmux === observed.tmux && !alreadyStarting) {
    current = await resumeForOperator(sid);
  }
  if (!current || !['working', 'waiting'].includes(current.status)
      || !await waitForAgentInput(current.tmux, Math.max(0, deadline - now()), current)) {
    throw Object.assign(Error('The agent has not opened its input box. Your draft was kept.'), { status: 409 });
  }
  const ready = store.getSession(sid);
  if (!ready || ready.tmux !== current.tmux || !['working', 'waiting'].includes(ready.desired_status) || remoteSession(ready) || ready.execution_dormant || stopIntent(sid) !== intent) {
    throw Object.assign(Error('The session changed during delivery. Your draft was kept.'), { status: 409 });
  }
  const entry = reg.get(sid);
  if (entry?.tmux === ready.tmux) delete entry.resumedUntil;
  return ready;
}

async function deliverReplyNow(sid, text, { source = 'text', attachments = 0, segments = null, replacePendingDraft = false, clientMessageId = null, questionCall = null, providerRetry = null, resumeStopped = false } = {}) {
  const deliveryStarted = now();
  let s = store.getSession(sid);
  if (!s) return { missing: true };
  const staleProviderRetry = () => providerRetry && !providerRetryMatches(store.getSession(sid), getLatestAttentionReport(sid), providerRetry);
  if (staleProviderRetry()) return { providerIssueChanged: true };
  const intent = stopIntent(sid);
  const presence = await sessionLiveness.probe(s.tmux);
  if (presence === 'unknown') throw sessionHealthError();
  const stopped = presence === 'missing' || pendingResumes.has(sid) || ['starting', 'exited', 'error'].includes(s.status);
  const starting = !stopped && reg.get(sid)?.resumedUntil > now();
  if (resumeStopped && (stopped || starting || SHELLS.has(await paneCmd(s.tmux)))) {
    try { s = await resumeForInput(s, intent, starting); }
    catch (error) { return { resumeFailed: true, status: error.status || 409, error: error.message, code: error.code }; }
  } else if (presence === 'missing') {
    if (s.status !== 'exited') {
      const updated = store.updateSession(sid, {
        status: 'exited', runtime_status: 'exited', runtime_boot_id: BOOT_ID,
        runtime_heartbeat_at: now(), status_reason: 'missing-pane-on-input', ended_at: now(),
      });
      emitSessionStatus(updated, { previousStatus: s.status, source: 'stopped-input' });
      bus.emit('changed');
    }
    return { stopped: true };
  }
  const checkpoint = await projectCheckpoint(s).catch(() => null);
  const target = store.getSession(sid);
  if (!target || target.tmux !== s.tmux || target.runtime_status === 'stopping' || target.execution_dormant || remoteSession(target)
      || stopIntent(sid) !== intent) {
    return { inputBlocked: true, reason: 'input-changed' };
  }
  // The agent or another device may have progressed while liveness/checkpoint I/O was in flight.
  // A stale warning must never enqueue an extra Continue into healthy work or a new question.
  if (staleProviderRetry()) return { providerIssueChanged: true };
  if (questionCall) {
    const current = storedQuestion(target);
    if (current?.id !== questionCall || current.answered) return { questionChanged: true };
  }
  const recordDelivery = (receipt) => {
    try {
      store.addEvent(sid, 'input-delivery', {
        source, accepted: receipt?.accepted === true, verified: receipt?.verified === true,
        attempts: receipt?.attempts ?? null, reason: receipt?.reason || null,
        ...(receipt?.goalReplaced ? { goalReplaced: true } : {}),
        receipt: receipt?.receipt || null, queued: !!receipt?.queued,
        phase: receipt?.phase || null, trace: receipt?.trace || [],
        elapsed_ms: now() - deliveryStarted,
      });
    } catch {}
  };
  const sends = Array.isArray(segments) ? segments.map((part) => String(part || '').trim()).filter(Boolean) : [];
  let replacedDraft = '';
  let queued = false;
  if (sends.length) {
    // A multi-question AskUserQuestion advances its TUI after each answer and exposes Submit only after
    // the last one. Feed every selected answer in order, but perform bookkeeping/noteReply once after
    // the whole prompt is complete so Needs you does not vanish after question one.
    for (const part of sends) {
      const delivered = await sendText(s.tmux, part, { requireOperatorTarget: true, menuAnswer: true, allowActive: s.status === 'working' });
      recordDelivery(delivered);
      if (delivered?.accepted === false) return { inputBlocked: true, reason: delivered.reason };
    }
  } else {
    const delivered = await sendText(s.tmux, text, {
      requireOperatorTarget: true,
      operatorGoal: !providerRetry && ['text', 'text+attachments', 'phone', 'phone+attachments', 'operator', 'voice'].includes(source),
      allowActive: s.status === 'working',
      tool: s.tool,
      claudeTranscript: s.tool === 'claude' ? s.claude_transcript : null,
      replacePendingDraft,
    });
    recordDelivery(delivered);
    // The old draft was already stashed even if submission of the NEW message later failed.
    // Preserve it in shared history on that path as well; never mark the new message sent.
    if (delivered?.accepted === false && delivered.replacedDraft) {
      try { store.addEvent(sid, 'composer-draft-archived', { text: delivered.replacedDraft, displaced_by: source }); } catch {}
    }
    if (delivered?.accepted === false) {
      // A popup that intercepted the paste before the first Enter cannot have submitted
      // it. Let a deliberate retry re-check the composer, including an existing draft.
      const blockedBeforeEnter = delivered.attempts === 0 && ['codex-selection', 'codex-transcript'].includes(delivered.reason);
      if (clientMessageId && delivered.nativeCursor && !blockedBeforeEnter) {
        store.addEvent(sid, 'input-unconfirmed', { clientMessageId, text, source, cursor: delivered.nativeCursor });
        if (delivered.retrySubmission) {
          pendingSubmissionRetries.set(`${sid}|${clientMessageId}`, delivered.retrySubmission);
          if (pendingSubmissionRetries.size > 128) pendingSubmissionRetries.delete(pendingSubmissionRetries.keys().next().value);
        }
      }
      return { inputBlocked: true, reason: delivered.reason, pendingDraft: delivered.pendingDraft || '' };
    }
    replacedDraft = String(delivered?.replacedDraft || '').trim();
    queued = !!delivered?.queued;
  }
  // Story, phone, and confirmed voice sends are all explicit operator instructions. When one replaces
  // a different native Terminal draft, keep the displaced text in durable composer history instead of
  // blocking delivery or turning the old line into a new visible warning.
  try {
    if (replacedDraft) store.addEvent(sid, 'composer-draft-archived', { text: replacedDraft, displaced_by: source });
  } catch {}
  let message = null;
  try { message = store.addMessage(sid, 'in', source, text, { clientMessageId, deliveryState: queued ? 'queued' : 'sent' }); } catch {}
  try { if (checkpoint) store.addEvent(sid, 'request-checkpoint', checkpoint); } catch {}
  const revising = clientMessageId?.startsWith('question-update-') && answerUpdate(text);
  if (!revising) {
    try { store.answerPendingDecision(sid, { response: text, response_source: source }); } catch {}
  }
  try { store.addEvent(sid, 'input', { source, len: text.length, attachments }); } catch {}
  try { bus.emit('event', { type: 'input', session: sid, source }); } catch {} // doctrine distiller listens (fire-and-forget)
  // A new async question can arrive before the terminal acknowledges the last one.
  const currentQuestion = storedQuestion(store.getSession(sid));
  if (currentQuestion?.id === storedQuestion(target)?.id && !(revising && currentQuestion && !currentQuestion.answered)) {
    try { noteReply(sid); } catch {}
  } else bus.emit('changed');
  return { ok: true, replacedDraft: !!replacedDraft, message, queued };
}

// Read-only with respect to the agent: reconcile a previous send, never paste or press any key.
route('GET', '/api/session/:id/input-receipt/:clientId', async (req, res, { id: sid, clientId }) => {
  if (!store.getSession(sid)) return json(res, 404, { error: 'no such session' });
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(clientId)) return json(res, 400, { error: 'invalid client message identity' });
  const result = await confirmDeferredReply(sid, clientId);
  json(res, 200, { accepted: !!result?.ok, queued: !!result?.queued, pending: !!result?.inputBlocked || pendingOperatorInputs.has(`${sid}|${clientId}`), message: result?.message || null });
});

route('POST', '/api/session/:id/input', async (req, res, { id: sid }) => {
  const before = store.getSession(sid);
  if (!before) return json(res, 404, { error: 'no such session' });
  const b = await readJson(req);
  if (b.client_message_id != null && (typeof b.client_message_id !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(b.client_message_id))) {
    return json(res, 400, { error: 'invalid client message identity' });
  }
  if (b.provider_retry != null && (!b.client_message_id || !readProviderIssue({ ...b.provider_retry, phase: 'blocked' })
      || !Number.isSafeInteger(b.provider_retry.reportId) || b.provider_retry.reportId <= 0)) {
    return json(res, 400, { error: 'invalid provider retry identity' });
  }
  const attachments = normalizeAttachmentMeta(b.attachments);
  const text = textWithAttachmentBlock(b.text, attachments);
  if (!text.trim()) return json(res, 400, { error: 'text required' });
  const r = await deliverReply(sid, text, {
    source: b.source || 'text',
    resumeStopped: !b.provider_retry && ['text', 'text+attachments', 'phone', 'phone+attachments', 'operator', 'voice'].includes(b.source || 'text'),
    attachments: attachments.length,
    replacePendingDraft: b.replace_pending === true,
    clientMessageId: b.client_message_id || null,
    providerRetry: b.provider_retry || null,
  });
  if (r.resumeFailed) return json(res, r.status, { error: r.error, code: r.code, resumeFailed: true });
  if (r.providerIssueChanged) return json(res, 409, { error: 'The session has moved on from this error. Story is refreshing; no extra message was sent.', reason: 'provider-issue-changed', inputBlocked: true });
  if (r.idempotencyConflict) return json(res, 409, { error: 'This send identity already belongs to a different message.', reason: 'idempotency-conflict', inputBlocked: true });
  if (r.stopped) return json(res, 409, { error: 'session has stopped — resume it to continue', stopped: true });
  if (r.inputBlocked) return json(res, 409, {
    error: r.reason === 'pi-terminal' ? 'Use Terminal for Pi commands, or return to an empty Pi editor to send text. Your draft was kept.' : operatorInputBlockMessage(r.reason),
    inputBlocked: true,
    busy: true, // compatibility for already-open pre-v0.3.306 clients; this is NOT session status
    reason: r.reason,
    pendingDraft: r.reason === 'pending-draft' ? r.pendingDraft : undefined,
  });
  if (r.missing) return json(res, 404, { error: 'no such session' });
  const after = store.getSession(sid);
  const resumed = after && (after.tmux !== before.tmux || ['exited', 'error', 'starting'].includes(before.status)) &&
    ['working', 'waiting'].includes(after.status) && sessionStatusPayload(after, { previousStatus: before.status, source: 'resume' });
  json(res, 200, { ok: true, message: r.message, duplicate: !!r.duplicate, ...(r.queued ? { queued: true } : {}), ...(resumed ? { resumed } : {}) });
});

route('POST', '/api/session/:id/answers', async (req, res, { id: sid }) => {
  if (!store.getSession(sid)) return json(res, 404, { error: 'no such session' });
  const b = await readJson(req);
  const rawAnswers = Array.isArray(b.answers) ? b.answers : [];
  if (!rawAnswers.length || rawAnswers.length > 8) return json(res, 400, { error: 'Invalid answer count.' });
  const prompt = storedQuestion(store.getSession(sid));
  const requestedId = rawAnswers.find(answer => answer?.ask_id)?.ask_id;
  // One per-call idempotency key for the whole asynchronous reply. Blocking
  // terminal menus below still require separate keystrokes.
  if (requestedId || (prompt?.mode === 'async' && !prompt.answered)) {
    const text = prompt?.mode === 'async' && asyncAnswerText(prompt, rawAnswers);
    if (!text) return json(res, 409, { error: 'Check all answers against the current questions. Nothing was sent.' });
    const clientMessageId = `question-${prompt.id}`.slice(0, 128);
    const receipt = { text, clientMessageId, replyAnswers: questionAnswers(prompt.questions, text) };
    if (prompt.answered) {
      const prior = store.inputReceipt(sid, clientMessageId);
      if (prior?.text === text) return json(res, 200, { ok: true, ...receipt, duplicate: true,
        queued: prior.delivery_state === 'queued', message: { id: prior.id, ts: prior.ts } });
      return json(res, 409, { error: 'This question was already handled. Refresh to see the latest reply.' });
    }
    const result = await deliverReply(sid, text, { source: 'text', clientMessageId, questionCall: prompt.id });
    if (!result.ok) return json(res, result.missing ? 404 : 409, {
      error: result.stopped ? 'Resume this session before replying.' : result.idempotencyConflict || result.questionChanged
        ? 'This question changed or another reply is in progress. Refresh before retrying.'
        : 'Delivery was not confirmed. Your answers are kept.', reason: result.reason, inputBlocked: result.inputBlocked });
    return json(res, 200, { ok: true, ...receipt, message: result.message, queued: !!result.queued, duplicate: !!result.duplicate });
  }
  const answers = rawAnswers.map((answer) => {
    const question = String(answer?.question || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    const values = (Array.isArray(answer?.values) ? answer.values : []).slice(0, 8).map((value) => ({
      key: String(value?.key || '').trim().slice(0, 120),
      label: String(value?.label || '').trim().slice(0, 300),
    })).filter((value) => value.key || value.label);
    return { question, values };
  }).filter((answer) => answer.values.length);
  if (!answers.length || answers.length !== rawAnswers.length) return json(res, 400, { error: 'every question needs at least one selected option' });
  const segments = answers.map((answer) => answer.values.map((value) => value.key || value.label).join(', '));
  const text = answers.map((answer, index) => {
    const labels = answer.values.map((value) => value.label || value.key).join(', ');
    return answer.question ? `${answer.question}: ${labels}` : `Choice ${index + 1}: ${labels}`;
  }).join('\n');
  const r = await deliverReply(sid, text, { source: 'text', segments });
  if (r.stopped) return json(res, 409, { error: 'session has stopped — resume it to continue', stopped: true });
  if (r.inputBlocked) return json(res, 409, {
    error: 'The agent input did not accept these selections. They were not dismissed.',
    inputBlocked: true,
    busy: true, // compatibility for already-open clients
    reason: r.reason,
  });
  if (r.missing) return json(res, 404, { error: 'no such session' });
  json(res, 200, { ok: true });
});

// Ask TTL sweep (attention governor): archive pending asks nobody answered within the TTL. Runs at
// boot + hourly; 'expired' status keeps them queryable on /decisions without polluting live queues.
import { askTtlMs } from './agents/supervisor/engagement.js';
function sweepStaleAsks() {
  const n = store.expireStaleAsks(askTtlMs());
  if (n) console.log(`[aios] expired ${n} stale pending ask(s) past the TTL`);
}
setTimeout(sweepStaleAsks, 30_000);
setInterval(sweepStaleAsks, 3600_000).unref?.();

// Per-project CONTEXT.md (shared vocabulary). Injected into launches only when the contextInject flag
// AND the per-project `enabled` toggle are on (see startPane). Generation uses a cheap non-claude model.
route('GET', '/api/project/:id/context', (req, res, { id: pid }) => {
  const p = store.getProject(pid);
  if (!p) return json(res, 404, { error: 'no such project' });
  json(res, 200, { ok: true, context: getContext(pid), injectEnabled: flagOn('contextInject') });
});
route('POST', '/api/project/:id/context', async (req, res, { id: pid }) => {
  const p = store.getProject(pid);
  if (!p) return json(res, 404, { error: 'no such project' });
  const b = await readJson(req).catch(() => ({}));
  const patch = {};
  if (typeof b.doc === 'string') {
    patch.doc = b.doc; patch.source = 'manual';
  }
  if ('enabled' in b) patch.enabled = !!b.enabled;
  try { json(res, 200, { ok: true, context: saveContextEdit(pid, patch, b.expectedDoc) }); }
  catch (e) { json(res, e.status || 500, { error: e.message }); }
});
route('POST', '/api/project/:id/context/generate', async (req, res, { id: pid }) => {
  const p = store.getProject(pid);
  if (!p) return json(res, 404, { error: 'no such project' });
  try {
    const b = await readJson(req);
    json(res, 200, { ok: true, context: await generateContext(p, { preview: b.preview === true, expectedDoc: b.expectedDoc }) });
  } catch (e) {
    json(res, e.status || 502, { error: 'generate failed: ' + (e?.message || e) });
  }
});

// Pre-flight sharpened spec for a session (#3). Stable shape incl. status so the operator can tell
// success vs skipped/timeout/error vs none.
route('GET', '/api/session/:id/preflight', (req, res, { id: sid }) => {
  const pf = getPreflight(sid);
  json(res, 200, pf ? { ok: true, ...pf } : { ok: true, status: 'none', sessionId: sid });
});

// Per-project wiki (#4 Phase 1). Read + search + on-demand rebuild. Pages are synthesized from the
// project's CONTEXT.md + session history + repo by a cheap non-claude model.
route('GET', '/api/project/:id/wiki', (req, res, { id: pid }) => {
  const p = store.getProject(pid);
  if (!p) return json(res, 404, { error: 'no such project' });
  const u = new URL(req.url, 'http://x');
  const q = u.searchParams.get('q');
  const path = u.searchParams.get('path');
  if (path) { const pg = readWiki(pid, path); return json(res, pg ? 200 : 404, pg ? { ok: true, page: pg } : { error: 'no such page' }); }
  if (q) return json(res, 200, { ok: true, results: searchWiki(pid, q) });
  json(res, 200, { ok: true, pages: listWiki(pid) });
});
route('GET', '/api/project/:id/wiki/raw', (req, res, { id: pid }) => {
  const p = store.getProject(pid);
  if (!p) return json(res, 404, { error: 'no such project' });
  const u = new URL(req.url, 'http://x');
  const path = u.searchParams.get('path') || '';
  const pg = path ? readWiki(pid, path) : null;
  if (!pg) return json(res, 404, { error: 'no such page' });
  const download = u.searchParams.get('download') === '1';
  const file = wikiDownloadName(path);
  res.writeHead(200, {
    'content-type': 'text/markdown; charset=utf-8',
    'cache-control': 'private, max-age=300',
    'content-disposition': fileDisposition(file, { download }),
  });
  res.end(String(pg.content || ''));
});
route('POST', '/api/project/:id/wiki/rebuild', async (req, res, { id: pid }) => {
  const p = store.getProject(pid);
  if (!p) return json(res, 404, { error: 'no such project' });
  try { json(res, 200, { ok: true, ...(await rebuildWiki(p)) }); }
  catch (e) { json(res, 502, { error: 'rebuild failed: ' + (e?.message || e) }); }
});

// Per-project helper enables + models (context-inject / preflight / wiki-MCP) — the panel's on/off + config.
// Is a project's checkout the running Supercalm one? Only that project can use the autonomous deploy
// pipeline today (it bin/deploys + health-verifies THIS service). Keeps the auto_publish toggle honest
// instead of a checkbox that silently does nothing (the 'auto_publish on share/proxy' surprise).
const _selfDeployable = (projPath) => { if (!projPath) return false; try { return realpathSync(projPath) === realpathSync(ROOT); } catch { return projPath === ROOT; } };
// Live sessions on this project NOT isolated (null worktree) despite isolation being on — they share the
// one checkout and can clobber each other's tree/branch (the false-safety gap behind the wrong-tree deploy).
function isolationGap(pid) {
  if (!helperEnabled(pid, 'isolation')) return 0;
  try { return store.listLiveSessions().filter((s) => s.project_id === pid && !s.worktree_path).length; } catch { return 0; }
}
route('GET', '/api/project/:id/helpers', (req, res, { id: pid }) => {
  const p = store.getProject(pid);
  if (!p) return json(res, 404, { error: 'no such project' });
  json(res, 200, { ok: true, helpers: getHelpers(pid), deployable: _selfDeployable(p.path), isolation_gap: isolationGap(pid), models: listProxyModels({ includeImages: false, liveOnly: true }) });
});
route('POST', '/api/project/:id/helpers', async (req, res, { id: pid }) => {
  const p = store.getProject(pid);
  if (!p) return json(res, 404, { error: 'no such project' });
  const b = await readJson(req).catch(() => ({}));
  // Honesty gate: autonomous deploy only works for Supercalm's own self-deploy today. Refuse enabling it
  // elsewhere instead of storing a flag the pipeline will always skip. Gate/isolation/monitor still work.
  if ((b.auto_publish || b.autoPublish) && !_selfDeployable(p.path)) {
    return json(res, 400, { error: "auto_publish only self-deploys AIOS. For this project's own reviewed workflow, configure auto_release, source_dir, source_branch and release_scripts at /api/project/" + pid + "/release. The existing session can then run that command without another routine confirmation." });
  }
  json(res, 200, { ok: true, helpers: setHelpers(pid, b), deployable: _selfDeployable(p.path), isolation_gap: isolationGap(pid) });
});

function noteTerminalActivity(sid) {
  const entry = reg.get(sid);
  // One durable receipt per restored episode, not an event for every keystroke. Never store raw keys
  // (which may be secrets); this only prevents recovery repair from rewinding a real operator action.
  if (entry?.restoredWaitingSince) {
    store.addEvent(sid, 'terminal-input', { after_restore: true });
    delete entry.restoredWaitingSince;
  }
  store.updateSession(sid, { last_activity: now() });
}

route('POST', '/api/session/:id/key', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const b = await readJson(req);
  if (!b.key) return json(res, 400, { error: 'key required' });
  await sendKey(s.tmux, b.key, { operator: true });
  noteTerminalActivity(sid);
  json(res, 200, { ok: true });
});

// Raw keystrokes from the interactive terminal (web/session.js term.onData). Like /input, tell the
// client to resume if the pane is gone (409 stopped) so the UI can offer Resume rather than erroring.
route('POST', '/api/session/:id/type', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const b = await readJson(req);
  const data = typeof b.data === 'string' ? b.data : '';
  if (!data) return json(res, 400, { error: 'data required' });
  const presence = await sessionLiveness.probe(s.tmux);
  if (presence === 'unknown') return json(res, 503, { error: sessionHealthError().message, retry: true });
  if (presence === 'missing') {
    if (s.status !== 'exited') {
      const updated = store.updateSession(sid, {
        status: 'exited', runtime_status: 'exited', runtime_boot_id: BOOT_ID,
        runtime_heartbeat_at: now(), status_reason: 'missing-pane-on-type', ended_at: now(),
      });
      emitSessionStatus(updated, { previousStatus: s.status, source: 'stopped-type' });
      bus.emit('changed');
    }
    return json(res, 409, { error: 'session has stopped — resume it to continue', stopped: true });
  }
  await sendRaw(s.tmux, data);
  markTyping(sid); // live terminal keystrokes are operator presence too -> hold supervisor auto-sends
  noteTerminalActivity(sid);
  json(res, 200, { ok: true });
});

// Operator-presence heartbeat. The composer pings this while you're mid-reply (and live terminal typing
// marks it via /type) so the autonomous supervisor defers its auto-sends instead of racing your message.
// Pure presence (TTL'd in operator_presence.js) -- no tmux, safe even on a stopped pane; cheap + fire-and-
// forget from the client. 404 only if the session id is unknown.
route('POST', '/api/session/:id/typing', async (req, res, { id: sid }) => {
  if (!store.getSession(sid)) return json(res, 404, { error: 'no such session' });
  markTyping(sid);
  json(res, 200, { ok: true });
});

route('POST', '/api/session/:id/resize', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const b = await readJson(req);
  // Clamp cols against the client's own viewport: a real terminal cell is never <4 CSS px wide, so a
  // 400px phone can hold ~100 cols, not 354. A glitched measurement (font still loading -> tiny cell
  // width -> huge colsCapacity) would otherwise set the pane absurdly wide and garble the TUI. This is
  // defence-in-depth alongside the narrowest-wins arbitration in resizeCandidate().
  const vw = Number(b.viewport?.width) || 0;
  const maxCols = vw ? Math.max(20, Math.floor(vw / 4)) : 500;
  const cols = Math.max(20, Math.min(500, maxCols, parseInt(b.cols, 10) || 0));
  const rows = Math.max(5, Math.min(200, parseInt(b.rows, 10) || 0));
  const t = now();
  const clientId = resizeClientId(req, b.clientId);
  const headless = boolParam(b.headless) || /\bHeadlessChrome\//.test(req.headers['user-agent'] || '');
  const visible = b.visible !== false && !boolParam(b.hidden);
  const focused = boolParam(b.focused);
  const interactive = boolParam(b.interactive);
  const clients = resizeClientPool(sid);
  const prev = clients.get(clientId);
  clients.set(clientId, {
    clientId,
    cols,
    rows,
    visible,
    focused,
    headless,
    ts: t,
    interactiveUntil: interactive ? t + RESIZE_INTERACTIVE_MS : Math.max(prev?.interactiveUntil || 0, 0),
  });
  while (clients.size > RESIZE_MAX_CLIENTS) {
    const oldest = [...clients.entries()].sort((a, b) => a[1].ts - b[1].ts)[0];
    if (!oldest) break;
    clients.delete(oldest[0]);
  }
  // Apply the shared (narrowest-fits-all) size whenever it CHANGES — not only when the posting client
  // is the "owner". A newly-joined narrow viewer must be able to shrink the pane immediately so it stops
  // seeing over-wide wrapped content; waiting for the wide owner's next post left the narrow client
  // garbled for up to a full TTL. The per-session cache keeps this idempotent (no redundant tmux calls).
  const chosen = resizeCandidate(sid, t);
  let applied = false;
  if (chosen && chosen.cols && chosen.rows) {
    const dims = `${chosen.cols}x${chosen.rows}`;
    if (resizeApplied.get(sid) !== dims) {
      await tmuxOk('resize-window', '-t', s.tmux, '-x', String(chosen.cols), '-y', String(chosen.rows));
      resizeApplied.set(sid, dims);
      applied = true;
    }
  }
  json(res, 200, {
    ok: true,
    applied,
    cols: chosen?.cols || cols,
    rows: chosen?.rows || rows,
    owner: chosen?.clientId || null,
  });
});

route('POST', '/api/session/:id/stop', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  stopIntents.set(sid, Symbol());
  agentChanges.cancel(sid,true);
  const pending = pendingLaunches.get(sid);
  if (pending) pending.cancelled = true;
  // Persist intent BEFORE touching the process. If the host dies during the stop sequence, the next
  // boot sees an explicit operator stop and must not mistake it for a recoverable crash.
  store.updateSession(sid, {
    desired_status: 'exited',
    runtime_status: s.status === 'exited' ? 'exited' : 'stopping',
    runtime_boot_id: BOOT_ID,
    runtime_heartbeat_at: now(),
    status_reason: 'operator-stop',
    recovery_attempts: 0,
  });
  // A manual Stop is the operator taking over: disable the Supervisor auto-pilot first so it can't
  // relaunch/re-nudge the agent after we halt it. Stays off until re-enabled from the Supervisor tab.
  let supervisorDisabled = false;
  const sup = store.getGrant(sid, 'supervisor');
  if (sup?.enabled) {
    store.upsertGrant(sid, 'supervisor', { enabled: false });
    store.addEvent(sid, 'supervisor-paused', { reason: 'operator-stop' });
    supervisorDisabled = true;
  }
  // "Stop" PARKS the session (not just a Ctrl-C, which was a no-op on an already-idle agent): interrupt
  // anything in flight, then free the tmux pane and mark it exited. The session stays fully RESUMABLE —
  // Resume relaunches claude `--continue` / codex `resume` with the conversation intact — so this is the
  // operator's "stop it now, I'll bring it back later" without the finality of Kill.
  if (s.status !== 'exited') {
    if (!s.tmux.startsWith('pending-')) {
      await sendKey(s.tmux, 'ctrl-c').catch(() => {});
      await tmuxOk('kill-session', '-t', s.tmux);
    }
    const entry = reg.get(sid);
    if (entry) markExited(entry, null, { reason: 'operator-stop' });
    else {
      const updated = store.updateSession(sid, {
        status: 'exited', desired_status: 'exited', runtime_status: 'exited',
        runtime_boot_id: BOOT_ID, runtime_heartbeat_at: now(), status_reason: 'operator-stop',
        question: null, ended_at: now(), last_activity: now(),
      });
      emitSessionStatus(updated, { previousStatus: s.status, source: 'stop' });
    }
  }
  store.addEvent(sid, 'stop', { parked: true });
  scheduleTemporaryProjectCleanup(s.project_id);
  scheduleSessionStorageCleanup(sid);
  bus.emit('changed');
  json(res, 200, {
    ok: true,
    supervisorDisabled,
    parked: true,
    resumable: true,
    session: decorate(store.getSession(sid)),
  });
});

export async function killSession(sid) {
  assertExecutionAvailable(sid);
  if (nodeForSession(sid)) return executionRequest(sid, '/kill', { method: 'POST', body: {} }).then(result => result.session);
  const s = store.getSession(sid);
  if (!s) return null;
  stopIntents.set(sid, Symbol());
  agentChanges.cancel(sid,true);
  const pending = pendingLaunches.get(sid);
  if (pending) pending.cancelled = true;
  // Kill is also expected lifecycle intent. Commit it before the process signal for crash consistency.
  store.updateSession(sid, {
    desired_status: 'exited',
    runtime_status: s.status === 'exited' ? 'exited' : 'stopping',
    runtime_boot_id: BOOT_ID,
    runtime_heartbeat_at: now(),
    status_reason: 'operator-kill',
    recovery_attempts: 0,
  });
  store.addEvent(sid, 'kill', { manual: true });
  if (!s.tmux.startsWith('pending-')) await tmuxOk('kill-session', '-t', s.tmux);
  const entry = reg.get(sid);
  if (entry) markExited(entry, null, { reason: 'operator-kill' });
  else {
    const updated = store.updateSession(sid, {
      status: 'exited', desired_status: 'exited', runtime_status: 'exited',
      runtime_boot_id: BOOT_ID, runtime_heartbeat_at: now(), status_reason: 'operator-kill',
      question: null, ended_at: now(), last_activity: now(),
    });
    emitSessionStatus(updated, { previousStatus: s.status, source: 'kill' });
  }
  scheduleTemporaryProjectCleanup(s.project_id);
  scheduleSessionStorageCleanup(sid);
  return store.getSession(sid);
}

route('POST', '/api/session/:id/kill', async (req, res, { id: sid }) => {
  const killed = await killSession(sid);
  if (!killed) return json(res, 404, { error: 'no such session' });
  json(res, 200, { ok: true, session: decorate(killed) });
});

export async function resumeForOperator(sid) {
  const intent = stopIntent(sid);
  // Finish a model/effort selection submitted immediately before Resume or Send.
  await serializeAgentInput('settings:' + sid, () => {});
  const source = store.getSession(sid);
  if (!source) throw Object.assign(Error('No such session'), { status: 404 });
  assertExecutionAvailable(sid);
  if (nodeForSession(source)) return executionRequest(source, '/resume', { method: 'POST', body: {}, timeout: 60000 });
  if (source.status === 'starting' || pendingLaunches.has(sid)) return source;
  return resume(sid, { [operatorResume]: { tmux: source.tmux, intent } });
}

route('POST', '/api/session/:id/resume', async (req, res, { id: sid }) => {
  try {
    json(res, 200, decorate(await resumeForOperator(sid)));
  } catch (error) {
    json(res, error.status || 400, { error: String(error.message || error), code: error.code });
  }
});

// A local, nonce-bound controller may restart owners whose cwd/native log is being relocated.
// This is deliberately not /stop: preserve durable intent, last_activity, question and dismissals.
function authorizedStorageMaintenance(req, sid) {
  const address = req.socket.remoteAddress;
  const pending = storageMaintenanceFor(sid);
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)
      || !pending?.token || req.headers['x-aios-maintenance-token'] !== pending.token) {
    throw Object.assign(Error('A local storage maintenance controller is required'), { status: 403 });
  }
  const session = store.getSession(sid);
  if (!session || !['working', 'waiting'].includes(session.desired_status)
      || /^operator-/.test(session.status_reason || '')) {
    throw Object.assign(Error('Newer operator intent cancelled maintenance recovery'), { status: 409 });
  }
  return { pending, session };
}

route('POST', '/api/session/:id/storage-pause', async (req, res, { id: sid }) => {
  try {
    const { pending, session } = authorizedStorageMaintenance(req, sid);
    if (pending.tmux !== session.tmux || !['frozen', 'parking', 'parked'].includes(pending.phase)) throw Object.assign(Error('Maintenance identity changed'), { status: 409 });
    if (session.tool === 'codex') {
      const uuid = session.codex_uuid || pending.codex_uuid;
      if (!uuid || (session.codex_uuid && pending.codex_uuid && session.codex_uuid !== pending.codex_uuid)
          || !pickRolloutByUuid(await codexRolloutFiles(continuationCodexSessions(sid)), uuid)) throw Error('Exact Codex history must be verified before pausing');
      if (!session.codex_uuid) store.updateSession(sid, { codex_uuid: uuid });
    } else if (session.tool === 'claude') {
      if (!claudeResumeId(session.claude_transcript) || !await findClaudeLog(null, session)) throw Error('Exact Claude history must be verified before pausing');
    } else throw Error('This tool has no exact native conversation recovery contract');
    // The terminal snapshot is captured before freezing. Archive a visible unsent
    // draft into the existing input history; never submit it during maintenance.
    if (pending.screenBackup) {
      const draft = pendingComposerDraft(await readFile(pending.screenBackup, 'utf8'), { requireFooter: true, maxLines: 200 });
      if (draft?.text && !/^\[Pasted text\b/i.test(draft.text)) {
        store.addEvent(sid, 'composer-draft-archived', { text: draft.text, displaced_by: 'storage-maintenance' });
      }
    }
    const entry = reg.get(sid); if (entry) entry.relaunching = true;
    if (!await tmuxOk('kill-session', '-t', session.tmux) && await sessionLiveness.probe(session.tmux) !== 'missing') {
      throw sessionHealthError();
    }
    store.addEvent(sid, 'storage-maintenance-pause', { native: session.codex_uuid || pending.codex_uuid || claudeResumeId(session.claude_transcript), activity_preserved: true });
    json(res, 200, { ok: true, id: sid, history_preserved: true });
  } catch (error) { json(res, error.status || 409, { error: error.message }); }
});

route('POST', '/api/session/:id/storage-resume', async (req, res, { id: sid }) => {
  try {
    const { pending, session } = authorizedStorageMaintenance(req, sid);
    if (!['parking', 'parked', 'resuming'].includes(pending.phase)) throw Object.assign(Error('The storage controller has not completed cutover'), { status: 409 });
    // Repeated readiness checks must not restart the new pane or adopt it as work.
    const resumed = session.tmux !== pending.tmux && session.status_reason === 'storage-maintenance'
      && await sessionLiveness.probe(session.tmux) === 'alive' ? session
      : await resume(sid, { maintenanceToken: pending.token, recoveryReason: 'storage-maintenance', preserveStatus: session.desired_status });
    const inputReady = await waitForAgentInput(resumed.tmux);
    // A pre-existing native lock/model choice is not permission to fork a conversation
    // or change models during a storage move. Restore that exact gate honestly.
    const restoredGate = !inputReady && pending.originalInputGate
      && storageRecoveryGate(await tmux('capture-pane', '-p', '-t', resumed.tmux)) === pending.originalInputGate
      ? pending.originalInputGate : null;
    json(res, 200, { ok: true, id: sid, tmux: resumed.tmux, status: resumed.status, input_ready: inputReady, restored_existing_gate: restoredGate });
  } catch (error) { json(res, error.status || 409, { error: error.message, code: error.code }); }
});

async function identifyCodexPane(tmuxName) {
  const key=(await tmux('display-message','-p','-t',tmuxName,'#{pane_id}|#{pane_pid}|#{session_created}|#{pane_current_command}')).trim();
  const match=/^(%\d+)\|\d+\|\d+\|codex(?:-[\w.-]+)?$/i.exec(key);
  return match && {key,target:match[1]};
}

// Settings outside the model queue (permissions, provider, /fast) must
// never interrupt a turn or consume a draft. Recheck just before replacement.
function withIdleCodex(s, action) {
  return serializeAgentInput(s.tmux, async () => {
    assertExecutionAvailable(s.id);
    if (remoteSession(s)) throw Object.assign(Error('Use the terminal on the execution device.'),{status:409});
    const stamp = terminalInputRevisions.get(s.tmux);
    const original = await identifyCodexPane(s.tmux);
    const guard = async () => {
      const pane = await identifyCodexPane(s.tmux);
      if (!pane || pane.key !== original?.key || !settingsFrame(await tmux('capture-pane','-p','-J','-t',pane.target)).ready ||
          stamp !== terminalInputRevisions.get(s.tmux) || store.getSession(s.id)?.tmux !== s.tmux)
        throw Object.assign(Error('Wait for Codex to finish and leave the terminal input empty before changing this setting.'),{status:409});
    };
    await guard();
    return action(guard);
  });
}

const nativeSettings = createCodexSettingsQueue({db:store.db,session:store.getSession,
  identify:identifyCodexPane,
  screen:p=>tmux('capture-pane','-p','-J','-t',p), type:(p,text)=>tmux('send-keys','-t',p,'-l','--',text),
  enter:p=>tmux('send-keys','-t',p,'Enter'), revision:name=>terminalInputRevisions.get(name)||0,
  available:s=>{
    const current=store.getSession(s.id);
    return current?.tmux===s.tmux && current.tool==='codex' && !remoteSession(current) && !current.execution_dormant
      && isNativeModel('codex',current.model || TOOLS.codex.model)
      && ['working','waiting'].includes(current.desired_status) && !pendingResumes.has(s.id) && !storageMaintenanceFor(s.id);
  },
  commit:(sid,patch)=>{
    const old=store.getSession(sid);
    if (old.model!==patch.model || old.effort!==patch.effort) {
      store.updateSession(sid,patch); store.addEvent(sid,'settings',patch);
    }
    const entry=reg.get(sid); if (entry) entry.nativeSettings=patch;
  }, changed:()=>bus.emit('changed')});
async function changeScreen(s) {
  return s.tool==='claude'
    ? normalizeClaudeInputScreen(await tmux('capture-pane','-p','-J','-e','-t',s.tmux))
    : (await tmux('capture-pane','-p','-J','-t',s.tmux)).trimEnd();
}
async function changeBoundary(s, immediate) {
  const question=storedQuestion(s);
  if (question && !question.answered) return 'Answer the pending question first.';
  const cmd=await paneCmd(s.tmux);
  if (!cmd || SHELLS.has(cmd)) throw Error('The original agent is unavailable. Resume it before switching.');
  const screen=await changeScreen(s);
  const frame=s.tool==='claude' ? claudeTerminalFrame(screen) : null;
  if (pendingComposerDraft(screen,{requireFooter:true})) return 'Send or clear the terminal draft first.';
  if (terminalQuestionPrompt(screen) || codexInputOverlay(screen) || trustConfirmKeys(screen) || askMenuTypeDigit(screen))
    return 'Resolve the open terminal prompt first.';
  const tail=screen.trimEnd().split('\n').slice(-12).join('\n');
  if (/\b[1-9]\d* background terminals? running/i.test(tail) ||
    frame && claudeHasBackgroundWork(claudeBackgroundWork(getClaudeLifecycle(s.id)),frame))
    return 'Finish native background work before switching.';
  const working=frame?.processing || /(?:esc|ctrl-c) to interrupt|tab to queue/i.test(tail);
  if (working && immediate) return null;
  if (working || s.status==='working' && !immediate) return 'Waiting for this turn to finish.';
  if (!agentInputReady(screen) || (s.tool==='codex' && settingsFrame(screen).reason==='draft') || (s.tool==='claude' && !frame))
    return 'Waiting for an empty terminal prompt.';
  if (s.tool==='codex' && s.codex_uuid) {
    const home=continuationNativeEnv(s.id,'codex').CODEX_HOME || process.env.CODEX_HOME || join(homedir(),'.codex');
    try {
      const turn=latestCodexRootTurn(home,s.codex_uuid);
      if (turn && !turn.completed_at && /running|active|in.progress/i.test(turn.status)) return 'Waiting for the active Codex turn.';
    } catch {} // Older CLI versions only expose terminal activity.
  }
  return null;
}

async function verifyAgentChange(s,last) {
  const project=store.getProject(s.project_id), local=localResume(s.id);
  const cwd=s.worktree_path || project?.path;
  if (!s.worktree_path && (s.execution_checkout || store.db.prepare("SELECT 1 FROM events WHERE session_id=? AND type='isolation-required'").get(s.id)))
    throw Error('This session requires its original isolated checkout.');
  const manifest=await agentManifest(s);
  if (!cwd || !existsSync(cwd) || local?.workspace && local.workspace.cwd!==cwd ||
      manifest?.worktree_path && !s.worktree_path || !local?.workspace && manifest?.cwd && !sameStoragePath(manifest.cwd,cwd))
    throw Error('The original workspace is unavailable.');
  if (s.execution_checkout) await assertExecutionSessionCheckout(s,{importedFiles:local?.workspace?.basis==='imported files'});
  if (s.worktree_path && store.db.prepare('SELECT 1 FROM sessions WHERE id<>? AND worktree_path=? AND execution_dormant=0').get(s.id,cwd))
    throw Error('Another session owns this checkout.');
  const branch=s.branch && (await gitOut(cwd,['symbolic-ref','--short','HEAD'])).text;
  const checked=local?.workspace && !s.agent_since ? {...s,worktree_path:local.original.worktree_path} : s;
  const verdict=verifyResume(manifest,checked,{branch});
  if (!verdict.ok || s.branch && branch!==s.branch || verdict.restore.autonomy) throw Error('Workspace, branch or permissions changed. Check the original launch settings.');
  async function exact(row) {
    const id=nativeBinding(row);
    if (!id || !exclusiveBinding(store.db,{...row,id:s.id})) throw Error('Waiting for a verified native conversation. Send a message first.');
    const file=row.tool==='claude' ? await findClaudeLog(null,{...row,id:s.id}) :
      pickRolloutByUuid(await codexRolloutFiles(continuationCodexSessions(s.id)),id);
    if (!file) throw Error('Native history is unavailable. The current agent was kept.');
    await assertNativeIdentity(file,row.tool,id);
    return file;
  }
  if (last) await exact(last);
  return {cwd,file:await exact(s)};
}

const agentChanges=createAgentChanges({
  check(s) {
    assertExecutionAvailable(s.id);
    assertStorageSessionAvailable(s.id);
    assertSessionNotCleaning(s.id);
    if (pendingResumes.has(s.id) || pendingLaunches.has(s.id) || nativeSettings.get(s.id))
      throw Error('Finish the pending launch or settings change first.');
    if (isStudioSession(s.id)) throw Error('This parallel run requires its original native conversation.');
  },
  settings(s,b,last) {
    const tool=TOOLS[b.tool];
    if (b.model && b.model!==tool.model && !tool.models.some(m=>m.id===b.model))
      throw Error('Choose an available model for this agent.');
    const settings=launchSettings({model:b.model,autonomy:s.autonomy || 'ask',effort:b.effort,fastMode:b.fastMode},b.tool,last);
    if (b.effort && settings.effort!==b.effort) throw Error('Choose a supported reasoning level.');
    return settings;
  },
  boundary:changeBoundary, verify:verifyAgentChange,
  async exclusive(s,run) {
    const entry=reg.get(s.id);
    if (entry) entry.relaunching=true;
    try {
      return await serializeAgentInput('settings:'+s.id,()=>serializeAgentInput(s.tmux,()=>withSessionArchiveLock(s.id,run)));
    } finally { if (entry && reg.get(s.id)===entry) entry.relaunching=false; }
  },
  async story(sid) { return (await import('./story_api.js')).storyFor(sid,{rounds:3}); },
  async stage(s,r,last,cwd,prompt,guard) {
    assertDiskHeadroom(cwd);
    assertResourceHeadroom(await sampleHostResources());
    const viaProxy=r.tool==='codex' && (EXECUTION_NODE!=='local' || isContinuation(s.id) || !!(last?.codex_via_proxy ?? s.codex_via_proxy));
    const nativeId=last ? nativeBinding(last) : r.tool==='claude' ? r.marker : null;
    const home=continuationNativeEnv(s.id,'claude').CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || join(homedir(),'.claude');
    const target={tool:r.tool,tmux:r.pane,model:r.settings.model,effort:r.settings.effort,fast_mode:Number(r.settings.fastMode),
      orchestration:r.settings.orchestration,codex_via_proxy:Number(viaProxy),codex_uuid:r.tool==='codex'?nativeId:null,
      claude_transcript:r.tool==='claude' ? last?.claude_transcript || join(home,'projects',claudeSlug(cwd),nativeId+'.jsonl') : null};
    await startPane({sid:s.id,project:store.getProject(s.project_id),tool:r.tool,task:null,...r.settings,
      resume:!!last,resumeId:nativeId,viaProxy,cwd,paneName:r.pane,local:localResume(s.id),appendLog:true,handoff:prompt});
    await waitForAgentStartup({target,cwd,autonomy:s.autonomy,guard,tmux,readScreen:()=>changeScreen(target)});
    guard();
    await this.ready(target);
    return target;
  },
  async ready(target) {
    const cmd=await paneCmd(target.tmux);
    const screen=await changeScreen(target);
    if (!cmd || SHELLS.has(cmd) || !agentInputReady(screen) || terminalQuestionPrompt(screen) || trustConfirmKeys(screen)
      || pendingComposerDraft(screen,{requireFooter:true}) || /esc to interrupt|not logged in|please sign in/i.test(screen.split('\n').slice(-14).join('\n'))
      || (target.tool==='claude' ? !claudeTerminalFrame(screen) : !/^\s*›/m.test(screen)))
      throw Error('New terminal is not ready for input. Original agent kept.');
  },
  async interrupt(s,guard) {
    const blocked=await changeBoundary(s,true);
    if (blocked) throw Error(blocked);
    guard();
    const screen=await changeScreen(s);
    if (!/esc to interrupt/i.test(screen.trimEnd().split('\n').slice(-12).join('\n'))) throw Error('No interruptible turn found.');
    guard();
    await tmux('send-keys','-t',s.tmux,'Escape');
    for (let i=0;i<30;i++) {
      await sleep(250);
      if (!await changeBoundary({...guard(),status:'waiting'},false)) return;
    }
    throw Error('The original agent has not finished stopping.');
  },
  publish(s,updated) {
    const old=reg.get(s.id);
    if (old) { old.tailRetired=true; stopTerminalTail(old); }
    reg.delete(s.id);
    clearClaudeLifecycle(s.id);
    clearHookState(s.id);
    const entry=register(updated);
    if (old) entry.subscribers=old.subscribers;
    entry.resumedUntil=now()+LAUNCH_GRACE_MS;
    entry.authGraceUntil=now()+AUTH_GRACE_MS;
    watchTerminalTail(entry);
    emitSessionStatus(updated,{previousStatus:s.status,source:'agent-changed'});
    bus.emit('changed');
    bus.emit('event',{type:'resume',session:s.id});
    if (updated.tool==='codex' && !updated.codex_uuid) captureCodexUuid(s.id,new Set());
  },
  async retire(name) {
    if (!await tmuxOk('kill-session','-t','='+name) && await sessionLiveness.probe(name)!=='missing')
      throw Error('Could not retire the inactive terminal.');
  }
});
route('GET','/api/session/:id/agent-change',(_req,res,{id})=>{
  if (!store.getSession(id)) return json(res,404,{error:'Session unavailable'});
  json(res,200,agentChanges.status(id));
});
route('POST','/api/session/:id/agent-change',async(req,res,{id})=>{
  try { json(res,202,agentChanges.request(id,await readJson(req))); }
  catch(error) { json(res,error.status || 409,{error:error.message}); }
});
route('GET','/api/session/:id/agent-history',(_req,res,{id},url)=>{
  if (!store.getSession(id)) return json(res,404,{error:'Session unavailable'});
  json(res,200,{messages:historyMatches(id,url.searchParams.get('q'))});
});

function settingsResponse(s) {
  const observed = ['working','waiting'].includes(s.status) && reg.get(s.id)?.nativeSettings;
  return {...decorate(observed ? {...s,...observed} : s), native_settings:nativeSettings.get(s.id)};
}

route('POST', '/api/session/:id/settings', (req,res,{id:sid}) =>
  serializeAgentInput('settings:'+sid,()=>changeSessionSettings(req,res,sid)));
async function changeSessionSettings(req, res, sid) {
  if (agentChanges.active(sid)) return json(res,409,{error:'Agent change in progress.'});
  try { assertStorageSessionAvailable(sid); } catch (error) { return json(res, error.status, { error: error.message, code: error.code }); }
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  const T = TOOLS[s.tool];
  if (!T) return json(res, 400, { error: 'unknown tool' });
  const b = await readJson(req);
  if (s.tool === 'pi') {
    try { validatePi({ ...s, ...b }); } catch (error) { return json(res, 400, { error: error.message }); }
    return json(res, 409, { error: 'Use Pi’s own terminal to change settings. The current session was not restarted.' });
  }
  if (b.cancelPending === true) {
    await nativeSettings.cancel(s);
    return json(res,200,{...settingsResponse(s),applied:'none'});
  }
  if (b.reopenInstalled === true) {
    if (s.tool !== 'codex' || s.codex_via_proxy || remoteSession(s)) return json(res,409,{error:'Reopen from the native Codex session on its execution device.'});
    try {
      const updated = await nativeSettings.reopen(s,b,async (target,guard)=>{
        if (EXECUTION_NODE !== 'local' || isContinuation(sid)) throw Error('This session would change transport on restart. Its original terminal was kept.');
        const originalCwd=s.worktree_path || store.getProject(s.project_id)?.path;
        if (!originalCwd || !(await stat(originalCwd).catch(()=>null))?.isDirectory())
          throw Error('The original working directory is offline. Nothing was restarted. Use a new device-local session for this model, or restore the original workspace first.');
        const {stdout}=await exec('codex',['debug','models','--bundled'],{...X,
          env:{...process.env,PATH:TOOL_PATH.replaceAll('$HOME',homedir())+':'+process.env.PATH}});
        if (!JSON.parse(stdout)?.models?.some(m=>m.slug===target.model && m.visibility!=='hide' &&
          m.supported_reasoning_levels?.some(l=>l.effort===target.effort))) throw Error('The installed Codex does not advertise this model and effort. Nothing was restarted.');
        if (pendingResumes.has(sid)) throw Error('A session change is already in progress.');
        return resume(sid,{force:true,[settingsForRelaunch]:target,[nativeReopenGuard]:guard});
      });
      return json(res,200,{...settingsResponse(updated),applied:'relaunched'});
    } catch(e) {return json(res,e.status||409,{error:e.message});}
  }
  const pending = nativeSettings.get(sid);
  const observed = reg.get(sid)?.nativeSettings;
  const patch = {};
  const changed = [];
  if (b.autonomy && AUTONOMY_LEVELS.includes(b.autonomy) && b.autonomy !== s.autonomy) { patch.autonomy = b.autonomy; changed.push('autonomy'); }
  const nextModel = cleanModelId(b.model);
  // The proxy changes the provider, not the running Codex TUI. A /model
  // command inside this exact pane keeps its transport and conversation.
  const onlyNativeSelection = s.tool === 'codex' && Object.keys(b).length > 0
    && Object.keys(b).every(k=>k==='model'||k==='effort');
  const wantedModel = nextModel || (onlyNativeSelection && (pending?.model || observed?.model)) || s.model || T.model;
  const efforts = effortsForModel(s.tool, wantedModel);
  if (b.effort && !efforts.includes(b.effort)) return json(res, 400, { error: 'effort is not supported by the selected model', efforts });
  if (b.effort && b.effort !== s.effort) { patch.effort = b.effort; changed.push('effort'); }
  if (nextModel && nextModel !== s.model) { patch.model = nextModel; changed.push('model'); }
  if (patch.model && !efforts.includes(patch.effort ?? s.effort)) {
    patch.effort = defaultEffortForModel(s.tool, nextModel);
    if (patch.effort !== s.effort && !changed.includes('effort')) changed.push('effort');
  }
  const hasFastMode = Object.hasOwn(b, 'fastMode') || Object.hasOwn(b, 'fast_mode');
  if (hasFastMode) {
    if (s.tool !== 'codex') return json(res, 400, { error: 'fast mode is codex-only' });
    const fastModel = nextModel || s.model || T.model;
    if (boolParam(b.fastMode ?? b.fast_mode) && !modelSupportsFast(fastModel)) {
      return json(res, 400, { error: 'fast mode is only available for gpt-5.5 and gpt-5.4' });
    }
    const nextFastMode = boolParam(b.fastMode ?? b.fast_mode);
    if (nextFastMode !== !!s.fast_mode) { patch.fast_mode = nextFastMode ? 1 : 0; changed.push('fast_mode'); }
  }
  if (nextModel && !modelSupportsFast(nextModel) && (patch.fast_mode ?? s.fast_mode)) {
    patch.fast_mode = 0;
    if (!changed.includes('fast_mode')) changed.push('fast_mode');
  }
  if (b.orchestration && (T.orchestrations || []).includes(b.orchestration) && b.orchestration !== s.orchestration) { patch.orchestration = b.orchestration; changed.push('orchestration'); }
  if (Object.hasOwn(b, 'codex_via_proxy') || Object.hasOwn(b, 'viaProxy')) {
    if (s.tool !== 'codex') return json(res, 400, { error: 'codex_via_proxy is codex-only' });
    const next = boolParam(b.codex_via_proxy ?? b.viaProxy) ? 1 : 0;
    if (next !== (s.codex_via_proxy ? 1 : 0)) { patch.codex_via_proxy = next; changed.push('codex_via_proxy'); } // not live -> relaunches
  }
  const presence = await sessionLiveness.probe(s.tmux);
  if (presence === 'unknown') return json(res,503,{error:'Terminal status is unavailable. Settings were not changed.'});
  if (pendingResumes.has(sid) || store.getSession(sid)?.tmux !== s.tmux)
    return json(res,409,{error:'The session is restarting. Settings were not changed.'});
  const alive = presence === 'alive';
  if (alive && onlyNativeSelection && (nextModel || b.effort) && changed.every(k=>k==='model'||k==='effort')
      && isNativeModel('codex',s.model || T.model) && isNativeModel('codex',wantedModel) && /^gpt-[\w.-]+$/i.test(wantedModel)) {
    const effort=b.effort || pending?.effort || observed?.effort || s.effort;
    const target={model:wantedModel, effort:efforts.includes(effort)?effort:defaultEffortForModel('codex',wantedModel)};
    try {
      const applied=await nativeSettings.request(s,target);
      return json(res,applied==='queued'?202:applied==='failed'?409:200,{...settingsResponse(store.getSession(sid)),applied,
        ...(applied==='failed'?{error:nativeSettings.get(sid)?.error}:{})});
    } catch(e) {return json(res,e.status || 503,{error:e.message});}
  }
  // An unsupported model, a mixed patch or an implicit fast-mode reset must
  // never turn an effort selection into a forced restart of a live process.
  if (alive && s.tool === 'codex' && (b.effort || changed.includes('effort')) && changed.length)
    return json(res,409,{error:'Cannot apply this reasoning change live. Change reasoning separately on a supported Codex model. The terminal was kept.'});
  if (pending && !alive && onlyNativeSelection && ['exited', 'error'].includes(s.status)) await nativeSettings.cancel(s);
  else if (pending) return json(res,409,{error:'Cancel the pending Codex change before changing other run settings.'});
  if (!changed.length) return json(res, 200, { ...settingsResponse(s), applied: 'none' });
  let result = s;
  const needsRelaunch = changed.some((k) => !(T.live && T.live[k]));
  let applied = 'stored';
  try {
    if (alive && needsRelaunch) {
      if (pendingResumes.has(sid)) return json(res,409,{error:'A session restart is already in progress. Settings were not changed.'});
      const relaunch = guard => resume(sid, { force: true, [settingsForRelaunch]:patch, [nativeReopenGuard]:guard });
      result = s.tool === 'codex' ? await withIdleCodex(s,relaunch) : await relaunch();
      applied = 'relaunched';
    } else if (alive) {
      let sent = 0;
      for (const k of changed) {
        const activeModel = patch.model || s.model;
        if (s.tool === 'claude' && k === 'effort' && activeModel && !isNativeModel('claude', activeModel)) continue;
        const command = T.live[k](patch[k]);
        const receipt = s.tool === 'codex'
          ? await withIdleCodex(s, () => sendTextUnlocked(s.tmux,command))
          : await sendText(s.tmux,command);
        if (!receipt.accepted) return json(res,409,{error:'The terminal did not accept the settings command.'});
        sent++;
      }
      applied = sent ? 'live' : 'stored';
    }
    if (applied !== 'relaunched') result = store.updateSession(sid, patch);
    store.addEvent(sid, 'settings', patch);
  } catch (e) {
    return json(res, e.status || 503, { error: e.message, code:e.code });
  }
  emitSessionStatus(result, { previousStatus: s.status, source: 'settings' });
  bus.emit('changed');
  json(res, 200, { ...settingsResponse(result), applied });
}

route('GET', '/api/session/:id/stream', async (req, res, { id: sid }) => {
  const s = store.getSession(sid);
  if (!s) return json(res, 404, { error: 'no such session' });
  // EventSource retries this endpoint automatically. Do not register the pending-* placeholder while
  // the asynchronous launcher is still creating the real tmux pane.
  if (s.status === 'starting') return json(res, 409, { error: 'session is still starting', retry: true });
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
  res.write('retry: 2000\n\n');
  const entry = register(s);
  await repairTerminalPipes([...reg.values()]).catch(() => {});
  if (req.destroyed || res.destroyed) return;
  if (entry && !entry.subscribers.size) {
    // Unviewed logs are no longer polled. Start at now; the snapshot below supplies history/screen.
    await entry.tailFlight?.catch(() => {});
    try { entry.offset = (await stat(entry.logFile)).size; } catch { entry.offset = 0; }
  }
  try {
    // Re-baseline the browser xterm to tmux's ACTUAL screen on every (re)connect. If the pane is on the
    // alternate screen (a full-screen TUI like Claude Code), switch xterm to its alt buffer and paint the
    // current visible grid — the startup `1049h` happened long before this connect and isn't in the live
    // tail, so without this the browser stays on the main buffer and every absolute-positioned redraw in
    // the stream tears the UI. On the alt buffer we want exactly the on-screen grid (no scrollback lines),
    // so capture without -S. Off the alt screen (Codex, shells), keep the history-rich snapshot as before.
    const alternate = await paneAltOn(sid);
    const payload = terminalSnapshot(await snapshot(sid, alternate ? 0 : TERMINAL_SNAPSHOT_LINES), alternate);
    if (payload) res.write(`event: data\ndata: ${Buffer.from(payload, 'utf8').toString('base64')}\n\n`);
  } catch {}
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
  const done = () => {
    clearInterval(ping);
    if (entry) entry.subscribers.delete(res);
    if (entry && !entry.subscribers.size) stopTerminalTail(entry);
    const activeEntry = reg.get(sid);
    if (activeEntry && !activeEntry.subscribers.size) stopTerminalTail(activeEntry);
  };
  req.on('close', done);
  res.on('error', done); // abrupt disconnect -> async socket error; swallow it
  if (entry) {
    entry.subscribers.add(res);
    watchTerminalTail(entry);
  } else {
    res.write('event: ended\ndata: {}\n\n');
  }
});

// ---------------------------------------------------------------------------
// boot — this promise is part of server readiness. Route registration alone is not enough: recovery must
// reconcile durable rows with tmux and the pollers must be installed before /readyz admits traffic.
// ---------------------------------------------------------------------------
async function boot() {
  await ensureServer();
  await tmuxOk('set-option', '-g', 'history-limit', '200000');
  const repairedClocks = await repairRebootRecency(store.db);
  if (repairedClocks.length) console.log(`[aios] restored ${repairedClocks.length} reboot-inflated activity clocks`);
  await discover();
  await repairTerminalPipes([...reg.values()]).catch(() => {});
  const swept = await sweepTemporaryProjects();
  if (swept.some((result) => result?.removed)) bus.emit('changed');
  // A handoff retains the source's originals, including scratch. Remote ownership
  // is not permission for the controller's orphan sweeper to delete them.
  const liveSessionIds = [...store.listExpectedLiveSessions(), ...store.listSessions().filter(remoteSession)].map(session => session.id);
  const sweptScratch = await sweepSessionStorage(liveSessionIds);
  if (sweptScratch.length) console.log(`[aios] removed ${sweptScratch.length} orphaned session scratch director${sweptScratch.length === 1 ? 'y' : 'ies'}`);
  // Never overlap poll ticks: an auto-fallback relaunch (or a slow tmux) can make one tick outlast POLL_MS,
  // and two concurrent pollOnce runs over the same reg could double-fire a fallback. Skip a tick if the
  // previous is still running (also hardens the pre-existing codex fallback against the same race).
  let _pollBusy = false;
  setInterval(() => {
    if (_pollBusy) return;
    _pollBusy = true;
    pollOnce().catch((e) => console.error('[aios] poll error', e.message)).finally(() => { _pollBusy = false; });
  }, POLL_MS);
  setInterval(() => tailOnce().catch((e) => console.error('[aios] tail error', e.message)), TAIL_MS);
  // Independent of the status/LLM poller and of viewer presence: logs must also
  // recover while no browser is open. One batch tmux query, never one per session.
  setInterval(() => repairTerminalPipes([...reg.values()]).catch(() => {}), 5000).unref();
  const cleanJobs = () => sweepScratchJobs().then(removed => {
    if (removed.length) console.log(`[aios] cleaned ${removed.length} completed scratch jobs`);
  }).catch(error => console.error('[aios] scratch job cleanup deferred:', error.message));
  setImmediate(cleanJobs);
  setInterval(cleanJobs, 5 * 60_000).unref();
  const cleanBuilds = () => sweepLocalBuildJobs().then(results => {
    for (const result of results) {
      if (result.removed) console.log(`[aios] finalized local build ${result.id}`);
      else if (result.error) console.error(`[aios] local build ${result.id} cleanup pending: ${result.error}`);
    }
  }).catch(error => console.error('[aios] local build recovery deferred:', error.message));
  setImmediate(cleanBuilds);
  setInterval(cleanBuilds, 60_000).unref();
  console.log('[aios] sessions ready');
}
export const sessionReady = boot();
await sessionReady;
