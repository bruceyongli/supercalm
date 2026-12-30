// Read-only handoff to Apple's Screen Sharing client. No capture, listener,
// password handling or change to the Mac's Sharing preferences.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tailscaleStatus} from './execution_pair_authority.js';
import {executionNodes,nodeRequest} from './execution_transport.js';

const exec=promisify(execFile);
const read=(bin,args)=>exec(bin,args,{timeout:2500,maxBuffer:8*1024*1024}).then(r=>r.stdout);
export async function sharingState(run=read) {
  if(process.platform!=='darwin' && run===read)return 'unknown';
  try {
    // The daemon is socket activated. An idle daemon can still accept logins.
    const [job,table]=await Promise.all([
      run('/bin/launchctl',['print','system/com.apple.screensharing']),
      run('/usr/sbin/netstat',['-an','-p','tcp']),
    ]);
    const apple=/service name = vnc-server\b/.test(job) && /screensharingd\.bundle\//.test(job);
    const listening=/^tcp[46]\s+\d+\s+\d+\s+\*\.5900\s+\S+\s+LISTEN\b/m.test(table);
    return apple && listening?'listening':!listening?'off':'unknown';
  } catch {
    // An unloaded job may not be present. Never infer that a different
    // service listening on the same port is Apple Screen Sharing.
    return 'unknown';
  }
}

export async function workerScreenInfo(){
  const [state,sharing]=await Promise.all([tailscaleStatus(),sharingState()]);
  return {nodeId:state.Self?.ID,sharing};
}

export async function macDestination(user,device,{
  nodes=executionNodes,request=nodeRequest,inspect=sharingState,
}={}){
  const {network,ip}=user;
  const registry=nodes();
  const worker=registry.find(n=>n.id===device);
  if(device!=='local' && !worker)throw Error('Unknown device');
  let target=network.Self,sharing;
  if(!worker || worker.local)sharing=await inspect();
  else {
    const info=await request(worker,'/api/execution/mac-screen',{timeout:6000});
    // Bind the managed worker's own stable node ID to the controller's
    // tailnet. Never use an address supplied by a worker, chat or browser.
    if(!info?.nodeId)throw Error('Missing identity');
    target=Object.values(network.Peer||{}).find(peer=>peer.ID===info.nodeId);
    sharing=info.sharing;
  }
  const host=target?.DNSName?.toLowerCase().replace(/\.$/,'');
  if(target?.OS!=='macOS' || !host || !/^[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9-]+\.ts\.net$/.test(host) ||
     host.slice(host.indexOf('.')+1)!==network.MagicDNSSuffix)throw Error('Unknown Mac');
  return {device,host,here:target.TailscaleIPs?.includes(ip)===true,
    sharing:target.Online===false?'offline':['listening','off'].includes(sharing)?sharing:'unknown',
    devices:['local',...registry.filter(n=>!n.local).map(n=>n.id)]};
}
