import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './config.js';
import { migrationError } from './execution_identity.js';
import { stableVersion, compareVersions, validateTarget, packages } from './execution_tools.js';

export const rolloutFile = join(DATA_DIR,'coding-tools.json');
export function readRollout(file = rolloutFile) {
  try {
    const data = JSON.parse(readFileSync(file,'utf8'));
    if (data.schema!==1 || !data.targets || !Array.isArray(data.jobs)) throw Error('Invalid coding tool state');
    return data;
  } catch (e) {
    if (e.code!=='ENOENT') throw e;
    return { schema:1, targets:{}, jobs:[] };
  }
}

// Only an explicit all-devices update changes the pin inherited by new devices.
// Keep one durable intent per device/tool. Repeating an interrupted install is
// safe because the worker checks the current executable under its install lock.
export function createRollout({file=rolloutFile, devices, install, now=Date.now}) {
  const state = readRollout(file);
  let active = false;
  for (const job of state.jobs) if (job.phase==='installing') job.phase='queued';
  const save = () => {
    writeFileSync(file+'.tmp',JSON.stringify(state)+'\n',{mode:0o600});
    renameSync(file+'.tmp',file);
  };
  function enqueue(device, tool, version) {
    validateTarget(tool,version);
    const selected = devices().filter(n=>device==='*'||n.id===device);
    if (!selected.length) throw migrationError('Choose an execution device.', 'unknown-device',400);
    if (device==='*' && (!state.targets[tool] || compareVersions(version,state.targets[tool])>=0)) state.targets[tool]=version;
    for (const {id} of selected) {
      const previous=state.jobs.find(j=>j.device===id && j.tool===tool);
      if (previous && (compareVersions(previous.version,version)>0 ||
        (previous.version===version && ['installing','queued','offline'].includes(previous.phase)))) continue;
      state.jobs=state.jobs.filter(j=>j!==previous);
      state.jobs.push({device:id,tool,version,phase:'queued',updated:now()});
    }
    save();
    return {queued:selected.map(n=>n.id),tool,version};
  }
  async function tick() {
    if (active) return;
    active=true;
    try {
      for (const job of [...state.jobs]) {
        if (!state.jobs.includes(job) || !['queued','offline'].includes(job.phase) || job.retryAt>now()) continue;
        if (!devices().find(n=>n.id===job.device)?.online) {
          if (job.phase!=='offline') { job.phase='offline'; save(); }
          continue;
        }
        validateTarget(job.tool,job.version);
        job.phase='installing'; job.updated=now(); save();
        try {
          const result=await install(job.device,job.tool,job.version);
          if (!stableVersion(result.current) || compareVersions(result.current, job.version)<0) throw Error('Unverified result');
          job.phase='verified'; job.current=result.current;
        } catch (e) {
          if (e.code==='tool-network') {
            job.phase='queued';
            job.retryAt=now()+300000;
            job.error='Waiting for the npm registry';
          } else if (e.code==='execution-device-offline'||e.code==='tool-busy') {
            job.phase=e.code==='tool-busy'?'queued':'offline';
            job.retryAt=now()+30000;
          } else {
            job.phase='failed';
            job.error=({ 'tool-space':'Free at least 3 GiB.', 'tool-path':'Check the private CLI installation.',
              'tool-install':'Install or version check failed. Previous version retained.' })[e.code] || 'Device could not verify the update.';
          }
        }
        job.updated=now(); save();
      }
    } finally { active=false; }
  }
  return { enqueue, tick, snapshot:()=>structuredClone(state) };
}

export function bootstrapPins(targets) {
  const pins = {};
  for (const tool of Object.keys(packages)) {
    if (targets[tool]===undefined) continue;
    validateTarget(tool,targets[tool]);
    pins[tool]=targets[tool];
  }
  return pins;
}
