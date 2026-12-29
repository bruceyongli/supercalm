// One navigation seam for code-triggered app moves. The SPA router registers its handler once;
// standalone/legacy pages keep a safe real-navigation fallback. Keeping this separate avoids a
// router <-> shell import cycle while ensuring buttons behave like intercepted in-app links.
let handler = null;

export function setNavigationHandler(fn) {
  handler = typeof fn === 'function' ? fn : null;
}

export function navigate(href, opts) {
  if (handler) return handler(href, opts);
  location.href = href;
}

// One user-requested draft. No message text in URLs or persistent routing state.
let workflowDraft;
export function openWorkflowDraft(id, text) {
  workflowDraft = {id,text};
  navigate('session?' + new URLSearchParams({id,inspectWork:'workflow'}));
}
export function takeWorkflowDraft(id) {
  const pending = workflowDraft;
  workflowDraft = null;
  return pending?.id === id ? pending.text : '';
}

export function designURL(design,flow) {
  const params={version:design.id,...(flow?{flow}:{})};
  return design.sessionId
    ? 'session?'+new URLSearchParams({id:design.sessionId,view:'canvas',...params})
    : 'studio?'+new URLSearchParams({canvas:design.root,...params});
}
