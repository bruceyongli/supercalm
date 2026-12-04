import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyCatalog, registerUserRoutes, routeForModel } from '../src/model_catalog.js';
import { HELPER_MODEL, HELPER_TARGET, helperModels, helperPort, isRetiredHelperModel, helperRoute, backgroundWireModel } from '../src/helper_model.js';
import { summarize, waitingSummaryCall } from '../src/summarize.js';
import { voiceChain, voiceApiTail } from '../src/llm.js';
import { runWorkerHelper } from '../src/worker_helper_calls.js';
import { controllerModel } from '../src/execution_model.js';

const old = 'claude-haiku-4-5', other = 'operator-chosen', calls = [];
const record = { category: 'decision', summary: 'Choose the rollout.', ask: 'One node or both?', stage: 'awaiting_approval' };
const servers = [];
async function endpoint(label, reply) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    calls.push({ label, path: req.url, model: body.model, lane: req.headers['x-spark-workload'], body });
    const [status, json] = reply(body);
    if (req.headers['x-spark-workload'] === 'voice') {
      res.setHeader('x-spark-workload', 'voice');
      res.setHeader('x-spark-queue-wait-ms', '0');
    }
    res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  servers.push(server); return server.address().port;
}
const env = { ...process.env };
const fixture = await mkdtemp(join(tmpdir(), 'aios-helper-model-'));
let db;
try {
  process.env.AIOS_DATA = join(fixture, 'data');
  process.env.AIOS_NO_LISTEN = '1';
  process.env.AIOS_TMUX = '/usr/bin/false';
  process.env.AIOS_PROXY_KEY = 'fixture-only';
  delete process.env.AIOS_MAP_GENERATE_TARGET;
  delete process.env.AIOS_BUILDER_MODEL;
  delete process.env.AIOS_EXECUTION_MODEL_URL;
  delete process.env.AIOS_SUMMARY_PORT;
  delete process.env.AIOS_SUMMARY_MODEL;
  let fail = false;
  const output = model => [200, { model, choices: [{ message: { content: JSON.stringify(record) } }] }];
  const spark = await endpoint('spark', body => fail ? [503, { error: { message: 'scheduler unavailable' } }] : output(body.model));
  const claude = await endpoint('claude', body => output(body.model));
  const api = await endpoint('configured', body => output(body.model));
  const map = await import('../src/session_map.js');
  const builder = await import('../src/agents/builder.js');
  ({ db } = await import('../src/store.js'));
  applyCatalog([
    { proxy: 'spark', port: spark, models: [{ id: HELPER_MODEL }], up: true },
    { proxy: 'claude', port: claude, models: [{ id: old }, { id: other }], up: true },
  ]);
  const screen = 'Implementation complete. Choose one node or both.';
  assert.equal(map.sessionMapOptions().defaults.generate, 'antigravity:gemini-pro-agent');
  assert.equal(builder.summary().defaultModel, 'gemini-pro-agent');
  assert.equal(calls.length, 0, 'reading options and catalog success do not start inference or promote Spark');
  assert.equal(backgroundWireModel(helperRoute(old)), 'background/' + HELPER_MODEL);
  assert.equal(backgroundWireModel(helperRoute(other)), other);
  const fresh = await summarize(screen);
  assert.equal(map.sessionMapOptions().defaults.generate, HELPER_TARGET);
  assert.equal(builder.meta.defaults.model, HELPER_MODEL);
  assert.deepEqual(fresh, { ...record, needsYou: true, model: HELPER_MODEL });
  assert.deepEqual([calls[0].label, calls[0].path, calls[0].model, calls[0].lane], ['spark', '/v1/chat/completions', HELPER_MODEL, 'background']);
  const messages = calls[0].body.messages;
  // The narrowly scoped bridge lets old workers transition before the next worker upgrade.
  assert.equal(waitingSummaryCall(old, messages), true);
  assert.equal(waitingSummaryCall(old, [{ role: 'user', content: screen }]), false);
  assert.equal(waitingSummaryCall(other, messages), false);
  assert.equal(routeForModel(old).proxy, 'claude', 'explicit Claude API calls retain identity');
  assert.equal((await runWorkerHelper({ model: old, messages })).model, HELPER_MODEL);
  assert.equal(calls.at(-1).lane, 'background');
  assert.equal((await runWorkerHelper({ model: 'voice/' + HELPER_MODEL, messages })).model, HELPER_MODEL);
  assert.deepEqual([calls.at(-1).model, calls.at(-1).lane, calls.at(-1).body.spark_response_style], [HELPER_MODEL, 'voice', 'original']);

  process.env.AIOS_SUMMARY_MODEL = 'claude:' + old + '-20251001';
  process.env.AIOS_SUMMARY_PORT = '8789';
  assert.equal((await summarize(screen)).model, HELPER_MODEL);
  assert.equal(calls.at(-1).label, 'spark', 'migrate model AND its historical port');
  delete process.env.AIOS_SUMMARY_PORT;
  process.env.AIOS_SUMMARY_MODEL = other;
  assert.equal((await summarize(screen)).model, other);
  assert.equal(calls.at(-1).label, 'claude');
  assert.equal(calls.at(-1).lane, undefined);
  delete process.env.AIOS_SUMMARY_MODEL;

  fail = true;
  const before = calls.length;
  await assert.rejects(summarize(screen), /scheduler unavailable/);
  assert.equal(map.sessionMapOptions().defaults.generate, 'antigravity:gemini-pro-agent');
  assert.equal(builder.meta.defaults.model, 'gemini-pro-agent');
  process.env.AIOS_BUILDER_MODEL = 'my-selected-model';
  assert.equal(builder.summary().defaultModel, 'my-selected-model', 'readiness never changes an explicit pin');
  assert.deepEqual(calls.slice(before).map(c => c.label), ['spark'], 'no retries or fallback to Claude on defer');
  await assert.rejects(runWorkerHelper({ model: 'voice/' + HELPER_MODEL, messages }),
    e => e.noFallback && e.code === 'spark-voice-admission');
  registerUserRoutes([old, 'configured-model'].map(id => ({ proxy: 'api', id, model: id, providerLabel: 'Custom', kind: 'openai', base: 'http://127.0.0.1:' + api, key: '' })));
  assert.equal((await summarize(screen)).model, 'configured-model', 'only the actual answering model is attributed');
  assert.deepEqual(calls.slice(-2).map(c => c.label), ['spark', 'configured']);
  assert.deepEqual(voiceApiTail().map(c => c.model), ['configured-model']);
  registerUserRoutes([]);

  const controller = await endpoint('controller', body => body.model.startsWith('voice/')
    ? [503, { error: 'Voice busy', code: 'spark-voice-admission' }]
    : [200, { model: HELPER_MODEL, content: JSON.stringify(record) }]);
  await writeFile(join(fixture, 'control-token'), 'fixture-node', { mode: 0o600 });
  process.env.AIOS_EXECUTION_ROOT = fixture;
  process.env.AIOS_EXECUTION_NODE = 'worker-fixture';
  process.env.AIOS_EXECUTION_MODEL_URL = 'http://127.0.0.1:' + controller + '/api/execution/model';
  assert.equal((await summarize(screen)).model, HELPER_MODEL);
  assert.deepEqual([calls.at(-1).label, calls.at(-1).model, calls.at(-1).path, calls.at(-1).body.options.workload], ['controller', HELPER_TARGET, '/api/execution/model', 'background']);
  await assert.rejects(controllerModel('voice/' + HELPER_MODEL, messages), e => e.noFallback && e.status === 503);
  assert.deepEqual(voiceChain('8789:' + old + ',8792:voice/' + HELPER_MODEL + ',api:other'),
    [{ port: 8792, model: 'voice/' + HELPER_MODEL }, { api: true, model: 'other' }]);
  assert.deepEqual(helperModels('claude:' + old + ',' + HELPER_MODEL + ',other'), [HELPER_MODEL, 'other']);
  assert.equal(helperPort({ proxy: 'claude', port: claude }, 1), 1);
  assert.equal(isRetiredHelperModel('claude-haiku-5-5'), false);
  assert.ok(!calls.some(c => isRetiredHelperModel(c.model)), 'no old model reached any upstream');
  console.log('Waiting summaries → Spark background; legacy model+port migrated; offline and explicit provider/worker paths verified.');
} finally {
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
  registerUserRoutes([]);
  db?.close();
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await rm(fixture, { recursive: true, force: true });
}
