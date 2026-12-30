import { designerById } from '../web/agent-identity.js';
import { TOOLS } from './session_tools.js';
import { modelDisplayLabel, modelSupportsFast } from './model_catalog.js';
import { questionProjection } from './codex_question.js';
import { providerIssue } from './provider_status.js';

// Canonical public session shape. API detail responses, state snapshots, and lifecycle events all derive
// labels/capabilities here so a field cannot silently drift between three independent decorators.
export function projectSession(session, { project = null } = {}) {
  if (!session) return null;
  const tool = TOOLS[session.tool];
  const profile = designerById(session.agent_profile);
  const model = session.model || tool?.model;
  const fastCapable = session.tool === 'codex' && modelSupportsFast(model);
  return {
    ...session,
    ...questionProjection(session),
    provider_issue: providerIssue(session.provider_issue),
    revision: Math.max(1, Number(session.revision) || 1),
    fastMode: fastCapable && !!session.fast_mode,
    fastCapable,
    project,
    ...(profile && {workspace:profile.workspace}),
    toolLabel: profile?.label || tool?.label || session.tool,
    toolColor: tool?.color || '#8b949e',
    modelLabel: (tool?.models || []).find((item) => item.id === session.model)?.label
      || modelDisplayLabel(session.model)
      || tool?.modelLabel
      || null,
  };
}

export function sessionStatusPayload(session, {
  previousStatus = null,
  source = 'status',
  extra = {},
  ts = Date.now(),
} = {}) {
  const row = projectSession(session, { project: session.project || null });
  return {
    session: row.id,
    revision: row.revision,
    status: row.status,
    desired_status: row.desired_status || row.status,
    runtime_status: row.runtime_status || null,
    status_reason: row.status_reason || null,
    recovery_attempts: Number(row.recovery_attempts) || 0,
    previousStatus,
    question: row.question || null,
    summary: row.summary || null,
    category: row.category || null,
    pending_input: row.pending_input,
    option_events: row.option_events,
    stage: row.stage || null,
    provider_issue: row.provider_issue,
    title: row.title || null,
    parent_session_id: row.parent_session_id || null,
    execution_node: row.execution_node || null,
    execution_checkout: !!row.execution_checkout,
    execution_history_only: !!row.execution_history_only,
    tool: row.tool,
    agent_since: row.agent_since || null,
    ...(row.agent_profile && {agent_profile:row.agent_profile, workspace:row.workspace}),
    toolLabel: row.toolLabel,
    toolColor: row.toolColor,
    model: row.model || null,
    modelLabel: row.modelLabel,
    last_activity: row.last_activity,
    started_at: row.started_at,
    ended_at: row.ended_at || null,
    exit_code: row.exit_code ?? null,
    parked: !!row.parked,
    degraded: !!row.degraded,
    project: row.project ? { id: row.project.id, name: row.project.name } : null,
    source,
    ts,
    ...extra,
  };
}
