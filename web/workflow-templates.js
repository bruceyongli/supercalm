// Each template includes real assignments. Only the goal is shared across
// the workflow, so the operator need not paste the same brief into every step.
export const templates=[
  ['series','Build & review',[
    ['codex','Implement','Implement the requested change. Report the changed files and test results.'],
    ['claude','Verify','Review the implementation against the goal and verify the result independently.',0],
    ['human','Sign off','Review the evidence and decide whether the change is ready.',1]
  ]],
  ['pair','Parallel approaches',[
    ['codex','Approach A','Propose and implement one approach. Include evidence and tradeoffs.'],
    ['claude','Approach B','Develop an independent alternative. Include evidence and tradeoffs.'],
    ['human','Choose result','Compare both approaches and record the preferred result.',0,1]
  ]],
  ['design','Design to delivery',[
    ['opendesign','Prototype','Design an interactive prototype using the existing product and show desktop and mobile states.'],
    ['human','Design review','Review the prototype and record which design to implement.',0],
    ['codex','Implement','Implement the approved design in this project and verify the key interactions.',1],
    ['claude','Review','Check the implementation against the design and report any discrepancies.',2],
    ['human','Sign off','Review the result and verification evidence.',3]
  ]],
  ['explore','Compare designs',[
    ['hermes-claude-design','Layout','Design a clear layout using the current product and show an interactive prototype.'],
    ['opendesign','Interaction','Explore a different interaction flow and provide a working prototype.'],
    ['impeccable','Visual polish','Develop a polished alternative with attention to accessibility and typography.'],
    ['human','Select design','Compare the three prototypes and record the chosen direction.',0,1,2]
  ]],
  ['repair','Bug fix',[
    ['claude','Reproduce','Reproduce the issue, narrow down the cause and define a failing check.'],
    ['codex','Fix','Fix the cause and include a regression test.',0],
    ['claude','Retest','Verify the original reproduction and check nearby behavior for regressions.',1],
    ['human','Accept fix','Review the fix and test evidence.',2]
  ]],
  ['blank','Single step',[['codex','Work on task','Complete the workflow goal and report evidence.']]]
];

export function templateSteps(key,catalog){
  const ids=catalog.map(t=>t.id);
  const choose=id=>ids.includes(id)?id:(catalog.find(t=>t.role==='designer' && !['claude','codex'].includes(id))?.id ||
    catalog.find(t=>t.role!=='designer')?.id || ids[0] || id);
  return templates.find(t=>t[0]===key)[2].map(([agent,name,task,...after])=>{
    if(agent==='human')return {name,task,after,kind:'human'};
    const tool=choose(agent);
    return {name,task,after,kind:'agent',tool,...(tool!==agent && {replaces:agent})};
  });
}
