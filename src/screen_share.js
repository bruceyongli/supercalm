import {networkInterfaces} from 'node:os';
import {randomUUID} from 'node:crypto';
import {authorizeScreen} from './execution_pair_authority.js';
import {screenDescription} from '../web/screen-protocol.js';

function localAddresses(){
  return Object.entries(networkInterfaces()).filter(([name])=>/^en\d+$/.test(name))
    .flatMap(([,ips])=>ips.filter(ip=>!ip.internal && ip.family==='IPv4').map(ip=>ip.address)).slice(0,4);
}

// A single short-lived rendezvous. Nothing is persisted. Neither media nor
// browser capture permission ever passes through this controller.
export function registerScreen({route,json,readBody,authorize=authorizeScreen,lan=localAddresses,ttl=120000}){
  let pending,checking=0;
  route('POST','/api/screen/share',async(req,res)=>{
    res.setHeader('cache-control','private, no-store');
    const fail=(status,error)=>json(res,status,{error});
    if(checking>=4)return fail(429,'Screen setup is busy. Try again.');
    let user;
    checking++;
    try {user=await authorize(req);}
    catch {return fail(403,'Open the private Tailscale URL using the operator account.');}
    finally {checking--;}
    try {
      const body=JSON.parse((await readBody(req,32768)).toString('utf8'));
      if(res.destroyed)return;
      if(body.action==='status')return json(res,200,{publisher:user.publisher});
      if(body.action==='publish'){
        if(!user.publisher)return fail(403,'Start sharing on the controller Mac.');
        if(pending)return fail(409,'A screen is already waiting for a viewer.');
        const offer=screenDescription(body.offer,'offer',lan());
        if(!offer.sdp.includes('a=candidate:'))return fail(409,'No direct network is available.');
        const invite=pending={offer,res};
        const discard=()=>{
          clearTimeout(invite.timer);
          if(pending===invite)pending=null;
        };
        invite.timer=setTimeout(()=>{
          discard();
          fail(408,'No viewer joined in time. Start sharing again.');
        },ttl).unref();
        res.once('close',discard);
        return; // the publisher receives exactly one answer on this request
      }
      if(body.action==='view'){
        if(!pending || pending.ticket)return fail(409,'Start sharing on the controller Mac first. Each share admits one viewer.');
        pending.ticket=randomUUID();
        pending.viewer=user.ip;
        return json(res,200,{offer:pending.offer,ticket:pending.ticket});
      }
      if(body.action==='answer'){
        if(!pending?.ticket || pending.ticket!==body.ticket || pending.viewer!==user.ip)
          return fail(403,'This screen invitation is no longer available.');
        const answer=screenDescription(body.answer,'answer');
        const {res:publisher,timer}=pending;
        clearTimeout(timer);
        pending=null;
        json(publisher,200,{answer});
        return json(res,200,{ok:true});
      }
      fail(400,'Unknown screen operation.');
    } catch {fail(400,'Invalid screen connection request.');}
  });
}
