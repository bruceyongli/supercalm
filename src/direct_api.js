import { route, json, readBody } from './server.js';
import { PORT } from './config.js';
import { authorizeDeviceSetup } from './execution_pair_authority.js';
import { createDirectHost } from './direct_peer.js';
import { registerScreen } from './screen_share.js';
import { EXECUTION_NODE } from './execution_identity.js';

if(EXECUTION_NODE==='local')registerScreen({route,json,readBody});

const endpoint = createDirectHost(PORT);
let negotiating = 0;
route('POST', '/api/direct/offer', async (req, res) => {
  if (req.headers['x-supercalm-direct'] !== '1' || req.headers['sec-fetch-site'] !== 'same-origin')
    return json(res, 403, { error: 'Private browser required' });
  if (negotiating >= 3) return json(res, 429, { error: 'Direct setup busy' });
  negotiating++;
  try {
    // Validate the real browser / tailscaled process, private Serve routing and
    // operator identity. A local worker forwarding headers cannot grant access.
    try { await authorizeDeviceSetup(req); }
    catch { return json(res, 403, { error: 'Operator browser required' }); }
    const offer = JSON.parse((await readBody(req, 32768)).toString('utf8'));
    if (offer?.type !== 'offer') return json(res, 400, { error: 'Invalid offer' });
    json(res, 200, await endpoint.answer(offer));
  } catch { json(res, 503, { error: 'Direct endpoint unavailable' }); }
  finally { negotiating--; }
});
