import assert from 'node:assert/strict';
import {sharingState,macDestination} from '../src/mac_screen.js';

const service='program = /System/Library/CoreServices/RemoteManagement/screensharingd.bundle/Contents/MacOS/screensharingd\nservice name = vnc-server\nstate = not running';
const listener='tcp6 0 0 *.5900 *.* LISTEN';
const inspect=(job,sockets)=>sharingState(async bin=>bin.endsWith('launchctl')?job:sockets);
assert.equal(await inspect(service,listener),'listening');
assert.equal(await inspect(service,'tcp4 0 0 *.59001 *.* LISTEN'),'off');
assert.equal(await inspect('unrelated service',listener),'unknown');
assert.equal(await sharingState(async()=>{throw Error();}),'unknown');

const local={ID:'one',DNSName:'home.example.ts.net.',OS:'macOS',Online:true,TailscaleIPs:['192.0.2.1']};
const peer={...local,ID:'two',DNSName:'work.example.ts.net.',TailscaleIPs:['192.0.2.2']};
const user={network:{Self:local,Peer:{abc:peer},MagicDNSSuffix:'example.ts.net'},ip:'192.0.2.1'};
const options={
  nodes:()=>[{id:'home',local:true},{id:'studio'}],
  inspect:async()=>'listening',
  request:async(n,p)=>{
    assert.equal(n.id,'studio');assert.equal(p,'/api/execution/mac-screen');
    return {nodeId:'two',sharing:'listening',host:'malicious.example'};
  },
};
assert.equal((await macDestination(user,'home',options)).here,true);
assert.equal((await macDestination({...user,ip:'192.0.2.2'},'local',options)).here,false);
assert.deepEqual(await macDestination(user,'studio',options),{
  host:'work.example.ts.net',sharing:'listening',here:false,device:'studio',devices:['local','studio'],
});
await assert.rejects(macDestination(user,'work.example.ts.net',options));
await assert.rejects(macDestination(user,'studio',{...options,request:async()=>({nodeId:'other'})}));
peer.Online=false;
assert.equal((await macDestination(user,'studio',options)).sharing,'offline');
for(const name of ['work.other.ts.net','work.example.ts.net@localhost','other.example.ts.net/path','work.invalid']){
  peer.DNSName=name;
  await assert.rejects(macDestination(user,'studio',options));
}
console.log('Apple Screen Sharing · socket activation, controller, worker identity, other tailnets and offline state passed');
