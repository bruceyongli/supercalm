import { fleetBody, fleetRequest } from './fleet_transport.js';
import { fleetKey, userRoutes, routeForModel } from './model_catalog.js';
import { callProxyModel, isRouteDenied, markRouteDenied, isAccessDenied } from './agents/model.js';
import { HELPER_MODEL, isRetiredHelperModel } from './helper_model.js';

// Local-proxy voice brain. Spark leads on its acknowledged, reserved voice lane; ordinary
// streaming alone never declares this workload. Provider-diverse fallbacks retain the same
// grounded JSON/action harness and explicit confirmation-before-delivery contract.
// Override the chain with AIOS_VOICE_CHAIN ("port:model,port:model,...").
export const SPARK_VOICE_ENTRY = `8792:voice/${HELPER_MODEL}`;
export function voiceChain(config) {
  const chain = new Map();
  for (const raw of String(config).split(',').map(s => s.trim()).filter(Boolean)) {
    const entry = isRetiredHelperModel(raw) ? SPARK_VOICE_ENTRY : raw;
    const [head, ...rest] = entry.split(':');
    const hop = /^\d+$/.test(head) ? { port: Number(head), model: rest.join(':') }
      : { api: true, model: head === 'api' ? rest.join(':') : entry };
    if (hop.model) chain.set(`${hop.port || 'api'}:${hop.model}`, hop);
  }
  return [...chain.values()];
}
export const VOICE_CHAIN = voiceChain(process.env.AIOS_VOICE_CHAIN ||
  `${SPARK_VOICE_ENTRY},8788:gpt-5.6-luna,8790:kimi-k2.6`);

export function voiceApiTail() {
  return userRoutes().filter(r => !isRetiredHelperModel(r.model) && !isRetiredHelperModel(r.id))
    .slice(0, 2).map(r => ({ api: true, model: r.id }));
}

// No fleet? The voice/summary brains still need to think: user API providers (Auth & Models page)
// ride as the chain's tail, resolved at CALL time so providers added later are picked up live.
// Deduplicated against models already in the chain (a tail twin would double latency + spend).
function withUserTail(chain) {
  if (chain !== VOICE_CHAIN) return chain; // explicit chains are the caller's business
  const have = new Set(chain.map((e) => e.model));
  const tail = voiceApiTail().filter((e) => !have.has(e.model));
  return tail.length ? [...chain, ...tail] : chain;
}

async function once(port, model, messages, { temperature, thread, max_tokens = 700, timeout_ms = 45000, signal } = {}) {
  if (process.env.AIOS_EXECUTION_MODEL_URL) {
    const { controllerModel } = await import('./execution_model.js');
    return (await controllerModel(model, messages, { temperature, maxTokens: max_tokens })).content;
  }
  const key = await fleetKey(); // the proxy fleet rejects keyless calls
  return new Promise((resolve, reject) => {
    const voice = model.startsWith('voice/');
    const data = Buffer.from(JSON.stringify(fleetBody(port, { model: voice ? model.slice(6) : model, messages, temperature, max_tokens,
      ...(voice ? { spark_response_style: 'original' } : {}) }, thread)));
    const req = fleetRequest(
      { port, path: '/v1/chat/completions', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': data.length, authorization: `Bearer ${key}`,
        ...(voice ? { 'X-Spark-Workload': 'voice' } : {}) }, timeout: timeout_ms },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const env = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (res.statusCode >= 400) return reject(Object.assign(new Error(env.error?.message || `llm HTTP ${res.statusCode}`),
              voice && [429, 503].includes(res.statusCode) ? { noFallback: true, status: res.statusCode } : {}));
            if (voice && (res.headers['x-spark-workload'] !== 'voice' || res.headers['x-spark-queue-wait-ms'] == null)) {
              return reject(new Error('voice lane was not acknowledged'));
            }
            const content = env.choices?.[0]?.message?.content;
            if (!content) return reject(new Error(env.error?.message || 'no content'));
            resolve(content);
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', error => reject(Object.assign(error, voice ? { noFallback: true } : {})));
    req.on('timeout', () => req.destroy(new Error('llm timeout'))); // socket-inactivity bound, NOT a total deadline — callers with a hard budget pass `signal`
    if (signal) {
      const onAbort = () => req.destroy(new Error('llm aborted (budget)'));
      signal.aborted ? onAbort() : signal.addEventListener('abort', onAbort, { once: true });
    }
    req.write(data);
    req.end();
  });
}

// Try ONE chain entry: fleet port → once(); user API provider → its catalog route. The single
// dispatch point both chat() and chatJson() share — chatJson used to destructure {port,model} and
// silently sent api entries to port undefined. NB callProxyModel has no abort signal; api-tail
// attempts are bounded only by their own internal timeouts.
async function callEntry(entry, messages, opts = {}) {
  if (entry.api) {
    const r = routeForModel(entry.model);
    if (!r?.base) throw new Error('no API route for ' + entry.model);
    const out = await callProxyModel(r, messages, { temperature: opts.temperature ?? 0.3, maxTokens: opts.max_tokens ?? 700, retries: 0 });
    return out.content;
  }
  return once(entry.port, entry.model, messages, opts);
}

// Try each model in the chain until one returns content. Returns { content, model }.
// `callFn` is a test seam (defaults to the real dispatcher).
export async function chat(messages, opts = {}, chain = VOICE_CHAIN, callFn = callEntry) {
  let lastErr;
  for (const entry of withUserTail(chain)) {
    // a hop that 403'd recently is an ACCESS change (de-escalated model) — skip it silently instead of
    // re-burning the call + a log line on every chat (the gemini hop alone produced thousands of
    // "loadCodeAssist failed (403)" lines while the fleet had antigravity de-escalated)
    const key = entry.api ? `api:${entry.model}` : `${entry.port}:${entry.model}`;
    if (isRouteDenied(key)) { lastErr = lastErr || new Error(`model access denied (cooldown): ${key}`); continue; }
    try {
      return { content: await callFn(entry, messages, opts), model: entry.model };
    } catch (e) {
      lastErr = e;
      if (e.noFallback) throw e; // a saturated voice lane must not trigger an unrequested model swap
      if (isAccessDenied(e)) markRouteDenied(key);
      console.error(`[aios] llm ${entry.model}@${entry.api ? 'api' : entry.port} failed: ${e.message}`);
      if (opts.signal?.aborted) break; // budget blown — don't burn the rest of the chain
    }
  }
  throw lastErr || new Error('no models available');
}

// Extract the first balanced {...} object (ignores reasoning/prose around it; the old
// greedy /\{[\s\S]*\}/ over-grabbed when models emit thinking text containing braces).
function firstJsonObject(s) {
  const i = s.indexOf('{');
  if (i < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return s.slice(i, j + 1);
  }
  return null; // unbalanced (truncated)
}

// Parse a JSON object from model output. Tolerates code fences, reasoning prefixes,
// AND truncated/malformed JSON (salvages say/action/message via regex).
export function parseJson(content) {
  const c = String(content).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const obj = firstJsonObject(c);
  if (obj) {
    try {
      return JSON.parse(obj);
    } catch {}
  }
  const grab = (k) => {
    const mm = c.match(new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
    if (!mm) return undefined;
    try { return JSON.parse('"' + mm[1] + '"'); } catch { return mm[1]; }
  };
  const say = grab('say');
  const action = (c.match(/"action"\s*:\s*"(\w+)"/) || [])[1];
  const message = grab('message');
  if (say != null || action) return { say, action, message };
  throw new Error('unparseable model JSON');
}

// Like chat(), but requires valid JSON — falls through the chain if a model returns
// junk, so an unreliable primary can't break the flow. Returns { obj, model }.
// Same dispatcher as chat(): api entries and the user-provider tail work here too.
export async function chatJson(messages, opts = {}, chain = VOICE_CHAIN, callFn = callEntry) {
  let lastErr;
  for (const entry of withUserTail(chain)) {
    const key = entry.api ? `api:${entry.model}` : `${entry.port}:${entry.model}`;
    if (isRouteDenied(key)) { lastErr = lastErr || new Error(`model access denied (cooldown): ${key}`); continue; }
    try {
      const content = await callFn(entry, messages, opts);
      return { obj: parseJson(content), model: entry.model };
    } catch (e) {
      lastErr = e;
      if (e.noFallback) throw e;
      if (isAccessDenied(e)) markRouteDenied(key);
      console.error(`[aios] llm ${entry.model}@${entry.api ? 'api' : entry.port}: ${e.message}`);
      if (opts.signal?.aborted) break; // budget blown — don't burn the rest of the chain
    }
  }
  throw lastErr || new Error('no models available');
}
