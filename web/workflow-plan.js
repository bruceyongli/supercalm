// Graph rules are shared by the editor and the controller. Step identity survives
// reordering, so older handoffs and links never point at a newly inserted step.
export const isSource = s => s.id==='design' || s.id==='approval';

export function orderSteps(steps,design=false){
  const pending=new Set(steps), ordered=[], seen=new Set(design?['approval']:[]);
  if(new Set(steps.map(s=>s.id)).size!==steps.length)throw Error('Duplicate step.');
  while(pending.size){
    const s=steps.find(s=>pending.has(s) && s.needs.every(id=>seen.has(id)));
    if(!s)throw Error('Connect to an existing step without creating a loop.');
    pending.delete(s);
    seen.add(s.id);
    ordered.push(s);
  }
  return ordered;
}

// A visual move or rename preserves results. A different assignment or input
// invalidates the affected branch, including downstream approvals.
export function editImpact(flow,steps,designId,goal){
  const old=new Map(flow.steps.map(s=>[s.id,s]));
  const result=new Set();
  const inputs=s=>s.needs.slice().sort().join(',');
  for(const s of steps){
    const prior=old.get(s.id);
    if(!prior || (designId || null)!==(flow.designId || null) ||
        (goal || '')!==(flow.goal || '') || s.needs.some(id=>result.has(id)) || inputs(prior)!==inputs(s) ||
        ['kind','tool','task','checks','model','effort','sid'].some(k=>(prior[k]||'').trim()!==(s[k]||'').trim()))
      result.add(s.id);
  }
  const removed=flow.steps.filter(s=>!isSource(s) && !steps.some(n=>n.id===s.id));
  for(const s of removed)result.add(s.id);
  if((designId || null)!==(flow.designId || null))for(const s of flow.steps.filter(isSource))result.add(s.id);
  return {changed:result,removed,completed:flow.steps.filter(s=>s.completedAt && result.has(s.id))};
}

export function projectDevice(project){
  return project?.launch_node || (project?.execution_node!=='local' && project?.execution_node) || '';
}

export function workflowDevice(project,devices,preferred){
  const pinned=projectDevice(project);
  if(pinned)return pinned;
  let saved;
  try{saved=window.localStorage.getItem('aios_launch_device_'+project.id);}catch{}
  return [preferred,saved,devices.find(d=>d.online && d.default)?.id,devices.find(d=>d.online)?.id]
    .find(id=>id && devices.some(d=>d.id===id)) || '';
}
