import { assertModelRoute, routeForModel } from './model_catalog.js';
import { HELPER_MODEL, helperRoute } from './helper_model.js';
import { callProxyModel } from './agents/model.js';
import { waitingSummaryCall } from './summarize.js';
import { chat } from './llm.js';

// The worker's authenticated helper RPC, not the public CLI model API. Keep old and new
// worker runtimes compatible while a release rolls across devices.
export async function runWorkerHelper({ model, messages, options: suppliedOptions }) {
  const options = suppliedOptions || {};
  if (waitingSummaryCall(model, messages)) {
    return callProxyModel(helperRoute(), messages, { ...options, workload: 'background', retries: 0, timeoutMs: 30000 });
  }
  if (model === 'voice/' + HELPER_MODEL) {
    // Reuse the local voice transport (original style, admission / acknowledgement checks).
    // This lane name is not an independently discoverable model ID.
    const { port } = assertModelRoute(helperRoute());
    try {
      const { content } = await chat(messages, { temperature: options.temperature, max_tokens: options.maxTokens },
        [{ port, model }]);
      return { content, model: HELPER_MODEL };
    } catch (error) {
      if (error.noFallback) error.code = 'spark-voice-admission';
      throw error;
    }
  }
  return callProxyModel(routeForModel(model), messages, options);
}
