import { Worker } from 'node:worker_threads';

// One read-only worker per controller. A failed or slow history lookup cannot
// block recognition or prevent a reply from the current Story.
export function createHistorySearch(path) {
  let worker, next = 0, idle;
  const pending = new Map();
  function close() {
    clearTimeout(idle);
    const previous = worker;
    worker = null;
    for (const finish of [...pending.values()]) finish(null);
    return previous?.terminate();
  }
  function query(scope, question = '', last = '') {
    if (!scope.projectId || pending.size >= 10) return Promise.resolve(null);
    if (!worker) {
      const thread = worker = new Worker(new URL('./voice_history_worker.js', import.meta.url), { workerData: path, execArgv: [] });
      thread.on('message', ({ id, result }) => pending.get(id)?.(result));
      const failed = () => { if (thread === worker) close(); };
      thread.on('error', failed);
      thread.on('exit', failed);
    }
    clearTimeout(idle);
    idle = setTimeout(close, 60000).unref();
    return new Promise(resolve => {
      const id = ++next;
      const timer = setTimeout(() => pending.get(id)?.(null), 1500);
      pending.set(id, result => { pending.delete(id); clearTimeout(timer); resolve(result); });
      worker.postMessage({ id, scope, question: question.slice(0, 2300), last: last.slice(0, 500) });
    });
  }
  return { query, close };
}

export function projectLookup(search, item) {
  const scope = { projectId: item.projectId, sessionId: item.sessionId, before: item.reportTs };
  let previous, timer;
  function request(question, last) {
    const key = JSON.stringify([question, last]);
    if (previous?.key === key && Date.now() - previous.at < 5000) return previous.result;
    const result = search.query(scope, question, last);
    previous = { key, result, at: Date.now() };
    return result;
  }
  return {
    warm() { return request('', ''); },
    // Drafts are local search keys only. No model, feedback or UI action runs.
    preview(text, last) {
      clearTimeout(timer);
      if (text.trim().length >= 2) timer = setTimeout(() => request(text.trim(), last), 100);
    },
    async final(question, last) {
      clearTimeout(timer);
      let timeout;
      try {
        return await Promise.race([request(question, last), new Promise(resolve => {
          timeout = setTimeout(() => resolve(null), 650);
        })]);
      } finally { clearTimeout(timeout); previous = null; }
    },
    dispose() { clearTimeout(timer); previous = null; },
  };
}
