// Dedicated module worker hosting one WebLLM engine, off the page's thread.
// The page talks to it with WebLLM's own CreateWebWorkerMLCEngine client.
//
// The WebLLM build is configurable: new URL("./worker.js?webllm=<url>", ...),
// with &trust=any when the page opted out of the origin allowlist. The URL is
// validated before import(): same origin as this script, or https on jsDelivr,
// esm.sh or unpkg. Messages that arrive while that module is still downloading
// are queued and replayed in order, so the page can start loading the model
// immediately.
import { checkWebllmUrl } from "./config.js";

const DEFAULT_WEBLLM_URL = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm";

function webllmUrl() {
  const here = new URL(self.location.href);
  const asked = here.searchParams.get("webllm") || DEFAULT_WEBLLM_URL;
  return checkWebllmUrl(asked, { base: here.href, allowUntrusted: here.searchParams.get("trust") === "any" });
}

const pending = [];
let handler = null;

self.onmessage = (msg) => {
  if (handler) handler.onmessage(msg);
  else pending.push(msg);
};

Promise.resolve()
  .then(() => import(webllmUrl()))
  .then(({ WebWorkerMLCEngineHandler }) => {
    handler = new WebWorkerMLCEngineHandler();
    for (const msg of pending.splice(0)) handler.onmessage(msg);
  })
  .catch((err) => {
    // Surface as a worker error event; the page side rejects its load().
    setTimeout(() => { throw err; });
  });
