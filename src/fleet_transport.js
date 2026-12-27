// Only the controller on its reserved trusted LAN uses plaintext Spark HTTP.
// Remote workers normally call the controller. Other installations, cloud ports
// and the explicit compatibility switch keep the existing loopback transport.
import { hostname, networkInterfaces } from 'node:os';
import { randomUUID } from 'node:crypto';
import http from 'node:http';

const spark = '192.168.31.73';
const controller = /^bb1s-mbp(?:\.|$)/i.test(hostname());
export function fleetHost(port) {
  if (Number(port) === 8792 && controller && process.env.AIOS_SPARK_ROUTE !== 'loopback'
    && Object.values(networkInterfaces()).flat().some(i => i.address === '192.168.31.32')) return spark;
  return '127.0.0.1';
}
export function fleetOrigin(port) {
  if (!Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535) throw Error('Invalid fleet port');
  return `http://${fleetHost(port)}:${Number(port)}`;
}

// A server-owned thread object shares its random salt only for its lifetime.
// Unscoped CLI calls and independent jobs get isolated salts. Never trust
// client-supplied salts, session names or message content as identity.
const salts = new WeakMap();
export function fleetBody(port, body, thread) {
  if (Number(port) !== 8792) return body;
  if (body.model === 'omni-voice') {
    const { cache_salt, ...conversation } = body;
    return conversation;
  }
  if (thread && !salts.has(thread)) salts.set(thread, randomUUID());
  return { ...body, cache_salt: thread ? salts.get(thread) : randomUUID() };
}

export function checkIngress(host, ingress) {
  if (host === spark && ingress !== 'lan') throw Error('Spark did not confirm LAN ingress');
}

export async function fleetFetch(url, options = {}, fetcher = fetch) {
  const response = await fetcher(url, { ...options, redirect: 'error' });
  try { checkIngress(new URL(url).hostname, response.headers?.get?.('x-spark-ingress')); }
  catch (error) { await response.body?.cancel(); throw error; }
  return response;
}

export function fleetRequest(options, onResponse) {
  const host = fleetHost(options.port);
  const req = http.request({ ...options, host }, res => {
    try { checkIngress(host, res.headers['x-spark-ingress']); }
    catch (error) { res.resume(); req.destroy(error); return; }
    onResponse(res);
  });
  return req;
}
