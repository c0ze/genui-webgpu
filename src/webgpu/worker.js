// Dedicated module worker hosting one WebLLM engine, off the page's thread.
// The page talks to it with WebLLM's own CreateWebWorkerMLCEngine client.
//
// The WebLLM build is configurable: new URL("./worker.js?webllm=<url>", ...).
// Messages that arrive while that module is still downloading are queued and
// replayed in order, so the page can start loading the model immediately.
const DEFAULT_WEBLLM_URL = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm";

function webllmUrl() {
  const asked = new URL(self.location.href).searchParams.get("webllm");
  if (!asked) return DEFAULT_WEBLLM_URL;
  const url = new URL(asked, self.location.href);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`webllm URL must be http(s): ${asked}`);
  return url.href;
}

const pending = [];
let handler = null;

self.onmessage = (msg) => {
  if (handler) handler.onmessage(msg);
  else pending.push(msg);
};

import(webllmUrl())
  .then(({ WebWorkerMLCEngineHandler }) => {
    handler = new WebWorkerMLCEngineHandler();
    for (const msg of pending.splice(0)) handler.onmessage(msg);
  })
  .catch((err) => {
    // Surface as a worker error event; the page side rejects its load().
    setTimeout(() => { throw err; });
  });
