// One reusable request seam for the autonomous integration pipeline. The HTTP route and the Supervisor
// context both call this function, so "Supervisor may integrate" cannot drift into a weaker, separate
// deploy path. This ONLY enqueues an exact clean worktree HEAD; the existing orchestrator still owns every
// gate, publication, health, and rollback transition.
import { realpathSync } from 'node:fs';
import { ROOT } from './config.js';
import * as store from './store.js';
import * as I from './integrations.js';
import { gitOut } from './git.js';
import { helperEnabled } from './project_helpers.js';
import { EXECUTION_NODE, remoteSession } from './execution_identity.js';
import { assertExecutionAvailable } from './execution_routing.js';
import { checkUpstream, cleanCandidate, controllerHasCommit, importCandidate, localGate, readCandidate } from './integration_source.js';

function sameRepo(a, b) {
  if (!a || !b) return false;
  try { return realpathSync(a) === realpathSync(b); }
  catch { return a === b; }
}

function refusal(code, error, status = 400) {
  return { ok: false, code, error, status };
}

export function integrationReadiness(sessionId, deps = {}) {
  const getSession = deps.getSession || store.getSession;
  const getProject = deps.getProject || store.getProject;
  const enabled = deps.helperEnabled || helperEnabled;
  const root = deps.root || ROOT;
  const same = deps.sameRepo || sameRepo;
  const s = getSession(sessionId);
  if (!s) return refusal('no_session', 'no such session', 404);
  if (!s.project_id) return refusal('no_project', 'session has no project');
  const project = getProject(s.project_id);
  if (!project || !same(project.path, root)) {
    return refusal('unsupported_target', 'This endpoint only self-deploys AIOS. Use this project\'s reviewed release command and its configured source/script contract; do not enable AIOS autopublish or request a different coding session. Release entry: /api/session/' + sessionId + '/release-context');
  }
  if (!enabled(s.project_id, 'autoPublish')) {
    return refusal('autopublish_off', 'autonomous deployment is not enabled for this project');
  }
  if (!enabled(s.project_id, 'isolation')) {
    return refusal('isolation_off', 'session project is not isolated — enable multi-session collaboration first');
  }
  if (EXECUTION_NODE !== 'local' || s.execution_dormant || s.execution_history_only || remoteSession(s) && !s.execution_checkout) {
    return refusal('candidate_binding', 'This session does not have an active controller-registered checkout.', 409);
  }
  if (!s.branch || !s.worktree_path) {
    return refusal('no_worktree', 'session has no isolated worktree branch to integrate');
  }
  return { ok: true, ready: true, session: s, project };
}

// Rebase changes candidate_sha. The original source_sha must stay idempotent
// even after publication and after simultaneous worker + controller submissions.
function previous(rows, sessionId, sha) {
  const prior = rows.find(row => row.session_id === sessionId && (row.source_sha === sha || row.candidate_sha === sha));
  if (!prior) return null;
  if (['REJECTED', 'ROLLED_BACK'].includes(prior.stage)) {
    return refusal('candidate_previously_failed', 'This exact candidate already ended ' + prior.stage +
      '. Diagnose the failure and submit a corrected commit through the same checks. Routine fixes need no new release approval.');
  }
  return { ok: true, duplicate: true, integration: prior, candidateSha: sha };
}

export async function requestSessionIntegration(sessionId, deps = {}) {
  const ready = integrationReadiness(sessionId, deps);
  if (!ready.ok) return ready;
  const { session: s, project } = ready;
  const git = deps.gitOut || gitOut;
  const expected = String(deps.expectedCandidateSha || '').trim();
  const inspect = remoteSession(s) ? (deps.readCandidate || readCandidate) :
    (session, sha) => cleanCandidate(session, sha, deps.gitOut);
  const duplicate = sha => previous(deps.listIntegrations ? deps.listIntegrations(200) :
    store.db.prepare('SELECT * FROM integrations WHERE session_id=? AND (source_sha=? OR candidate_sha=?) ORDER BY created_at DESC LIMIT 1')
      .all(sessionId, sha, sha), sessionId, sha);
  try {
    assertExecutionAvailable(sessionId);
    const candidateSha = await inspect(s, expected);
    const prior = duplicate(candidateSha);
    if (prior && !deps.checkOnly) return prior;
    const base = await git(project.path, ['rev-parse', 'HEAD']);
    const baseSha = String(base.text || '').trim();
    if (base.error || !baseSha) return refusal('git_base_failed', 'could not resolve the integration base HEAD');

    const gate = await (deps.localGate || localGate)(undefined, { create: !deps.checkOnly });
    if (deps.checkOnly) {
      return { ok: true, checkOnly: true, controller: true, queued: false, sessionId, candidateSha, baseSha,
        localGate: true, importRequired: !await controllerHasCommit(project.path, candidateSha),
        previousStage: prior?.integration?.stage || prior?.code || null };
    }
    await (deps.checkUpstream || checkUpstream)(project.path);
    await (deps.importCandidate || importCandidate)(project.path, s, candidateSha, baseSha, gate);
    const kick = deps.kick || (await import('./deploy_orchestrator.js')).kick;
    // The transport can take time. Re-read ownership, source and grants just
    // before the synchronous deduplication + enqueue boundary.
    if (await inspect(s, candidateSha) !== candidateSha) return refusal('candidate_changed', 'Candidate changed during submission.', 409);
    assertExecutionAvailable(sessionId);
    const current = integrationReadiness(sessionId, deps);
    if (!current.ok) return current;
    if (current.project.path !== project.path ||
        ['project_id', 'branch', 'worktree_path', 'execution_node', 'execution_transfer'].some(k => current.session[k] !== s[k])) {
      return refusal('candidate_binding', 'Session ownership changed during submission.', 409);
    }
    const concurrent = duplicate(candidateSha);
    if (concurrent) return concurrent;
    const integration = (deps.enqueue || I.enqueue)({
      projectId: s.project_id, sessionId, sourceBranch: s.branch, sourceSha: candidateSha, candidateSha, baseSha,
    });
    kick();
    return { ok: true, duplicate: false, integration, candidateSha, baseSha };
  } catch (error) {
    if (error.status && error.code) return refusal(error.code, error.message, error.status);
    return refusal('integration_unavailable', 'Check the controller receipt and session checkout before retrying.', 503);
  }
}
