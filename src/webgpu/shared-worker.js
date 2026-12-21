// One WebLLM engine per origin, shared by every tab and every <gen-ui> element.
//
// A 1 GB model loaded twice is 2 GB of GPU memory and two downloads racing for
// the same Cache Storage entries. This SharedWorker holds a single MLCEngine;
// each connected page talks to it over its own MessagePort and every engine
// call is serialized through one queue, so two elements asking at once never
// interleave inside the engine.
//
// The WebLLM build is bound to the worker's script URL (?webllm=<url>, plus
// &trust=any when the page opted out of the origin allowlist), so pages asking
// for different builds get different workers. The URL is validated before any
// import(): same origin as this script, or https on jsDelivr, esm.sh or unpkg.
//
// Protocol (page -> worker), each request carries an `id` echoed in the reply:
//   { id, type: "hello" }
//   { id, type: "load",     modelId, appConfig, webllmUrl? }
//   { id, type: "complete", modelId, appConfig, webllmUrl?, request }
//   { id, type: "status" }
//   {     type: "cancel", ref }  skip a "complete" that is still queued
//   { id, type: "reset" }      the engine is broken: close this worker
//   {     type: "detach" }     the page is going away
// Replies: { id, ok: true, value } | { id, ok: false, error: { name, message } }
// To the asking page only: { type: "started", ref } when its "complete" leaves
// the queue, so the page starts its answer timeout then: a long wait behind
// other tabs is never mistaken for a dead worker (and never resets it).
// Broadcasts: { type: "progress", report } | { type: "closing", reason }
//
// A model is reloaded when its id OR the hash of its effective appConfig entry
// (weights URL, model library, overrides) changes, so a page that points the
// same model id at new weights never gets the old ones.
import { checkWebllmUrl, modelConfigHash } from "./config.js";

export const DEFAULT_WEBLLM_URL = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm";

const errorOf = (err) => ({
  name: (err && err.name) || "Error",
  message: err && err.message ? err.message : String(err),
});

/**
 * The worker's state machine, independent of the SharedWorker global so it can
 * be exercised in Node. `scope` needs `location.href`, optionally `navigator`
 * and `close()`.
 */
export function createSharedHost(scope, { importModule = (url) => import(url) } = {}) {
  const ports = new Set();
  let lib = null;
  let libUrl = null;
  let engine = null;
  let modelId = null;
  let configHash = null;
  let busy = 0;
  let chain = Promise.resolve();
  // Per page: ids of "complete" requests still waiting in the queue.
  const queued = new WeakMap();
  const detached = new WeakSet();
  const queueOf = (port) => {
    let q = queued.get(port);
    if (!q) { q = new Set(); queued.set(port, q); }
    return q;
  };

  // The build this worker may run: fixed by its script URL, checked once.
  const here = new URL(scope.location.href);
  const trustAny = here.searchParams.get("trust") === "any";
  let boundUrl = null;
  let boundError = null;
  try {
    boundUrl = checkWebllmUrl(here.searchParams.get("webllm") || DEFAULT_WEBLLM_URL, { base: here.href, allowUntrusted: trustAny });
  } catch (err) {
    boundError = err;
  }

  function serialize(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(() => {}, () => {});
    return run;
  }

  function broadcast(msg) {
    for (const port of ports) {
      try { port.postMessage(msg); } catch { ports.delete(port); }
    }
  }

  function resolveUrl(asked) {
    if (boundError) throw boundError;
    if (asked) {
      // A page may restate the build, never switch it: that needs a new worker.
      const want = checkWebllmUrl(asked, { base: here.href, allowUntrusted: trustAny });
      if (want !== boundUrl) throw new Error(`this shared engine runs ${boundUrl}, not ${want}`);
    }
    return boundUrl;
  }

  async function webllm(asked) {
    const url = resolveUrl(asked);
    if (lib) return lib;
    const mod = await importModule(url);
    lib = mod;
    libUrl = url;
    return lib;
  }

  async function ensureModel(wantId, appConfig, asked) {
    if (!wantId) throw new Error("no model id");
    const mod = await webllm(asked);
    const wantHash = modelConfigHash(appConfig, wantId);
    const initProgressCallback = (report) => broadcast({ type: "progress", modelId: wantId, report });
    if (!engine) {
      engine = new mod.MLCEngine({ appConfig, initProgressCallback });
    } else {
      if (appConfig && typeof engine.setAppConfig === "function") engine.setAppConfig(appConfig);
      if (typeof engine.setInitProgressCallback === "function") engine.setInitProgressCallback(initProgressCallback);
    }
    if (modelId !== wantId || configHash !== wantHash) {
      modelId = null;
      configHash = null;
      await engine.reload(wantId);
      modelId = wantId;
      configHash = wantHash;
    }
    return { modelId, modelConfigHash: configHash };
  }

  async function handle(port, msg) {
    if (!msg || typeof msg !== "object") return;
    const { id, type } = msg;
    const reply = (ok, payload) => {
      try { port.postMessage(ok ? { id, ok: true, value: payload } : { id, ok: false, error: errorOf(payload) }); }
      catch { ports.delete(port); }
    };
    try {
      switch (type) {
        case "hello":
        case "status":
          reply(true, {
            modelId,
            modelConfigHash: configHash,
            webllmUrl: libUrl || boundUrl,
            ports: ports.size,
            busy,
            webgpu: !!(scope.navigator && scope.navigator.gpu),
            queueEvents: true,
          });
          return;
        case "load":
          reply(true, await serialize(() => ensureModel(msg.modelId, msg.appConfig, msg.webllmUrl)));
          return;
        case "complete": {
          const waiting = queueOf(port);
          waiting.add(id);
          const value = await serialize(async () => {
            // Cancelled while queued, or the page left: skip the work.
            if (!waiting.delete(id)) throw Object.assign(new Error("cancelled while queued"), { name: "AbortError" });
            if (detached.has(port)) throw Object.assign(new Error("the page detached while queued"), { name: "AbortError" });
            try { port.postMessage({ type: "started", ref: id }); } catch { /* reply() notices a closed port */ }
            busy++;
            try {
              await ensureModel(msg.modelId, msg.appConfig, msg.webllmUrl);
              return await engine.chat.completions.create(msg.request);
            } finally { busy--; }
          });
          reply(true, JSON.parse(JSON.stringify(value)));
          return;
        }
        case "reset":
          // xgrammar's WebAssembly heap cannot be recovered after an Abort():
          // tell every page, then let the browser discard this worker.
          // close() sets the closing flag at once, so a page reconnecting with
          // the same name gets a brand-new worker, never this dying one.
          reply(true, { closing: true });
          broadcast({ type: "closing", reason: msg.reason || "reset" });
          if (typeof scope.close === "function") scope.close();
          return;
        case "cancel":
          queueOf(port).delete(msg.ref);
          return;
        case "detach":
          detached.add(port);
          ports.delete(port);
          try { port.close(); } catch { /* already closed */ }
          return;
        default:
          reply(false, new Error(`unknown request: ${type}`));
      }
    } catch (err) {
      reply(false, err);
    }
  }

  function connect(port) {
    ports.add(port);
    port.onmessage = (e) => handle(port, e.data);
    if (typeof port.start === "function") port.start();
  }

  return {
    handle,
    connect,
    get ports() { return ports; },
    get state() { return { modelId, modelConfigHash: configHash, webllmUrl: libUrl || boundUrl, busy }; },
  };
}

// Wire up only inside a real SharedWorker (importing this module elsewhere,
// e.g. in tests, has no side effects).
if (typeof SharedWorkerGlobalScope !== "undefined" && typeof self !== "undefined" && self instanceof SharedWorkerGlobalScope) {
  const host = createSharedHost(self);
  self.onconnect = (event) => host.connect(event.ports[0]);
}
