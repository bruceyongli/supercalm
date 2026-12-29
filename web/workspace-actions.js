// Local-only navigation and editable prompts. These helpers never launch, send or acknowledge work.
import { isLiveSession, needsSessionAttention } from './session-family.js';
import { sessionIndicator } from './session-indicator.js';
import { sessionRecencyTimestamp } from './session-recency.js';

export function reportKind(s) {
  if (sessionIndicator(s).blocked) return 'blocked';
  return s.pending_input || s.category !== 'review' ? 'reply' : 'review';
}

// Plain terms may match different fields. Scoped filters are exact, so #app won't also open #app-test.
export function sessionMatch(s, query, pinned = false) {
  const text = [s.title, s.project, s.tool, s.id, s.model, s.execution_node, s.summary, s.question, s.category]
    .filter(Boolean).join(' ').toLowerCase();
  const indicator = sessionIndicator(s);
  return query.toLowerCase().trim().split(/\s+/).every(term => {
    if (term.startsWith('@') && term.length > 1) return [s.tool,s.toolLabel].some(name=>String(name || '').toLowerCase()===term.slice(1));
    if (term.startsWith('#') && term.length > 1) return String(s.project || '').toLowerCase() === term.slice(1);
    if (term.startsWith('is:')) {
      const type = term.slice(3);
      if (type === 'needs') return needsSessionAttention(s);
      if (type === 'pinned') return pinned;
      if (type === 'stopped') return !isLiveSession(s);
      if (type === 'blocked') return indicator.blocked;
      return !indicator.blocked && type === s.status;
    }
    return text.includes(term);
  });
}

// Only sort the jump menu snapshot, never the changing sidebar. A pending question on a working
// agent is still actionable. Read/dismissed waits are not. Ties use the server's stable row order.
export function jumpOrder(sessions, pins) {
  const rank = s => needsSessionAttention(s) ? (reportKind(s) === 'review' ? 1 : 0)
    : pins.has(s.id) ? 2 : isLiveSession(s) ? 3 : 4;
  return [...sessions].sort((a, b) => rank(a) - rank(b) || sessionRecencyTimestamp(b) - sessionRecencyTimestamp(a));
}

export const taskPrompts = [
  ['Find root cause', 'Reproduce the issue and trace it to the first failing step. Report the evidence, root cause and smallest safe fix. Do not edit files yet.'],
  ['Implement', 'Implement the requested change in this workspace. Preserve unrelated edits, add a focused regression test, run it and summarize the diff. Do not publish or deploy.'],
  ['Review code', 'Review the changes visible in this workspace without editing. List concrete defects by impact with file and line references, and flag missing tests. If no diff is available, ask for the revision to review.'],
  ['Verify independently', 'Verify the requested behavior independently. Run relevant checks, including a failure case. Report what passed, failed or was not tested, with the commands used. Do not change the implementation.'],
  ['Prepare handoff', 'Write a short handoff for another coding agent: goal, constraints, exact revision or uncommitted changes, files, test evidence and next step. Exclude secrets. Do not start another agent.'],
];

// Plain text works across native CLIs without hijacking their own /commands or user-defined snippets.
export function bindPrompts(select, field, choices = taskPrompts) {
  for (const [index, [name]] of choices.entries()) select.add(new Option(name, String(index)));
  select.onchange = () => {
    if (!select.value) return;
    const [, prompt] = choices[Number(select.value)];
    select.selectedIndex = 0;
    const draft = field.value;
    // Prepend to a line command so a template cannot accidentally execute it. Keep the entire draft.
    const next = draft.trimStart().startsWith('/') ? `${prompt}\n\n${draft}` : `${draft}${draft ? '\n\n' : ''}${prompt}\n`;
    field.value = next;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus();
    field.setSelectionRange(next.length, next.length);
  };
}
