// Keep desktop data out of the global session lists, terminal recovery and
// /api/session/:id forwarding. A worker cannot grant itself operator access.
import { desktopArchive } from './archive.js';
import { pipeline } from 'node:stream/promises';
import { authorizeDesktop } from '../execution_pair_authority.js';
import { executionNode, nodeResponse } from '../execution_transport.js';
import { EXECUTION_NODE } from '../execution_identity.js';
import { fileDisposition } from '../util.js';
import { issue } from './access.js';
import { chatGPT } from './sessions.js';

const path = '/api/desktop/chatgpt';
function attachment(res, name, size, saved=false) {
  res.writeHead(200, {
    ...(saved?{'x-desktop-saved':'1'}:{}),
    'content-type':'application/octet-stream', 'content-length':size,
    'content-disposition':fileDisposition(name,{download:true}),
    'x-desktop-name':encodeURIComponent(name),
    'x-content-type-options':'nosniff', 'content-security-policy':"default-src 'none'; sandbox",
    'cache-control':'private, no-store',
  });
}
export function registerDesktop({route, json, readBody, workerAuthorized, authorize=authorizeDesktop,
  local=chatGPT, node=EXECUTION_NODE, resolveDevice=executionNode, forward=nodeResponse, archive}) {
  let checking = 0;
  route('POST', path, async (req,res)=>{
    try {
      if (node==='local') {
        if (checking>=4) throw issue('Desktop is busy. Refresh shortly.',429);
        checking++;
        try { await authorize(req); }
        catch { throw issue('Open Supercalm through the private operator URL or a browser on the controller.',403); }
        finally { checking--; }
      } else if (!await workerAuthorized(req)) throw issue('Controller authentication required.',403);
      let body;
      try { body = JSON.parse((await readBody(req,100000)).toString('utf8')); } catch {}
      if (!body || typeof body.device!=='string' || !/^[a-z][\w-]{0,39}$/.test(body.device)) throw issue('Choose a device.',400);
      if (res.destroyed) return;
      const {device,action}=body;
      const remote=node==='local' && device!==node?resolveDevice(device):null;
      if(!remote && device!==node)throw issue('Check the selected device.',400);
      // Never forward the archive path or expose it on an execution worker.
      if(node==='local')archive??=desktopArchive();
      const store=node==='local'?archive:null;
      res.setHeader?.('cache-control','private, no-store');
      if(action==='directory' && store && (body.savedHandle || body.savedOnly)){
        const saved=store.directory(device,body.savedHandle);
        if(saved.savedSession || body.savedOnly)return json(res,200,saved);
      }
      const target=action==='file' && store?.target(body);
      const serve=async item=>{
        if(!item)throw issue('Saved file is no longer available.',404);
        attachment(res,item.name,item.size,true);
        return pipeline(item.bytes,res);
      };
      if(action==='file' && store && (body.savedFile || target)){
        const item=store.file(body,body.savedFile || target.slot);
        if(item || body.savedFile)return await serve(item);
      }
      if(action==='file' && store && !target)throw issue('Refresh to confirm this file before downloading.');
      const download=async(name,size,stream)=>{
        if(target){
          await store.saveFile(body,target,name,size,stream);
          return serve(store.file(body,target.slot));
        }
        attachment(res,name,size);
        return pipeline(stream,res);
      };
      if(body.ifRevision && store && !store.current(body))delete body.ifRevision;
      const send=result=>{
        if(store)result=store.record(body,result);
        return json(res,200,{...result,device});
      };
      if(remote) {
        const response=await forward(remote,path,{method:'POST',body,timeout:body.action==='setup'?180000:60000});
        if (body.action==='file' && response.ok && response.headers.get('content-type')==='application/octet-stream') {
          const name=decodeURIComponent(response.headers.get('x-desktop-name')||'');
          const size=Number(response.headers.get('content-length'));
          if (!name || /[\\/\x00-\x1f]/.test(name) || !Number.isSafeInteger(size) || size<1 || size>128*1024**2) {
            await response.body.cancel();
            throw issue('Invalid download from this device.');
          }
          return await download(name,size,response.body);
        }
        const result=await response.json();
        if (response.ok && result.device===body.device) return send(result);
        if (!response.ok && result.code==='desktop-chatgpt') throw issue(result.error,response.status);
        throw issue('Check the desktop integration and version on this device.',503);
      }
      const result=await local(body);
      if(result.bytes)return await download(result.name,result.bytes.length,[result.bytes]);
      return send(result);
    } catch (e) {
      if (res.headersSent) return res.destroy();
      const known = e.code==='desktop-chatgpt';
      json(res,known?e.status:503,{code:'desktop-chatgpt',error:known?e.message:
        'Cannot confirm the action. Check the selected Mac and refresh before trying again.'});
    }
  });
}
