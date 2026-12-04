import { MODEL_ALIASES, routeForModel } from './model_catalog.js';

// Defaults for AIOS's own text helpers, not the model catalog or the coding CLI.
// Historical receipts and explicit provider API requests must retain their actual model identity.
export const HELPER_MODEL = 'qwen38-flash-next-nvfp4';
export const HELPER_TARGET = `spark:${HELPER_MODEL}`;

// Single-model tools have no fallback. Switch their *unconfigured* default after an actual
// Spark answer, not on a /models listing (the proxy serves that from cache when vLLM is down).
// Passive and process-local: opening a picker never starts inference or sends project data.
let lastGoodAnswer = 0;
export function observeHelperAnswer(route, returnedModel, content) {
  if (route?.proxy !== 'spark' || ![HELPER_MODEL, 'background/' + HELPER_MODEL].includes(route.model)) return;
  lastGoodAnswer = returnedModel === HELPER_MODEL && typeof content === 'string' && content.trim() ? Date.now() : 0;
}
export function availableHelperDefault(previous, configured) {
  if (String(configured ?? '').trim()) return helperModel(configured);
  return lastGoodAnswer && Date.now() - lastGoodAnswer < 60 * 60 * 1000 ? HELPER_MODEL : previous;
}

export function isRetiredHelperModel(value) {
  const id = String(value ?? '').trim().split(/[:/]/).at(-1);
  return /^claude-haiku-4-5(?:-\d{8})?$/i.test(id?.toLowerCase() === 'haiku' ? MODEL_ALIASES.haiku : id);
}

export function helperModel(value) {
  const id = String(value ?? '').trim();
  return !id || isRetiredHelperModel(id) ? HELPER_MODEL : id;
}

export function helperModels(csv, ...first) {
  const ids = [...first, ...String(csv ?? '').split(',')].map(s => String(s ?? '').trim()).filter(Boolean);
  return [...new Set(ids.map(helperModel))];
}

export function helperRoute(value) {
  const id = helperModel(value);
  return routeForModel(id === HELPER_MODEL ? HELPER_TARGET : id);
}

// Raw chat clients can select Spark's yielding lane via the model prefix. Only the wire
// name changes; provenance and pricing keep the actual model ID.
export function backgroundWireModel(route) {
  return route.proxy === 'spark' ? 'background/' + route.model.replace(/^(?:background|interactive|voice)\//, '') : route.model;
}

// Old installations pinned BOTH the Haiku ID and the Claude port. A custom test/sidecar
// port is valid, but selecting Spark must never send a request to the retired Claude port.
export function helperPort(route, override) {
  const port = Number(override);
  return route.proxy === 'spark' && port === 8789 ? route.port : port || route.port;
}
