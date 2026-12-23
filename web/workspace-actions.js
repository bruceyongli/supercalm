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
    if (term.startsWith('@') && term.length > 1) return String(s.tool || '').toLowerCase() === term.slice(1);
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

const prompts = [
  ['Diagnose', 'Reproduce the issue and trace it to the first failing step. Report the evidence, root cause and smallest safe fix. Do not edit files yet.', '先复现问题，定位第一个出错的环节。给出证据、根因和最小修复方案，先不要改文件。'],
  ['Implement', 'Implement the requested change in this workspace. Preserve unrelated edits, add a focused regression test, run it and summarize the diff. Do not publish or deploy.', '在当前工作区实现需求，保留无关改动。补充并运行针对性的回归测试，说明改了什么。不要发布或部署。'],
  ['Review changes', 'Review the changes visible in this workspace without editing. List concrete defects by impact with file and line references, and flag missing tests. If no diff is available, ask for the revision to review.', '只读审查当前工作区可见的改动。按影响列出具体问题、文件和行号，指出遗漏的测试。若没有可用的差异，先询问要审查的版本。'],
  ['Verify', 'Verify the requested behavior independently. Run relevant checks, including a failure case. Report what passed, failed or was not tested, with the commands used. Do not change the implementation.', '独立验证需求，运行相关检查，至少覆盖一个失败场景。列出实际执行的命令、通过项、失败项和未验证项。不要修改实现。'],
  ['Prepare handoff', 'Write a short handoff for another coding agent: goal, constraints, exact revision or uncommitted changes, files, test evidence and next step. Exclude secrets. Do not start another agent.', '为下一位编程助手整理交接：目标、约束、确切版本或未提交的变更、相关文件、测试证据和下一步。不要包含密钥，也不要启动其他助手。'],
];

// Plain text works across native CLIs without hijacking their own /commands or user-defined snippets.
export function bindPrompts(select, field) {
  for (const [index, [name]] of prompts.entries()) select.add(new Option(name, String(index)));
  select.onchange = () => {
    if (!select.value) return;
    const [, en, zh] = prompts[Number(select.value)];
    select.selectedIndex = 0;
    const draft = field.value;
    const chinese = /\p{Script=Han}/u.test(draft) || (!draft.trim() && /^zh\b/i.test(navigator.language));
    const prompt = chinese ? zh : en;
    // Prepend to a line command so a template cannot accidentally execute it. Keep the entire draft.
    const next = draft.trimStart().startsWith('/') ? `${prompt}\n\n${draft}` : `${draft}${draft ? '\n\n' : ''}${prompt}\n`;
    field.value = next;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus();
    field.setSelectionRange(next.length, next.length);
  };
}
