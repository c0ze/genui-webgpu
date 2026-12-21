// GenUIEngine: the spec engine behind <gen-ui>.
//
//   cache hit ─────────────────────────────► spec in 0 ms
//   WebGPU model loaded ──► XGrammar-constrained JSON ──► decode + tidy ──► cache
//   no model, remoteFallback set ──► your server ──► tidy ──► cache
//   otherwise ──► deterministic rules (heuristic)
//
// The model runs in a SharedWorker (one engine per origin, shared by every tab
// and every <gen-ui> on the page) or, where SharedWorker or WebGPU-in-workers is
// missing, in a dedicated module worker. Every engine call, model loads and
// switches included, is serialized, so two elements asking at once never race
// or load the model twice, and an answer is always labelled and cached under
// the model (and model configuration) that produced it.
//
// Positional schema mode replaces each dataset's own keys with fixed slot ids
// (f0…f15), so the JSON schema, and the grammar XGrammar compiles from it, is the
// same for every dataset: one compile per session instead of 8–12 s per new key
// set, and no WebAssembly heap exhaustion after a dozen schemas. The fine-tuned
// MiniUI checkpoints were trained on exact keys, so they default to exact mode.

import { SpecCache } from "./cache.js";
import { checkWebllmUrl, modelConfigHash } from "./config.js";

export const WEBLLM_VERSION = "0.2.88";
export const DEFAULT_WEBLLM_URL = `https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@${WEBLLM_VERSION}/+esm`;
export const DEFAULT_TIMEOUT_MS = 90_000;
export const DEFAULT_LOAD_TIMEOUT_MS = 180_000;
export const FALLBACK_MODEL = "Qwen3-1.7B-q4f16_1-MLC";
// How long a request may wait behind other tabs' requests in the SharedWorker
// queue before it gives up (the per-answer timeout starts once it runs).
const DEFAULT_QUEUE_TIMEOUT_MS = 300_000;
const SHARED_WORKER_NAME = "miniui-gen-webgpu";

// ---- models ----------------------------------------------------------------------

/**
 * Models the engine knows. `local: true` entries are fine-tuned weights served
 * from `weightsBaseUrl` (git-ignored `models/` in this repo) that reuse the
 * prebuilt WebLLM model library of `base`. When they are not hosted (GitHub
 * Pages), loading one falls back to `fallback`, an MLC prebuilt.
 */
export const DEFAULT_MODELS = Object.freeze([
  {
    id: "Qwen3-1.7B-miniui-q4rec-q4f16_1-MLC",
    label: "Qwen3 1.7B · MiniUI LoRA + Hessian Q4 recovery",
    sizeGB: 0.94,
    local: true,
    base: "Qwen3-1.7B-q4f16_1-MLC",
    fallback: "Qwen3-1.7B-q4f16_1-MLC",
    schemaMode: "exact",
    recommended: true,
  },
  {
    id: "Qwen3-1.7B-genui-q4rec-q4f16_1-MLC",
    label: "Qwen3 1.7B · v1 GenUI LoRA + Hessian Q4 recovery",
    sizeGB: 0.94,
    local: true,
    base: "Qwen3-1.7B-q4f16_1-MLC",
    fallback: "Qwen3-1.7B-q4f16_1-MLC",
    schemaMode: "exact",
  },
  { id: "Qwen3-1.7B-q4f16_1-MLC", label: "Qwen3 1.7B (MLC prebuilt)", sizeGB: 0.94, local: false, schemaMode: "positional", recommended: true },
  { id: "Qwen3-4B-q4f16_1-MLC", label: "Qwen3 4B (MLC prebuilt)", sizeGB: 2.3, local: false, schemaMode: "positional" },
  { id: "Qwen3-0.6B-q4f16_1-MLC", label: "Qwen3 0.6B (MLC prebuilt)", sizeGB: 0.34, local: false, schemaMode: "positional" },
].map((m) => Object.freeze(m)));

// Checkpoints fine-tuned on exact per-dataset keys.
const EXACT_KEY_CHECKPOINT = /(miniui-q4rec|genui-q4rec|genui-q4f16)/i;

/** "exact" for the fine-tuned checkpoints, "positional" for everything else. */
export function defaultSchemaMode(modelId) {
  return modelId && EXACT_KEY_CHECKPOINT.test(modelId) ? "exact" : "positional";
}

const isMode = (m) => m === "positional" || m === "exact";

function defaultWeightsBase() {
  try { return new URL("../../models/", import.meta.url).href; } catch { return "models/"; }
}

/** URL of a locally hosted model directory (WebLLM appends resolve/main/). */
export function localModelUrl(modelId, weightsBaseUrl = defaultWeightsBase()) {
  const base = weightsBaseUrl.endsWith("/") ? weightsBaseUrl : `${weightsBaseUrl}/`;
  const abs = typeof location !== "undefined" ? new URL(base, location.href) : new URL(base);
  return new URL(`${modelId}/`, abs).href;
}

const detected = new Map();

/**
 * Is a model hosted at `url`? HEAD request on its tensor-cache.json, so a site
 * without the weights (GitHub Pages) shows no broken 404 downloads: it simply
 * falls back to MLC prebuilts. Results are memoized per URL.
 */
export function detectLocalModel(url, { fetch: fetchFn = globalThis.fetch, timeoutMs = 4000 } = {}) {
  if (!url || typeof fetchFn !== "function") return Promise.resolve(false);
  const dir = url.endsWith("/") ? url : `${url}/`;
  const probe = `${dir}resolve/main/tensor-cache.json`;
  if (!detected.has(probe)) {
    detected.set(probe, (async () => {
      const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
      try {
        const res = await fetchFn(probe, { method: "HEAD", cache: "no-store", signal: ctl?.signal });
        return !!(res && res.ok);
      } catch {
        return false;
      } finally {
        if (timer) clearTimeout(timer);
      }
    })());
  }
  return detected.get(probe);
}

// ---- helpers -----------------------------------------------------------------------

const messageOf = (e) => (e && e.message ? e.message : String(e));

/**
 * Errors after which the worker's WebAssembly state is unusable. A request
 * that only waited too long in the shared queue (QueueTimeoutError) says
 * nothing about the worker: other tabs were simply busy.
 */
export const isDeadWorkerError = (e) => !(e && e.name === "QueueTimeoutError")
  && /GrammarMatcherInitError|Aborted\(|timed out/i.test(messageOf(e));
const isLostDevice = (e) => /mapAsync|device (was )?lost|GPUDevice|ModelNotLoaded/i.test(messageOf(e));

function withTimeout(promise, ms, what) {
  if (!ms || ms <= 0 || !Number.isFinite(ms)) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: timed out after ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Like withTimeout, but the clock restarts whenever `start`'s poke() is called
// (download progress), so only a load that stops making progress times out.
function withStallTimeout(start, ms, what) {
  if (!ms || ms <= 0 || !Number.isFinite(ms)) return Promise.resolve().then(() => start(() => {}));
  let timer = null;
  let done = false;
  let fail;
  const timeout = new Promise((_, reject) => { fail = reject; });
  const poke = () => {
    if (done) return;
    clearTimeout(timer);
    timer = setTimeout(() => fail(new Error(`${what}: timed out after ${Math.round(ms / 1000)} s without progress`)), ms);
  };
  poke();
  return Promise.race([Promise.resolve().then(() => start(poke)), timeout]).finally(() => {
    done = true;
    clearTimeout(timer);
  });
}

function queueTimeoutError(ms) {
  const err = new Error(`waited ${Math.round(ms / 1000)} s in the shared engine queue behind other tabs`);
  err.name = "QueueTimeoutError";
  return err;
}

// A completion on a backend that reports when its request leaves the shared
// queue: the queue wait has its own (long) limit and cancels the queued
// request; the per-answer timeout only starts once the request runs.
function completeQueued(backend, request, timeoutMs, queueTimeoutMs) {
  return new Promise((resolve, reject) => {
    let timer = null;
    let settled = false;
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const settle = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(v);
    };
    const arm = (ms, make, cancel) => {
      clearTimeout(timer);
      timer = null;
      if (!ms || ms <= 0 || !Number.isFinite(ms)) return;
      timer = setTimeout(() => {
        const err = make();
        if (cancel && ctl) { try { ctl.abort(err); } catch { /* ignore */ } }
        settle(reject, err);
      }, ms);
    };
    arm(queueTimeoutMs, () => queueTimeoutError(queueTimeoutMs), true);
    const onStart = () => {
      if (!settled) arm(timeoutMs, () => new Error(`no answer: timed out after ${Math.round(timeoutMs / 1000)} s`), false);
    };
    Promise.resolve()
      .then(() => backend.complete(request, { onStart, signal: ctl ? ctl.signal : undefined }))
      .then((v) => settle(resolve, v), (e) => settle(reject, e));
  });
}

export function stripThink(text) {
  return String(text ?? "").replace(/^\s*<think>[\s\S]*?<\/think>\s*/, "").trim();
}

function parseSpec(raw) {
  if (raw && typeof raw === "object") return raw;
  const text = stripThink(raw);
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error("the model did not answer with JSON");
  }
}

/**
 * Stable key for the registered custom components (part of the cache key).
 * With `desc`, it also names the components whose `when(desc, rows)` accepts
 * this data, so answers for different eligible sets never share a cache entry
 * or an in-flight completion.
 */
export function registryKey(registry, desc, rows) {
  if (!registry || typeof registry.list !== "function") return "";
  let base = "";
  try {
    base = registry
      .list()
      .map((c) => {
        const name = typeof c === "string" ? c : c.name ?? c.id ?? "";
        const def = typeof c === "string" ? (typeof registry.get === "function" ? registry.get(c) : null) : c;
        return `${name}:${(def && def.description) || ""}`;
      })
      .sort()
      .join("|");
  } catch {
    base = "";
  }
  if (!Array.isArray(desc) || typeof registry.availableFor !== "function") return base;
  let eligible = [];
  try { eligible = [...(registry.availableFor(desc, Array.isArray(rows) ? rows : undefined) || [])].map(String).sort(); } catch { eligible = []; }
  return `${base}#eligible:${eligible.join(",")}`;
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());


function abortError(message) {
  let err;
  try { err = new DOMException(message, "AbortError"); } catch { err = new Error(message); err.name = "AbortError"; }
  return err;
}

function notReadyError() {
  const err = new Error("no model is loaded");
  err.name = "NotReadyError";
  return err;
}

const safeDispose = (backend) => {
  if (!backend) return;
  try { backend.dispose(); } catch { /* ignore */ }
};

// A unique token per engine, and per remoteFallback function, so independent
// fallbacks never share cache entries unless a remoteCacheKey says they may.
let instanceCount = 0;
const nextInstanceId = () => `${(++instanceCount).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const fnIds = new WeakMap();
let fnCount = 0;
const fnId = (fn) => {
  if (!fnIds.has(fn)) fnIds.set(fn, (++fnCount).toString(36));
  return fnIds.get(fn);
};

// ---- backends ------------------------------------------------------------------------

// Dedicated module worker, driven by WebLLM's own CreateWebWorkerMLCEngine.
export class DedicatedWorkerBackend {
  constructor({ webllmUrl, workerUrl, allowUntrusted = false }) {
    this.kind = "worker";
    this.webllmUrl = webllmUrl;
    this.workerUrl = workerUrl;
    this.allowUntrusted = allowUntrusted;
    this.worker = null;
    this.engine = null;
    this.disposed = false;
  }

  async load(modelId, appConfig, onProgress) {
    const webllm = await import(this.webllmUrl);
    if (this.disposed) throw abortError("worker load cancelled: backend was disposed");
    const url = new URL(this.workerUrl);
    url.searchParams.set("webllm", this.webllmUrl);
    if (this.allowUntrusted) url.searchParams.set("trust", "any");
    const worker = new Worker(url, { type: "module" });
    if (this.disposed) {
      worker.terminate();
      throw abortError("worker load cancelled: backend was disposed");
    }
    this.worker = worker;
    const failed = new Promise((_, reject) => {
      worker.addEventListener("error", (e) => reject(new Error(`worker failed: ${e.message || "script error"}`)), { once: true });
    });
    const engine = await Promise.race([
      webllm.CreateWebWorkerMLCEngine(worker, modelId, { appConfig, initProgressCallback: onProgress }),
      failed,
    ]);
    if (this.disposed) {
      this.dispose();
      throw abortError("worker load cancelled: backend was disposed");
    }
    this.engine = engine;
  }

  complete(request) {
    if (!this.engine) return Promise.reject(new Error("ModelNotLoaded: the worker was disposed"));
    return this.engine.chat.completions.create(request);
  }

  dispose() {
    this.disposed = true;
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this.engine = null;
  }
}

// One engine per origin in a SharedWorker; requests multiplexed over a MessagePort.
// The WebLLM build is part of the worker's script URL, so pages on different
// builds never share (or fight over) one worker.
export class SharedWorkerBackend {
  constructor({
    webllmUrl,
    sharedWorkerUrl,
    allowUntrusted = false,
    name = SHARED_WORKER_NAME,
    handshakeMs = 10_000,
    SharedWorkerImpl = null,
  }) {
    this.kind = "shared-worker";
    this.webllmUrl = webllmUrl;
    this.sharedWorkerUrl = sharedWorkerUrl;
    this.allowUntrusted = allowUntrusted;
    this.name = name;
    this.handshakeMs = handshakeMs;
    this.SharedWorkerImpl = SharedWorkerImpl;
    this.worker = null;
    this.port = null;
    this.pending = new Map();
    this.nextId = 1;
    this.onProgress = null;
    this.modelId = null;
    this.appConfig = null;
    // Set by the handshake: the worker reports when a queued request starts.
    this.queueEvents = false;
  }

  /** True when the worker says when a request leaves its queue ("started"). */
  get reportsQueueStart() { return this.queueEvents; }

  scriptUrl() {
    const url = new URL(this.sharedWorkerUrl);
    url.searchParams.set("webllm", this.webllmUrl);
    if (this.allowUntrusted) url.searchParams.set("trust", "any");
    return url.href;
  }

  async connect() {
    if (this.port) return;
    const Impl = this.SharedWorkerImpl || globalThis.SharedWorker;
    const worker = new Impl(this.scriptUrl(), { type: "module", name: this.name });
    const port = worker.port;
    this.worker = worker;
    this.port = port;
    port.onmessage = (e) => this.receive(e.data);
    worker.onerror = (e) => {
      if (this.port === port) this.drop(new Error(`shared worker failed: ${(e && e.message) || "script error"}`));
    };
    if (typeof port.start === "function") port.start();
    try {
      const hello = await withTimeout(this.call("hello"), this.handshakeMs, "shared worker handshake");
      this.queueEvents = !!(hello && hello.queueEvents === true);
    } catch (err) {
      if (this.port === port) this.drop(err);
      throw err;
    }
  }

  receive(msg) {
    if (!msg) return;
    if (msg.type === "progress") { if (this.onProgress) this.onProgress(msg.report); return; }
    if (msg.type === "closing") { this.drop(new Error(`shared engine closed: ${msg.reason}`)); return; }
    if (msg.type === "started") {
      const started = this.pending.get(msg.ref);
      if (started && typeof started.onStart === "function") { try { started.onStart(); } catch { /* caller's bug */ } }
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.value);
    else {
      const err = new Error(msg.error?.message || "shared worker error");
      err.name = msg.error?.name || "Error";
      p.reject(err);
    }
  }

  call(type, payload = {}, { onStart, signal } = {}) {
    if (!this.port) return Promise.reject(new Error("shared worker not connected"));
    if (signal && signal.aborted) return Promise.reject(signal.reason || abortError("the request was cancelled"));
    const id = this.nextId++;
    const port = this.port;
    return new Promise((resolve, reject) => {
      let onAbort = null;
      const cleanup = () => { if (signal && onAbort) signal.removeEventListener("abort", onAbort); };
      this.pending.set(id, {
        resolve: (v) => { cleanup(); resolve(v); },
        reject: (e) => { cleanup(); reject(e); },
        onStart,
      });
      if (signal) {
        // Cancelled while queued: forget it here and ask the worker to skip it.
        onAbort = () => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          if (this.port === port) { try { port.postMessage({ type: "cancel", ref: id }); } catch { /* closed */ } }
          reject(signal.reason || abortError("the request was cancelled"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
        port.postMessage({ id, type, ...payload });
      } catch (err) {
        // Uncloneable payload or a closed port: never leave the entry behind.
        this.pending.delete(id);
        cleanup();
        reject(err);
      }
    });
  }

  failAll(err) {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) p.reject(err);
  }

  // Reject every pending call, tell the worker this page is gone, close the port.
  drop(err) {
    const port = this.port;
    const worker = this.worker;
    this.port = null;
    this.worker = null;
    this.failAll(err);
    if (port) {
      try { port.postMessage({ type: "detach" }); } catch { /* closed */ }
      try { port.close(); } catch { /* closed */ }
      port.onmessage = null;
    }
    if (worker) worker.onerror = null;
  }

  async load(modelId, appConfig, onProgress) {
    this.onProgress = onProgress;
    this.modelId = modelId;
    this.appConfig = appConfig ? JSON.parse(JSON.stringify(appConfig)) : null;
    await this.connect();
    return this.call("load", { modelId, appConfig: this.appConfig, webllmUrl: this.webllmUrl });
  }

  async complete(request, { onStart, signal } = {}) {
    await this.connect();
    return this.call("complete", { modelId: this.modelId, appConfig: this.appConfig, webllmUrl: this.webllmUrl, request }, { onStart, signal });
  }

  // The worker's xgrammar heap is gone: ask it to close (it frees the name),
  // so the next connect() creates a clean worker for every tab.
  async reset(reason) {
    if (!this.port) return;
    try { await withTimeout(this.call("reset", { reason }), 2000, "shared worker reset"); } catch { /* already dead */ }
    this.drop(new Error(`shared worker reset: ${reason || "reset"}`));
  }

  dispose() {
    this.drop(abortError("the shared worker backend was disposed"));
  }
}

// ---- the engine --------------------------------------------------------------------------

const BaseTarget = typeof EventTarget !== "undefined" ? EventTarget : class {
  addEventListener() {} removeEventListener() {} dispatchEvent() { return true; }
};

export class GenUIEngine extends BaseTarget {
  /**
   * @param {object} [options]
   * @param {string} [options.model]            model to load (default: the best available)
   * @param {string} [options.weightsBaseUrl]   where local fine-tuned weights live
   * @param {string} [options.webllmUrl]        WebLLM ESM build: same origin, jsDelivr, esm.sh or unpkg
   * @param {boolean} [options.allowUntrustedWebllmUrl=false] lift the webllmUrl origin allowlist
   * @param {boolean} [options.preferSharedWorker=true]
   * @param {"positional"|"exact"|"auto"} [options.schemaMode="positional"]  for base models;
   *        fine-tuned checkpoints use "exact" unless schemaMode is set explicitly
   * @param {SpecCache|null} [options.cache]    spec cache (null disables caching)
   * @param {string} [options.namespace]        cache-key namespace (apps sharing one origin)
   * @param {Function|null} [options.remoteFallback] async ({ desc, rows, hint, policy, schema }) => spec
   * @param {string} [options.remoteCacheKey]   share remote answers between engines with this key
   *        (default: private to this engine and this remoteFallback function)
   * @param {object|string} [options.contract]  default policy for generate()/peekCache()
   * @param {object} [options.registry]         default component registry for generate()/peekCache()
   * @param {number} [options.timeoutMs=90000]  per answer
   * @param {number} [options.loadTimeoutMs=180000] per model-load step (WebLLM import, backend load);
   *        progress reports restart it, so only a stalled load times out
   * @param {number} [options.queueTimeoutMs=300000] max wait behind other tabs in the SharedWorker queue
   * @param {Function} [options.onProgress]     model download / load progress
   * @param {object[]} [options.models]         model descriptors (default DEFAULT_MODELS)
   * @param {object} [options.appConfig]        WebLLM appConfig (default: prebuilt + local)
   * @param {object} [options.core]             core functions (default: ../core/index.js)
   * @param {object|Function} [options.backend] custom completion backend (tests, proxies)
   */
  constructor(options = {}) {
    super();
    const explicitMode = isMode(options.schemaMode);
    this.options = {
      model: null,
      weightsBaseUrl: defaultWeightsBase(),
      webllmUrl: DEFAULT_WEBLLM_URL,
      allowUntrustedWebllmUrl: false,
      preferSharedWorker: true,
      remoteFallback: null,
      remoteCacheKey: null,
      namespace: null,
      contract: null,
      registry: null,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      loadTimeoutMs: DEFAULT_LOAD_TIMEOUT_MS,
      queueTimeoutMs: DEFAULT_QUEUE_TIMEOUT_MS,
      onProgress: null,
      models: DEFAULT_MODELS,
      appConfig: null,
      core: null,
      backend: null,
      ...options,
      schemaMode: explicitMode ? options.schemaMode : "positional",
    };
    this.schemaModeExplicit = explicitMode;
    this.instanceId = nextInstanceId();
    this.cache = options.cache === undefined ? new SpecCache() : options.cache;
    this.modelId = null;
    this.modelConfigHash = null;
    this.requestedModel = null;
    this.backend = null;
    this._state = "idle";
    this._error = null;
    this._loading = null;
    this._loadingId = null;
    // Bumped by dispose(), every model load or switch and every reload: a
    // completion or load that captured an older epoch is stale.
    this._epoch = 0;
    // Bumped by dispose() only: cancels load() calls queued before it.
    this._disposals = 0;
    this._pendingBackend = null;
    this._abortLoad = null;
    this._queue = Promise.resolve();
    this._inflight = new Map();
    this._core = null;
    this._webgpu = null;
    this.lastResult = null;
  }

  // -- status ---------------------------------------------------------------------------

  get status() {
    return {
      state: this._state,
      modelId: this.modelId,
      backend: this.backend ? this.backend.kind : null,
      error: this._error,
      cache: this.cache ? this.cache.backendName : null,
    };
  }

  get ready() { return this._state === "ready" && !!this.backend; }
  get loaded() { return this.ready; }
  get epoch() { return this._epoch; }

  get remoteFallback() { return this.options.remoteFallback; }
  set remoteFallback(fn) { this.options.remoteFallback = typeof fn === "function" ? fn : null; }
  get hasRemoteFallback() { return typeof this.options.remoteFallback === "function"; }

  get namespace() { return this.options.namespace ? String(this.options.namespace) : ""; }

  /** Cache identity of remote answers: shared only through an explicit remoteCacheKey. */
  get remoteCacheId() {
    if (this.options.remoteCacheKey) return `remote:${this.options.remoteCacheKey}`;
    const fn = this.options.remoteFallback;
    return `remote_${this.instanceId}${typeof fn === "function" ? `_${fnId(fn)}` : ""}`;
  }

  setState(state, extra = {}) {
    this._state = state;
    if (state !== "error") this._error = null;
    if (extra.error) this._error = messageOf(extra.error);
    this.emit("status", { ...this.status, ...extra, error: this._error });
  }

  emit(type, detail) {
    if (typeof CustomEvent === "function") this.dispatchEvent(new CustomEvent(type, { detail }));
    else if (typeof Event === "function") { const ev = new Event(type); ev.detail = detail; this.dispatchEvent(ev); }
  }

  progress(report) {
    if (this.options.onProgress) {
      try { this.options.onProgress(report); } catch { /* caller's bug */ }
    }
    this.emit("progress", report);
  }

  // -- capabilities ------------------------------------------------------------------------

  /**
   * Safe WebGPU detection: false in Node, insecure contexts or without an
   * adapter. Memoized; `{ fresh: true }` probes requestAdapter() again (after
   * the user enabled WebGPU, or a device loss).
   */
  async hasWebGPU({ fresh = false } = {}) {
    if (this._webgpu !== null && !fresh) return this._webgpu;
    try {
      const gpu = globalThis.navigator && globalThis.navigator.gpu;
      this._webgpu = !!(gpu && (await gpu.requestAdapter()));
    } catch {
      this._webgpu = false;
    }
    return this._webgpu;
  }

  async core() {
    if (!this._core) this._core = this.options.core || (await import("../core/index.js"));
    return this._core;
  }

  descriptor(modelId) {
    return this.options.models.find((m) => m.id === modelId) || null;
  }

  /** Effective schema mode for a request: explicit > engine option > per-model default. */
  resolveSchemaMode(modelId, requested) {
    if (isMode(requested)) return requested;
    if (this.schemaModeExplicit) return this.options.schemaMode;
    if (!modelId) return this.options.schemaMode;
    const d = this.descriptor(modelId);
    if (d && isMode(d.schemaMode)) return d.schemaMode;
    return defaultSchemaMode(modelId) === "exact" ? "exact" : this.options.schemaMode;
  }

  /** The validated WebLLM URL (throws on an untrusted origin unless allowed). */
  webllmUrl() {
    const base = typeof location !== "undefined" && location && location.href ? location.href : import.meta.url;
    return checkWebllmUrl(this.options.webllmUrl, { base, allowUntrusted: !!this.options.allowUntrustedWebllmUrl });
  }

  /**
   * Identity of a model's effective configuration (part of the cache key):
   * the appConfig entry when one is given, otherwise the WebLLM build plus,
   * for local fine-tunes, their weights URL. Computable before loading, so
   * peekCache() and a loaded engine agree.
   */
  configHashFor(modelId) {
    if (!modelId) return "";
    if (this.options.appConfig) {
      const base = modelConfigHash(this.options.appConfig, modelId);
      return modelConfigHash({ model_list: [{ model_id: modelId, base, webllm: String(this.options.webllmUrl) }] }, modelId);
    }
    if (this.options.backend) return modelConfigHash(null, modelId);
    const d = this.descriptor(modelId);
    const entry = { model_id: modelId, webllm: String(this.options.webllmUrl) };
    if (d && d.local) {
      try { entry.model = localModelUrl(modelId, this.options.weightsBaseUrl); } catch { entry.model = String(this.options.weightsBaseUrl); }
      entry.base = d.base || null;
    }
    return modelConfigHash({ model_list: [entry] }, modelId);
  }

  /** Models usable here: prebuilts always, local fine-tunes only when their weights answer. */
  async availableModels() {
    const out = [];
    for (const m of this.options.models) {
      if (!m.local) { out.push({ ...m, available: true }); continue; }
      const available = await detectLocalModel(localModelUrl(m.id, this.options.weightsBaseUrl));
      out.push({ ...m, available });
    }
    return out;
  }

  /** The configured model, else the recommended local fine-tune if hosted, else a prebuilt. */
  async defaultModel() {
    if (this.options.model) return this.options.model;
    const models = await this.availableModels();
    const pick = models.find((m) => m.available && m.recommended) || models.find((m) => m.available);
    return pick ? pick.id : FALLBACK_MODEL;
  }

  async appConfigFor() {
    if (this.options.appConfig) return this.options.appConfig;
    if (this.options.backend) return null;
    const webllm = await import(this.webllmUrl());
    const prebuilt = webllm.prebuiltAppConfig;
    const local = [];
    for (const m of this.options.models) {
      if (!m.local) continue;
      const lib = prebuilt.model_list.find((x) => x.model_id === m.base);
      if (lib) local.push({ ...lib, model: localModelUrl(m.id, this.options.weightsBaseUrl), model_id: m.id });
    }
    return { ...prebuilt, model_list: [...prebuilt.model_list, ...local] };
  }

  makeBackend(kind) {
    const custom = this.options.backend;
    if (custom) return typeof custom === "function" ? custom(kind) : custom;
    const webllmUrl = this.webllmUrl();
    const allowUntrusted = !!this.options.allowUntrustedWebllmUrl;
    if (kind === "shared-worker") {
      return new SharedWorkerBackend({ webllmUrl, allowUntrusted, sharedWorkerUrl: new URL("./shared-worker.js", import.meta.url).href });
    }
    return new DedicatedWorkerBackend({ webllmUrl, allowUntrusted, workerUrl: new URL("./worker.js", import.meta.url).href });
  }

  // -- loading -------------------------------------------------------------------------------

  /**
   * Load a model (default: defaultModel()). Loads run in the same queue as
   * completions: a switch waits for the answers already asked of the current
   * model, and answers asked after it run on the new one. The same model
   * shares one load. dispose() cancels a pending or running load.
   */
  load(modelId) {
    if (this._loading && (!modelId || modelId === this._loadingId)) return this._loading;
    const disposals = this._disposals;
    const cancelled = () => abortError("load() was cancelled: the engine was disposed");
    const p = this.enqueue(async () => {
      if (this._disposals !== disposals) throw cancelled();
      const want = modelId || (await this.defaultModel());
      if (this._disposals !== disposals) throw cancelled();
      if (this.ready && (this.modelId === want || this.requestedModel === want) && this.modelConfigHash === this.configHashFor(this.modelId)) {
        return this.status;
      }
      return this._doLoad(want);
    });
    this._loading = p;
    this._loadingId = modelId || null;
    const clear = () => { if (this._loading === p) { this._loading = null; this._loadingId = null; } };
    p.then(clear, clear);
    return p;
  }

  // Runs inside the queue. Never leaves the engine "ready" on a model that a
  // dispose() (or a newer load) superseded while it was loading.
  async _doLoad(requested, { as = requested } = {}) {
    const epoch = ++this._epoch;
    const alive = () => this._epoch === epoch;
    const cancelled = () => abortError(`loading ${requested} was cancelled: the engine was disposed`);
    let abort = null;
    const cancel = new Promise((_, reject) => { abort = () => reject(cancelled()); });
    cancel.catch(() => {});
    this._abortLoad = abort;
    const guard = (p) => Promise.race([p, cancel]);
    const custom = !!this.options.backend;
    const loadTimeoutMs = this.options.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS;
    const step = (fn) => guard(withTimeout(Promise.resolve().then(fn), loadTimeoutMs, "model load"));

    try {
      if (!custom) this.webllmUrl(); // reject an untrusted WebLLM build before anything else
      if (!custom && !(await guard(this.hasWebGPU()))) throw new Error("WebGPU is not available in this browser");

      let id = requested;
      const d = this.descriptor(requested);
      if (!custom && d && d.local) {
        const hosted = await guard(detectLocalModel(localModelUrl(d.id, this.options.weightsBaseUrl)));
        if (!hosted) {
          id = d.fallback || FALLBACK_MODEL;
          this.progress({ progress: 0, text: `${d.id} is not hosted here; using ${id}` });
        }
      }
      if (!alive()) throw cancelled();

      this._teardown();
      this.requestedModel = as;
      this.setState("loading", { modelId: id });
      const t0 = now();
      const appConfig = await step(() => this.appConfigFor());
      if (!alive()) throw cancelled();
      const configHash = this.configHashFor(id);
      // Every progress report restarts the load timeout: a slow download that
      // keeps moving never times out, a stuck one does after loadTimeoutMs.
      let poke = null;
      const onProgress = (report) => {
        if (poke) poke();
        if (alive()) this.progress(report);
      };
      const stallStep = (fn) => guard(withStallTimeout((p) => { poke = p; return fn(); }, loadTimeoutMs, "model load"));

      const order = [];
      if (this.options.preferSharedWorker && (custom || typeof SharedWorker !== "undefined")) order.push("shared-worker");
      order.push("worker");

      let lastErr;
      for (const kind of order) {
        const backend = this.makeBackend(kind);
        this._pendingBackend = backend;
        try {
          await stallStep(() => backend.load(id, appConfig, onProgress));
        } catch (err) {
          lastErr = err;
          safeDispose(backend);
          if (!alive()) throw cancelled();
          if (custom) break;
          continue;
        } finally {
          poke = null;
          if (this._pendingBackend === backend) this._pendingBackend = null;
        }
        if (!alive()) {
          safeDispose(backend);
          throw cancelled();
        }
        this.backend = backend;
        this.modelId = id;
        this.modelConfigHash = configHash;
        this.setState("ready", { modelId: id, loadMs: Math.round(now() - t0) });
        return this.status;
      }
      throw lastErr || new Error(`could not load ${id}`);
    } catch (err) {
      if (alive()) {
        this._teardown();
        this.setState("error", { error: err });
      }
      throw err;
    } finally {
      if (this._abortLoad === abort) this._abortLoad = null;
    }
  }

  // Runs inside the queue, for the model `ctx` was answered by.
  async _reload(ctx, reason) {
    const stale = () => abortError("the engine changed while answering");
    if (ctx.epoch !== this._epoch) throw stale();
    const backend = this.backend;
    if (backend && typeof backend.reset === "function") {
      try { await backend.reset(reason); } catch { /* already dead */ }
    }
    if (ctx.epoch !== this._epoch) throw stale();
    this._teardown();
    this.progress({ progress: 0, text: `Reloading ${ctx.modelId} (${reason})…` });
    if (ctx.epoch !== this._epoch) throw stale();
    await this._doLoad(ctx.modelId, { as: this.requestedModel || ctx.modelId });
  }

  // Drop the backend without touching the epoch or the state.
  _teardown() {
    const backend = this.backend;
    this.backend = null;
    this.modelId = null;
    this.modelConfigHash = null;
    safeDispose(backend);
  }

  // Drop the backend and make every captured context stale.
  _invalidate() {
    this._epoch++;
    this._teardown();
  }

  // -- generation ---------------------------------------------------------------------------

  /** Serialize engine calls: one completion (or model load) at a time per engine. */
  enqueue(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.then(() => {}, () => {});
    return run;
  }

  // The model a queued task runs on, captured once: every result of that task
  // is labelled and cached under exactly this backend, id, config and epoch.
  _context() {
    if (!this.ready) throw notReadyError();
    return { backend: this.backend, modelId: this.modelId, modelConfigHash: this.modelConfigHash, epoch: this._epoch };
  }

  _complete(ctx, messages, schema) {
    if (!ctx.backend || ctx.epoch !== this._epoch || this.backend !== ctx.backend) {
      return Promise.reject(abortError("ModelNotLoaded: the engine was disposed or switched models"));
    }
    const request = {
      messages,
      response_format: { type: "json_object", schema: JSON.stringify(schema) },
      temperature: 0.2,
      max_tokens: 512,
      extra_body: { enable_thinking: false },
    };
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (ctx.backend.reportsQueueStart === true) {
      return completeQueued(ctx.backend, request, timeoutMs, this.options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS);
    }
    return withTimeout(Promise.resolve().then(() => ctx.backend.complete(request)), timeoutMs, "no answer");
  }

  async _askModel({ desc, rows, hint, policy, registry, schemaMode }) {
    const core = await this.core();
    // Prompt, schema and mode are built inside the queue from the model that
    // actually answers, so a load queued ahead of this request cannot leave a
    // positional prompt on an exact-key model (or a label on the wrong model).
    const run = await this.enqueue(async () => {
      let ctx = this._context();
      const mode = this.resolveSchemaMode(ctx.modelId, schemaMode);
      const opts = { schemaMode: mode, registry, rows };
      const messages = core.prompt(desc, rows, hint, policy, opts);
      const schema = core.layoutSchema(desc, policy, opts);
      const t0 = now();
      try {
        let reply;
        try {
          reply = await this._complete(ctx, messages, schema);
        } catch (err) {
          // The retry runs inside the queue, so requests queued behind this one
          // wait for the reloaded worker instead of hitting the dead one. A
          // stale context (disposed or switched meanwhile) is never reloaded.
          if (!isDeadWorkerError(err) || ctx.epoch !== this._epoch) throw err;
          await this._reload(ctx, messageOf(err).slice(0, 80));
          const next = this._context();
          if (next.modelId !== ctx.modelId || next.modelConfigHash !== ctx.modelConfigHash) {
            throw new Error(`the model changed during a reload (${ctx.modelId} -> ${next.modelId})`);
          }
          ctx = next;
          reply = await this._complete(ctx, messages, schema);
        }
        return { reply, ctx, mode, ms: Math.round(now() - t0) };
      } catch (err) {
        // A dead worker or lost device on the model that is still current:
        // drop it here, inside the queue, so a load queued next is unaffected.
        if (ctx.epoch === this._epoch && (isLostDevice(err) || isDeadWorkerError(err))) {
          this._invalidate();
          this.setState("error", { error: err });
        }
        throw err;
      }
    });
    const { reply, ctx, mode, ms } = run;
    const raw = reply && reply.choices ? reply.choices[0].message.content : reply;
    let spec = parseSpec(raw);
    if (mode === "positional" && typeof core.decodePositional === "function") spec = core.decodePositional(spec, desc);
    const decoded = spec;
    spec = core.tidy(spec, desc, rows, policy, { registry });
    const u = (reply && reply.usage) || {};
    const tps = u.extra && u.extra.decode_tokens_per_s;
    return {
      spec,
      decoded,
      ms,
      tokens: u.completion_tokens,
      promptTokens: u.prompt_tokens,
      tps: typeof tps === "number" ? tps : undefined,
      schemaMode: mode,
      ctx,
    };
  }

  rules(core, desc, rows, policy, registry, extra = {}) {
    return { spec: core.heuristic(desc, rows, policy, { registry }), source: "rules", cached: false, ms: 0, ...extra };
  }

  // Engine defaults for callers that omit policy / registry.
  _defaults(core, policy, registry) {
    let p = policy || this.options.contract || null;
    if (typeof p === "string" && typeof core.compilePolicy === "function") p = core.compilePolicy(p);
    return { policy: p, registry: registry || this.options.registry || null };
  }

  _keyBase(core, { desc, rows, hint, policy, registry }) {
    return {
      schemaSig: core.schemaSignature(desc),
      policyHash: policy ? core.hashPolicy(policy) : "auto",
      hint,
      // Registered components plus the ones eligible for this data.
      registryKey: registryKey(registry, desc, rows),
      namespace: this.namespace,
    };
  }

  /** Read-only cache lookup so an element can show a 0 ms cached spec before loading a model. */
  async peekCache({ desc, rows = [], hint = "", policy = null, registry = null, schemaMode } = {}) {
    if (!this.cache || !Array.isArray(desc) || !desc.length) return null;
    const modelId = this.ready ? this.modelId : (this.options.model || null);
    if (!modelId) return null;
    const core = await this.core();
    ({ policy, registry } = this._defaults(core, policy, registry));
    rows = Array.isArray(rows) ? rows : [];
    const mode = this.resolveSchemaMode(modelId, schemaMode);
    const key = this.cache.makeKey({
      ...this._keyBase(core, { desc, rows, hint, policy, registry }),
      modelId,
      modelConfigHash: this.ready ? this.modelConfigHash : this.configHashFor(modelId),
      schemaMode: mode,
    });
    const hit = await this.cache.get(key).catch(() => undefined);
    if (!hit || !hit.spec) return null;
    return this.finish({
      spec: core.tidy(hit.spec, desc, rows, policy, { registry }),
      source: "cache",
      model: hit.source,
      schemaMode: hit.schemaMode || mode,
      cached: true,
      ms: 0,
    });
  }

  /**
   * Generate a MiniUI spec for prepared data. `policy` and `registry` default
   * to the engine's `contract` and `registry` options. `cache: "reload"` (or
   * `bypassCache: true`) skips the cached answer, asks the model (or remote)
   * again and overwrites the cache entry.
   * @returns {Promise<{spec, source, cached, ms, tokens?, promptTokens?, tps?, schemaMode?, error?}>}
   */
  async generate({ desc, rows, hint = "", policy = null, registry = null, schemaMode, cache: cacheMode, bypassCache = false } = {}) {
    if (!Array.isArray(desc) || !desc.length) throw new TypeError("generate() needs a non-empty desc (from prepare())");
    rows = Array.isArray(rows) ? rows : [];
    const reload = bypassCache === true || cacheMode === "reload";
    const core = await this.core();
    ({ policy, registry } = this._defaults(core, policy, registry));
    // If a model load/switch is in flight, wait for it so cache lookup and
    // execution resolve against the newly requested model rather than a stale one.
    if (this._loading) {
      await this._loading.catch(() => {});
    }
    const modelId = this.ready ? this.modelId : (this.options.model || null);
    const mode = this.resolveSchemaMode(modelId, schemaMode);
    // Includes the custom components eligible for these rows (registryKey).
    const base = this._keyBase(core, { desc, rows, hint, policy, registry });

    // 1. Cache (skipped on reload).
    if (this.cache && modelId && !reload) {
      const key = this.cache.makeKey({
        ...base,
        modelId,
        modelConfigHash: this.ready ? this.modelConfigHash : this.configHashFor(modelId),
        schemaMode: mode,
      });
      const hit = await this.cache.get(key).catch(() => undefined);
      if (hit && hit.spec) {
        return this.finish({
          spec: core.tidy(hit.spec, desc, rows, policy, { registry }),
          source: "cache",
          model: hit.source,
          schemaMode: hit.schemaMode || mode,
          cached: true,
          ms: 0,
        });
      }
    }

    // 2. The WebGPU model. Identical concurrent requests on one model share one
    // completion; every caller finalizes it against its own rows and registry.
    if (this.ready) {
      const flightKey = JSON.stringify([this._epoch, modelId, this.modelConfigHash, mode, base, reload ? "reload" : ""]);
      let task = this._inflight.get(flightKey);
      const owner = !task;
      if (owner) {
        task = (async () => {
          try {
            const r = await this._askModel({ desc, rows, hint, policy, registry, schemaMode });
            const { ctx } = r;
            // Cached strictly under the model that answered (a reload overwrites).
            if (this.cache) {
              const key = this.cache.makeKey({ ...base, modelId: ctx.modelId, modelConfigHash: ctx.modelConfigHash, schemaMode: r.schemaMode });
              await this.cache
                .set(key, { spec: r.spec, source: ctx.modelId, modelConfigHash: ctx.modelConfigHash, schemaMode: r.schemaMode, tokens: r.tokens, tps: r.tps })
                .catch(() => {});
            }
            return { ok: true, r };
          } catch (err) {
            this.emit("error", { error: messageOf(err) });
            return { ok: false, err };
          } finally {
            if (this._inflight.get(flightKey) === task) this._inflight.delete(flightKey);
          }
        })();
        this._inflight.set(flightKey, task);
      }
      const out = await task;
      if (out.ok) {
        const { r } = out;
        return this.finish({
          // The owner's spec was tidied for its own data; a joiner re-finalizes
          // the shared answer, so one caller's `when` never leaks into another.
          spec: owner ? r.spec : core.tidy(r.decoded, desc, rows, policy, { registry }),
          ms: r.ms,
          tokens: r.tokens,
          promptTokens: r.promptTokens,
          tps: r.tps,
          source: r.ctx.modelId,
          cached: false,
          schemaMode: r.schemaMode,
        });
      }
      if (this.hasRemoteFallback) return this._remote(core, { desc, rows, hint, policy, registry, base, reload, error: out.err });
      return this.finish(this.rules(core, desc, rows, policy, registry, { error: messageOf(out.err) }));
    }

    // 3. Remote fallback, 4. rules.
    if (this.hasRemoteFallback) return this._remote(core, { desc, rows, hint, policy, registry, base, reload });
    return this.finish(this.rules(core, desc, rows, policy, registry));
  }

  async _remote(core, { desc, rows, hint, policy, registry, base, reload = false, error }) {
    const fallback = this.options.remoteFallback;
    const remoteId = this.remoteCacheId;
    const key = this.cache ? this.cache.makeKey({ ...base, schemaMode: "exact", modelId: remoteId }) : null;
    if (key && !reload) {
      const hit = await this.cache.get(key).catch(() => undefined);
      if (hit && hit.spec) {
        return this.finish({ spec: core.tidy(hit.spec, desc, rows, policy, { registry }), source: "cache", model: "remote", cached: true, ms: 0 });
      }
    }
    const t0 = now();
    try {
      const schema = core.layoutSchema(desc, policy, { schemaMode: "exact", registry, rows });
      const raw = await withTimeout(
        Promise.resolve().then(() => fallback({ desc, rows, hint, policy, schema })),
        this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        "remote fallback",
      );
      const answer = raw && typeof raw === "object" && raw.spec ? raw.spec : raw;
      const spec = core.tidy(parseSpec(answer), desc, rows, policy, { registry });
      if (key) await this.cache.set(key, { spec, source: "remote" }).catch(() => {});
      return this.finish({ spec, source: "remote", cached: false, ms: Math.round(now() - t0), schemaMode: "exact", ...(error ? { error: messageOf(error) } : {}) });
    } catch (err) {
      this.emit("error", { error: messageOf(err) });
      return this.finish(this.rules(core, desc, rows, policy, registry, { error: messageOf(err) }));
    }
  }

  finish(result) {
    this.lastResult = result;
    this.emit("result", result);
    return result;
  }

  /**
   * Terminate the worker (a SharedWorker stays up for other tabs; this page
   * detaches). Cancels a pending or running load(): it rejects with an
   * AbortError and the engine never becomes ready on that model.
   */
  dispose() {
    const busy = !!this.backend || !!this._pendingBackend || this._state === "loading";
    this._disposals++;
    this._invalidate();
    const pending = this._pendingBackend;
    this._pendingBackend = null;
    safeDispose(pending);
    const abort = this._abortLoad;
    this._abortLoad = null;
    if (abort) abort();
    this._loading = null;
    this._loadingId = null;
    this._inflight.clear();
    if (busy) this.setState("idle");
  }
}

/** Create an engine. See GenUIEngine for options. */
export function createEngine(options = {}) {
  return new GenUIEngine(options);
}
