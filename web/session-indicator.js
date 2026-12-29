// Shared by desktop, phone/PWA, session header and browser identity. The CLI can remain alive while
// its provider is blocked; don't project that as a dead session or a question waiting for an answer.
import { providerIssue, providerIssueInfo } from './provider-issue.js';
export const failedLaunch = s => s?.status === 'error' && s.status_reason === 'execution-launch-failed';
export function sessionIndicator(session = {}) {
  const issue = providerIssue(session.provider_issue);
  const info = providerIssueInfo(issue);
  if (['working', 'waiting'].includes(session.status) && info) {
    if (issue.phase === 'blocked') return { state: 'error', label: info.title,
      detail: `Blocked: ${info.title[0].toLowerCase()}${info.title.slice(1)}. ${info.advice}`, dot: 'error', color: '#f85149', blocked: true };
    if (issue.phase === 'retrying') return { state: 'retrying', label: 'Retrying',
      detail: info.message, dot: 'warn pulse', color: '#d29922', blocked: false };
  }
  const state = session.status || 'starting';
  const label = failedLaunch(session) ? 'Launch failed' : state === 'starting' && session.status_reason === 'execution-copying' ? 'Preparing workspace'
    : { linked: 'Linked', working: 'Working', waiting: 'Waiting', starting: 'Starting', exited: 'Stopped', error: 'Failed' }[state] || state;
  return { state, label, detail: state === 'waiting' ? 'Waiting for your reply or review' : label,
    dot: state === 'working' ? 'ok pulse' : state === 'waiting' ? 'warn' : state === 'error' ? 'error' : '',
    color: { working: '#3fb950', waiting: '#d29922', starting: '#58a6ff', error: '#f85149' }[state] || '#8b949e', blocked: false };
}

// Counters and their destinations must select exactly the same sessions. These are runtime filters,
// not the attention inbox: age, unread state and report dismissal never hide a counted session.
export function sessionsByStatus(sessions, status) {
  return (sessions || []).filter(session => {
    if (status === 'blocked') return sessionIndicator(session).blocked;
    return ['waiting', 'working'].includes(status) && session.status === status && !sessionIndicator(session).blocked;
  });
}

// A session's runtime state can stay "waiting" through both an approval and
// a completed report. Reading the question alone does not unblock the agent.
export function railIndicator(session) {
  const base = sessionIndicator(session);
  const mark = (kind, label = base.label, detail = label) => ({ ...base, kind, label, detail });
  if (base.blocked) return mark('blocked', base.label, base.detail);
  if (base.state === 'retrying') return mark('retrying', base.label, base.detail);
  if (base.state === 'waiting' || (base.state === 'working' && session.pending_input)) {
    if (session.dismissed) return mark('quiet', 'Dismissed');
    if (session.pending_input || session.category === 'decision' || session.stage === 'awaiting_approval')
      return mark('decision', 'Needs your decision', 'Needs your decision to continue');
    if (session.category === 'action' || session.stage === 'blocked')
      return mark('action', 'Needs your action', 'Needs your help to continue');
    if (!session.unread) return mark('quiet', 'Waiting');
    if (session.category === 'review') return mark('review', 'Ready for review');
    return mark('waiting', 'Waiting');
  }
  return mark(base.state);
}
