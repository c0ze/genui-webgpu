// The model runs here, off the page's thread. WebLLM answers the page's
// engine calls over postMessage (WebWorkerMLCEngine on the page side).
import { WebWorkerMLCEngineHandler } from "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm";

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (msg) => handler.onmessage(msg);
