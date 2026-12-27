import { fleetBody, fleetRequest } from '../fleet_transport.js';
import http from 'node:http';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { fleetKey, listProxyModels, routeForModel, assertModelRoute } from '../model_catalog.js';
import { controllerModel } from '../execution_model.js';
import { observeHelperAnswer } from '../helper_model.js';

// Shared proxy-model transport for panel agents. Consolidates the hand-rolled /v1/chat/completions
// callers (the old supervisor.js chat() + llm.js once()). Pure transport + parse: NO usage recording
// or capability checks here — those live in context.js so this stays reusable and store-free.

const CHAT_TIMEOUT_MS = Number(process.env.AIOS_AGENT_MODEL_TIMEOUT_MS || 90000);

// A route is a vision route if its provider/model can accept image_url content parts.
export function isVisionRoute(route) {
  const proxy = route?.proxy;
  if (proxy === 'api') return false; // user API providers: text-only transport in v1 (no image translation)
  const id = String(route?.model || route?.id || '').toLowerCase();
  if (['antigravity', 'gemini', 'codex', 'claude'].includes(proxy)) return true;
  if (proxy === 'aliyun') return /max|plus|-vl|vision|glm/.test(id); // glm-5.x is multimodal; images fail-soft upstream if not
  return false;
}

// Transient proxy/upstream failures: the proxy surfaces its own upstream error in the error envelope
// (e.g. "fetch failed" when the real model API briefly can't be reached), plus connection blips and
// 429/5xx. Retry these a couple of times so one hiccup doesn't fail a review/summary and stop the
// supervisor from sending.
const TRANSIENT_RX = /fetch failed|internal server error|\bterminated\b|timeout|timed out|ECONNREFUSED|ECONNRESET|socket hang up|EAI_AGAIN|network|temporarily|unavailable|overloaded|rate.?limit|\b(429|500|502|503|504)\b/i;
function isTransient(e) {
  return TRANSIENT_RX.test(String(e?.message || e || ''));
}

// ---- access-denied cooldown ------------------------------------------------------------------------
// A 403 from a route is a fleet ACCESS change (model de-escalated / upstream account rejected — e.g.
// "Antigravity loadCodeAssist failed (403)"), not a transient. Operator policy: switch models, never
// hammer or escalate. Remember the denial per route and fail fast for a window so fallback chains skip
// the dead hop instantly instead of re-burning it (and the logs) on every call.
const DENIED_COOLDOWN_MS = Number(process.env.AIOS_MODEL_DENIED_COOLDOWN_MS || 10 * 60 * 1000);
const deniedRoutes = new Map(); // key -> ts of the 403
const exactClaudeRoutes = new Set(); // fleet organization denial -> same exact model through AIOS OAuth
export function routeKeyOf(route) {
  return `${route?.proxy || route?.base || route?.port || '?'}:${route?.model || route?.id || '?'}`;
}
export function isRouteDenied(key) {
  const t = deniedRoutes.get(key);
  if (t == null) return false;
  if (Date.now() - t >= DENIED_COOLDOWN_MS) { deniedRoutes.delete(key); return false; }
  return true;
}
export function markRouteDenied(key) {
  if (!deniedRoutes.has(key)) console.error(`[aios] model route ${key} returned 403 — cooling down ${Math.round(DENIED_COOLDOWN_MS / 60000)}m (access change, not an error to retry)`);
  deniedRoutes.set(key, Date.now());
}
const DENIED_RX = /\b403\b|forbidden|permission[_ ]denied|access denied|not allowed for (?:this|the) organization/i;
export function isAccessDenied(e) {
  return DENIED_RX.test(String(e?.message || e || ''));
}

async function callExactClaudeOAuth(route, messages, opts) {
  const base = process.env.AIOS_CLAUDE_AGENT_BASE_URL
    || await import('../auth/index.js').then((auth) => auth.ensureShim());
  const tries = Math.max(0, opts.retries ?? 2);
  let lastErr;
  for (let i = 0; i <= tries; i++) {
    try {
      return await callApiProvider({ ...route, base, kind: 'anthropic', key: '' }, messages, opts);
    } catch (error) {
      lastErr = error;
      if (i < tries && isTransient(error)) {
        await delay(500 * (i + 1));
        continue;
      }
      throw error;
    }
  }
  throw lastErr;
}

// POST chat-completions to a resolved fleet route, retrying transient failures. `messages` may contain
// OpenAI-style multimodal content arrays (text + image_url). Returns { content, usage, raw, model }.
export async function callProxyModel(route, messages, opts = {}) {
  if (process.env.AIOS_EXECUTION_MODEL_URL) {
    try {
      const result = await controllerModel(route.id || route.model, messages, opts);
      observeHelperAnswer(route, result.model, result.content);
      return result;
    } catch (error) { observeHelperAnswer(route); throw error; }
  }
  assertModelRoute(route);
  const key = routeKeyOf(route);
  if (route?.proxy === 'claude' && exactClaudeRoutes.has(key)) {
    try {
      return await callExactClaudeOAuth(route, messages, opts);
    } catch (error) {
      if (isAccessDenied(error)) {
        exactClaudeRoutes.delete(key);
        markRouteDenied(key);
      }
      throw error;
    }
  }
  if (isRouteDenied(key)) throw new Error(`model access denied (cooling down after 403): ${key}`);
  const thread = {};
  const tries = Math.max(0, opts.retries ?? 2);
  let lastErr;
  for (let i = 0; i <= tries; i++) {
    try {
      return await callOnce(route, messages, opts, thread);
    } catch (e) {
      observeHelperAnswer(route);
      lastErr = e;
      if (isAccessDenied(e)) {
        // The shared Claude fleet transport can reject a valid Supercalm OAuth account at its
        // organization-policy layer even though Anthropic accepts the same exact model directly.
        // Preserve model identity and use AIOS's credential-injecting localhost shim; the caller
        // receives the real returned model ID and still fails closed on alias/substitution.
        if (route?.proxy === 'claude') {
          // Remember the fleet transport decision before awaiting the direct request. A transient
          // direct-path failure must not strand this exact model behind the fleet's 403 cooldown,
          // and concurrent callers that arrive after the denial must take the repaired path too.
          exactClaudeRoutes.add(key);
          markRouteDenied(key);
          try {
            return await callExactClaudeOAuth(route, messages, opts);
          } catch (fallbackError) {
            if (isAccessDenied(fallbackError)) exactClaudeRoutes.delete(key);
            throw fallbackError;
          }
        }
        markRouteDenied(key);
        throw lastErr;
      }
      if (i < tries && isTransient(e)) {
        await delay(500 * (i + 1));
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}

// ---- user API-provider transport (route.base set by model_providers.js) --------------------------
function flattenContent(c) {
  if (Array.isArray(c)) return c.map((p) => (p?.type === 'text' ? p.text : '')).filter(Boolean).join('\n');
  return String(c ?? '');
}
function postJson(base, path, headers, body, timeout) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + path);
    const mod = u.protocol === 'https:' ? https : http;
    const data = Buffer.from(JSON.stringify(body));
    const req = mod.request(
      { host: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': data.length, ...headers }, timeout },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          try { resolve({ status: res.statusCode, json: JSON.parse(raw), raw }); }
          catch { reject(new Error(`non-JSON response (HTTP ${res.statusCode})`)); }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('agent model timeout')));
    req.write(data);
    req.end();
  });
}
async function callApiProvider(route, messages, { temperature = 0.1, maxTokens = 4000, json = false } = {}) {
  if (route.kind === 'anthropic') {
    // native /v1/messages: split system, flatten multimodal to text (v1 transport is text-only)
    const system = messages.filter((m) => m.role === 'system').map((m) => flattenContent(m.content)).join('\n\n');
    const rest = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: flattenContent(m.content) }));
    const body = { model: route.model, max_tokens: maxTokens, temperature, ...(system ? { system } : {}), messages: rest.length ? rest : [{ role: 'user', content: '' }] };
    const headers = { ...(route.key ? { 'x-api-key': route.key } : {}), 'anthropic-version': '2023-06-01' };
    let response = await postJson(route.base, '/v1/messages', headers, body, CHAT_TIMEOUT_MS);
    // Some exact Claude models reject the otherwise-valid sampling field. Repair the request once
    // on the same model/transport; never turn a request-shape incompatibility into a model fallback.
    if (
      (response.json?.error || response.status >= 400)
      && /temperature.*(?:deprecated|unsupported|not (?:allowed|supported))/i.test(String(response.json?.error?.message || ''))
    ) {
      delete body.temperature;
      response = await postJson(route.base, '/v1/messages', headers, body, CHAT_TIMEOUT_MS);
    }
    const { status, json: env, raw } = response;
    if (env?.error || status >= 400) throw new Error(env?.error?.message || `HTTP ${status}`);
    const content = (env.content || []).map((b) => b.text || '').join('');
    const usage = env.usage ? { prompt_tokens: env.usage.input_tokens, completion_tokens: env.usage.output_tokens } : null;
    return { content, usage, raw, model: env.model || route.model };
  }
  // openai-compatible
  const body = { model: route.model, temperature, max_tokens: maxTokens, messages: messages.map((m) => ({ ...m, content: Array.isArray(m.content) ? flattenContent(m.content) : m.content })) };
  if (json) body.response_format = { type: 'json_object' };
  const { status, json: env, raw } = await postJson(route.base, '/v1/chat/completions', route.key ? { authorization: `Bearer ${route.key}` } : {}, body, CHAT_TIMEOUT_MS);
  if (env?.error || status >= 400) throw new Error(env?.error?.message || `HTTP ${status}`);
  const c = env.choices?.[0]?.message?.content ?? '';
  return { content: Array.isArray(c) ? flattenContent(c) : String(c || ''), usage: env.usage || null, raw, model: env.model || route.model };
}

function callOnce(route, messages, { temperature = 0.1, maxTokens = 4000, json = false, workload, timeoutMs } = {}, thread) {
  if (route?.base) return callApiProvider(route, messages, { temperature, maxTokens, json });
  return new Promise((resolve, reject) => {
    fleetKey().then((key) => {
      const body = { model: route.model, temperature, messages };
      if (route.proxy === 'codex') body.reasoning_effort = 'low';
      else body.max_tokens = maxTokens;
      // claude proxy doesn't take response_format; rely on the prompt + parseJsonObject salvage instead.
      if (json && route.proxy !== 'claude') body.response_format = { type: 'json_object' };
      if (route.proxy === 'aliyun') body.enable_search = false;
      const data = Buffer.from(JSON.stringify(fleetBody(route.port, body, thread)));
      const req = fleetRequest(
        {
          port: route.port,
          path: '/v1/chat/completions',
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': data.length, authorization: `Bearer ${key}`,
            ...(route.proxy === 'spark' && workload === 'background' ? { 'X-Spark-Workload': 'background' } : {}) },
          timeout: Number(timeoutMs) > 0 ? Math.min(Number(timeoutMs), CHAT_TIMEOUT_MS) : CHAT_TIMEOUT_MS,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let env;
            try {
              env = JSON.parse(raw);
            } catch {
              return reject(new Error('model returned a non-JSON envelope'));
            }
            if (env.error || res.statusCode >= 400) return reject(new Error(env.error?.message || `HTTP ${res.statusCode}`));
            const c = env.choices?.[0]?.message?.content ?? env.choices?.[0]?.text ?? '';
            const content = Array.isArray(c) ? c.map((p) => p.text || '').join('\n') : String(c || '');
            observeHelperAnswer(route, env.model, content);
            resolve({ content, usage: env.usage || null, raw, model: env.model || route.model });
          });
        }
      );
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('agent model timeout')));
      req.write(data);
      req.end();
    }, reject);
  });
}

// De-duped list of available chat models from the live catalog, with grouping + vision metadata.
// Shared by agents that expose a model picker (supervisor, builder).
export function curatedModels(defaultModel) {
  const seen = new Set();
  const out = [];
  for (const m of listProxyModels({ liveOnly: true })) {
    if ((m.kind || 'chat') !== 'chat' || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push({
      id: m.id,
      label: m.label,
      modelLabel: m.modelLabel,
      provider: m.provider,
      providerLabel: m.providerLabel,
      vision: m.vision ?? isVisionRoute(routeForModel(m.id)),
    });
  }
  if (defaultModel && !seen.has(defaultModel)) {
    const r = routeForModel(defaultModel);
    out.unshift({
      id: defaultModel,
      label: r.providerLabel ? `${r.providerLabel} / ${r.label}` : defaultModel,
      modelLabel: r.label || defaultModel,
      provider: r.proxy,
      providerLabel: r.providerLabel || r.proxy,
      vision: r.vision ?? isVisionRoute(r),
    });
  }
  return out;
}

// Extract the first balanced {...} object from model output (tolerates code fences + reasoning prose).
export function parseJsonObject(s) {
  const text = String(s || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(text);
  } catch {}
  const i = text.indexOf('{');
  if (i < 0) throw new Error('model did not return a JSON object');
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let j = i; j < text.length; j++) {
    const ch = text[j];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(text.slice(i, j + 1));
  }
  throw new Error('model returned an unterminated JSON object');
}
