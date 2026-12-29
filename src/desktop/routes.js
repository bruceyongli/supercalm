// Keep desktop data out of the global session lists, terminal recovery and
// /api/session/:id forwarding. A worker cannot grant itself operator access.
import { pipeline } from 'node:stream/promises';
import { authorizeDesktop } from '../execution_pair_authority.js';
import { executionNode, nodeResponse } from '../execution_transport.js';
import { EXECUTION_NODE } from '../execution_identity.js';
import { fileDisposition } from '../util.js';
import { issue } from './access.js';
import { chatGPT } from './sessions.js';

const path = '/api/desktop/chatgpt';
function attachment(res, name, size) {
  res.writeHead(200, {
    'content-type':'application/octet-stream', 'content-length':size,
    'content-disposition':fileDisposition(name,{download:true}),
    'x-desktop-name':encodeURIComponent(name),
    'x-content-type-options':'nosniff', 'content-security-policy':"default-src 'none'; sandbox",
    'cache-control':'private, no-store',
  });
}
export function registerDesktop({route, json, readBody, workerAuthorized, authorize=authorizeDesktop,
  local=chatGPT, node=EXECUTION_NODE, resolveDevice=executionNode, forward=nodeResponse}) {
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
      if (node==='local' && body.device!==node) {
        const response=await forward(resolveDevice(body.device),path,{method:'POST',body,timeout:body.action==='setup'?180000:60000});
        if (body.action==='file' && response.ok && response.headers.get('content-type')==='application/octet-stream') {
          const name=decodeURIComponent(response.headers.get('x-desktop-name')||'');
          const size=Number(response.headers.get('content-length'));
          if (!name || /[\\/\x00-\x1f]/.test(name) || !Number.isSafeInteger(size) || size<1 || size>128*1024**2) {
            await response.body.cancel();
            throw issue('Invalid download from this device.');
          }
          attachment(res,name,size);
          return await pipeline(response.body,res);
        }
        const result=await response.json();
        if (response.ok && result.device===body.device) return json(res,200,result);
        if (!response.ok && result.code==='desktop-chatgpt') throw issue(result.error,response.status);
        throw issue('Check the desktop integration and version on this device.',503);
      }
      if (body.device!==node) throw issue('Check the selected device.',400);
      const result=await local(body);
      if (result.bytes) {
        attachment(res,result.name,result.bytes.length);
        return res.end(result.bytes);
      }
      json(res,200,{...result,device:node});
    } catch (e) {
      if (res.headersSent) return res.destroy();
      const known = e.code==='desktop-chatgpt';
      json(res,known?e.status:503,{code:'desktop-chatgpt',error:known?e.message:
        'Cannot confirm the action. Check the selected Mac and refresh before trying again.'});
    }
  });
}
