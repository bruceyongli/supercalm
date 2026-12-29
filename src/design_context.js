// The project name alone (e.g. "SuperCalm") is ambiguous. Supply public
// product facts for our own checkout, never based on a name or a prompt match.
// Do not read source files, other sessions, device names or launch form values.
import { TOOL_IDS, TOOLS } from './session_tools.js';
import { designModels } from './design_settings.js';
import { ROOT } from './config.js';
import { resolve } from 'node:path';

export function designContext(project, agents, guidance=''){
  const name=String(project.name || '').trim().slice(0,160);
  const own=project.path && resolve(project.path)===resolve(ROOT);
  if(!own)return {name,product:'',guidance};
  const examples=new Map();
  for(const m of designModels()){
    if(!examples.has(m.provider))examples.set(m.provider,m.modelLabel+(m.efforts.length?' ('+m.efforts.join(', ')+')':''));
  }
  const product=[
    'AIOS / SuperCalm is a web workspace for running AI coding and design agents across projects and devices. A session is a conversation with an agent about a task in a project. The product uses a dark interface, plain HTML, CSS and JavaScript with a Node.js backend.',
    'The sidebar groups sessions by project. Each row shows the task title, status and age. The workspace pairs a Story timeline and message composer with a Terminal for coding or a Canvas for design.',
    'New session opens a dialog from the sidebar or a project. Choose a project and an agent. Coding and Design are groups. Add agent lets people find, connect and configure agents. All agents use Run on, Project, Model, Autonomy, supported Effort, Task and Launch.',
    'Coding agents include '+TOOL_IDS.map(id=>TOOLS[id].label).join(', ')+'. Select Run on (device), an existing or new project, model, supported effort and autonomy, then type or dictate a task or insert a template. Launch opens the coding session.',
    'Design uses an existing project. '+(agents.length?'Connected designers include '+agents.map(a=>a.label).join(', ')+'.':'No designers are connected.')+' Run on is fixed to the controller and Autonomy to Canvas only. Preview project context, add constraints and enter an optional task. Launch opens Canvas. Ask all designers compares the same brief in separate canvases.',
    examples.size?'Examples from the design model picker with available reasoning effort levels include '+[...examples.values()].join(' and ')+'.':'',
    'Agent Studio contains Workflows, Capabilities and Parallel runs. Capabilities shows the same expandable row per agent. The message box shows the current model. A design can be previewed, revised, compared, approved and handed off to a coding agent.',
  ].filter(Boolean).join('\n\n');
  return {name,product,guidance};
}
