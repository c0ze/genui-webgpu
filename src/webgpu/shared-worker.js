// One WebLLM engine per origin, shared by every tab and every <gen-ui> element.
//
// A 1 GB model loaded twice is 2 GB of GPU memory and two downloads racing for
// the same Cache Storage entries. This SharedWorker holds a single MLCEngine;
// each connected page talks to it over its own MessagePort and every engine
// call is serialized through one queue, so two elements asking at once never
// interleave inside the engine.
//
// Protocol (page -> worker), each request carries an `id` echoed in the reply:
//   { id, type: "hello" }
//   { id, type: "load",     modelId, appConfig, webllmUrl? }
//   { id, type: "complete", modelId, appConfig, request }
//   { id, type: "status" }
//   { id, type: "reset" }      the engine is broken: close this worker
//   {     type: "detach" }     the page is going away
// Replies: { id, ok: true, value } | { id, ok: false, error: { name, message } }
// Broadcasts: { type: "progress", report } | { type: "closing", reason }
const DEFAULT_WEBLLM_URL = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm";

const ports = new Set();
let lib = null;
let libUrl = null;
let engine = null;
let modelId = null;
let busy = 0;
let chain = Promise.resolve();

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
  const fromQuery = new URL(self.location.href).searchParams.get("webllm");
  const raw = asked || fromQuery || DEFAULT_WEBLLM_URL;
  const url = new URL(raw, self.location.href);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`webllm URL must be http(s): ${raw}`);
  return url.href;
}

async function webllm(asked) {
  // One WebLLM build per worker: the first page to load a model picks it.
  if (lib) return lib;
  libUrl = resolveUrl(asked);
  lib = await import(libUrl);
  return lib;
}

async function ensureModel(wantId, appConfig, asked) {
  const mod = await webllm(asked);
  const initProgressCallback = (report) => broadcast({ type: "progress", modelId: wantId, report });
  if (!engine) {
    engine = new mod.MLCEngine({ appConfig, initProgressCallback });
  } else {
    if (appConfig && typeof engine.setAppConfig === "function") engine.setAppConfig(appConfig);
    if (typeof engine.setInitProgressCallback === "function") engine.setInitProgressCallback(initProgressCallback);
  }
  if (modelId !== wantId) {
    modelId = null;
    await engine.reload(wantId);
    modelId = wantId;
  }
  return { modelId };
}

const errorOf = (err) => ({
  name: (err && err.name) || "Error",
  message: err && err.message ? err.message : String(err),
});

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
        reply(true, { modelId, webllmUrl: libUrl, ports: ports.size, busy, webgpu: !!(self.navigator && self.navigator.gpu) });
        return;
      case "load":
        reply(true, await serialize(() => ensureModel(msg.modelId, msg.appConfig, msg.webllmUrl)));
        return;
      case "complete": {
        const value = await serialize(async () => {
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
        self.close();
        return;
      case "detach":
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

self.onconnect = (event) => {
  const port = event.ports[0];
  ports.add(port);
  port.onmessage = (e) => handle(port, e.data);
  port.start();
};
