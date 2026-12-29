// Agent identity is independent of the model used for a particular turn.
// Preserve the original Hermes engine IDs for versioned designs and retries.
export const designers = [
  {id:'hermes-claude-design', label:'Hermes claude-design', skill:'claude-design', version:'1.1.0', engine:'hermes',
    description:'Charts, visual hierarchy and interactive prototypes.'},
  {id:'opendesign', label:'OpenDesign', skill:'opendesign', version:'0.27.4', engine:'opendesign',
    description:'Multi-step product flows, editing and review.'},
  {id:'impeccable', label:'Impeccable', skill:'impeccable', version:'4.13.21', engine:'impeccable',
    description:'Typography, responsive layouts and visual polish.'},
].map(agent=>({...agent,role:'designer',workspace:'canvas',runtime:'codex'}));

export const chatGPTAgent = {
  id:'chatgpt-desktop',label:'ChatGPT Desktop',role:'general',workspace:'desktop',
  description:'Research, write and analyze files with the signed-in ChatGPT app on a Mac.',
};

// Agents eligible for terminal-based workflows and parallel branches.
export const agentLabels = {codex:'Codex',claude:'Claude Code',pi:'Pi',agy:'Antigravity',
  ...Object.fromEntries(designers.map(d=>[d.id,d.label]))};

export const designerById = id => designers.find(d => d.id === id);

export function designerFor(engine) {
  return designers.find(d=>engine===d.engine || engine===d.engine+'-astra');
}

export function designAuthor(engine, skill) {
  const agent=designerFor(engine);
  if (agent?.engine==='hermes' && !skill) return 'Hermes';
  return agent?.label || (engine==='spark' ? 'Spark' : 'Designer');
}
