// GenUIEngine: the spec engine behind <gen-ui>.
//
//   cache hit ─────────────────────────────► spec in 0 ms
//   WebGPU model loaded ──► XGrammar-constrained JSON ──► decode + tidy ──► cache
//   no model, remoteFallback set ──► your server ──► tidy ──► cache
//   otherwise ──► deterministic rules (heuristic)
//
// The model runs in a SharedWorker (one engine per origin, shared by every tab
// and every <gen-ui> on the page) or, where SharedWorker or WebGPU-in-workers is
// missing, in a dedicated module worker. Every engine call is serialized, so two
// elements asking at once never race or load the model twice.
//
// Positional schema mode replaces each dataset's own keys with fixed slot ids
// (f0…f15), so the JSON schema, and the grammar XGrammar compiles from it, is the
// same for every dataset: one compile per session instead of 8–12 s per new key
// set, and no WebAssembly heap exhaustion after a dozen schemas. The fine-tuned
// MiniUI checkpoints were trained on exact keys, so they default to exact mode.

import { SpecCache } from "./cache.js";

export const WEBLLM_VERSION = "0.2.88";
export const DEFAULT_WEBLLM_URL = `https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@${WEBLLM_VERSION}/+esm`;
export const DEFAULT_TIMEOUT_MS = 90_000;
export const FALLBACK_MODEL = "Qwen3-1.7B-q4f16_1-MLC";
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

/** Errors after which the worker's WebAssembly state is unusable. */
export const isDeadWorkerError = (e) => /GrammarMatcherInitError|Aborted\(|timed out/i.test(messageOf(e));
const isLostDevice = (e) => /mapAsync|device (was )?lost|GPUDevice|ModelNotLoaded/i.test(messageOf(e));

function withTimeout(promise, ms, what) {
  if (!ms || ms <= 0 || !Number.isFinite(ms)) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: timed out after ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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

/** Stable key for the registered custom components (part of the cache key). */
export function registryKey(registry) {
  if (!registry || typeof registry.list !== "function") return "";
  try {
    return registry
      .list()
      .map((c) => {
        const name = typeof c === "string" ? c : c.name ?? c.id ?? "";
        const def = typeof c === "string" ? (typeof registry.get === "function" ? registry.get(c) : null) : c;
        return `${name}:${(def && def.description) || ""}`;
      })
      .sort()
      .join("|");
  } catch {
    return "";
  }
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

// ---- backends ------------------------------------------------------------------------

// Dedicated module worker, driven by WebLLM's own CreateWebWorkerMLCEngine.
class DedicatedWorkerBackend {
  constructor({ webllmUrl, workerUrl }) {
    this.kind = "worker";
    this.webllmUrl = webllmUrl;
    this.workerUrl = workerUrl;
    this.worker = null;
    this.engine = null;
  }

  async load(modelId, appConfig, onProgress) {
    const webllm = await import(this.webllmUrl);
    const url = new URL(this.workerUrl);
    url.searchParams.set("webllm", this.webllmUrl);
    this.worker = new Worker(url, { type: "module" });
    const failed = new Promise((_, reject) => {
      this.worker.addEventListener("error", (e) => reject(new Error(`worker failed: ${e.message || "script error"}`)), { once: true });
    });
    this.engine = await Promise.race([
      webllm.CreateWebWorkerMLCEngine(this.worker, modelId, { appConfig, initProgressCallback: onProgress }),
      failed,
    ]);
  }

  complete(request) { return this.engine.chat.completions.create(request); }

  dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this.engine = null;
  }
}

// One engine per origin in a SharedWorker; requests multiplexed over a MessagePort.
class SharedWorkerBackend {
  constructor({ webllmUrl, sharedWorkerUrl, name = SHARED_WORKER_NAME, handshakeMs = 10_000 }) {
    this.kind = "shared-worker";
    this.webllmUrl = webllmUrl;
    this.sharedWorkerUrl = sharedWorkerUrl;
    this.name = name;
    this.handshakeMs = handshakeMs;
    this.port = null;
    this.pending = new Map();
    this.nextId = 1;
    this.onProgress = null;
    this.modelId = null;
    this.appConfig = null;
  }

  async connect() {
    if (this.port) return;
    const url = new URL(this.sharedWorkerUrl);
    url.searchParams.set("webllm", this.webllmUrl);
    const worker = new SharedWorker(url, { type: "module", name: this.name });
    this.port = worker.port;
    this.port.onmessage = (e) => this.receive(e.data);
    worker.onerror = (e) => this.failAll(new Error(`shared worker failed: ${e.message || "script error"}`));
    this.port.start();
    await withTimeout(this.call("hello"), this.handshakeMs, "shared worker handshake");
  }

  receive(msg) {
    if (!msg) return;
    if (msg.type === "progress") { if (this.onProgress) this.onProgress(msg.report); return; }
    if (msg.type === "closing") { this.drop(new Error(`shared engine closed: ${msg.reason}`)); return; }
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

  call(type, payload = {}) {
    if (!this.port) return Promise.reject(new Error("shared worker not connected"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.port.postMessage({ id, type, ...payload });
    });
  }

  failAll(err) {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  drop(err) {
    this.failAll(err);
    if (this.port) { try { this.port.close(); } catch { /* closed */ } }
    this.port = null;
  }

  async load(modelId, appConfig, onProgress) {
    this.onProgress = onProgress;
    this.modelId = modelId;
    this.appConfig = appConfig ? JSON.parse(JSON.stringify(appConfig)) : null;
    await this.connect();
    await this.call("load", { modelId, appConfig: this.appConfig, webllmUrl: this.webllmUrl });
  }

  async complete(request) {
    await this.connect();
    return this.call("complete", { modelId: this.modelId, appConfig: this.appConfig, webllmUrl: this.webllmUrl, request });
  }

  // The worker's xgrammar heap is gone: ask it to close (it frees the name),
  // so the next connect() creates a clean worker for every tab.
  async reset(reason) {
    if (!this.port) return;
    try { await withTimeout(this.call("reset", { reason }), 2000, "shared worker reset"); } catch { /* already dead */ }
    this.drop(new Error("reset"));
  }

  dispose() {
    if (this.port) { try { this.port.postMessage({ type: "detach" }); } catch { /* closed */ } }
    this.drop(new Error("disposed"));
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
   * @param {string} [options.webllmUrl]        WebLLM ESM build
   * @param {boolean} [options.preferSharedWorker=true]
   * @param {"positional"|"exact"|"auto"} [options.schemaMode="positional"]  for base models;
   *        fine-tuned checkpoints use "exact" unless schemaMode is set explicitly
   * @param {SpecCache|null} [options.cache]    spec cache (null disables caching)
   * @param {Function|null} [options.remoteFallback] async ({ desc, rows, hint, policy, schema }) => spec
   * @param {number} [options.timeoutMs=90000]  per answer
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
      preferSharedWorker: true,
      remoteFallback: null,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      onProgress: null,
      models: DEFAULT_MODELS,
      appConfig: null,
      core: null,
      backend: null,
      ...options,
      schemaMode: explicitMode ? options.schemaMode : "positional",
    };
    this.schemaModeExplicit = explicitMode;
    this.cache = options.cache === undefined ? new SpecCache() : options.cache;
    this.remoteFallback = this.options.remoteFallback;
    this.modelId = null;
    this.backend = null;
    this._state = "idle";
    this._error = null;
    this._loading = null;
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

  /** Safe WebGPU detection: false in Node, insecure contexts or without an adapter. */
  async hasWebGPU() {
    if (this._webgpu !== null) return this._webgpu;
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
    const webllm = await import(this.options.webllmUrl);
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
    const webllmUrl = this.options.webllmUrl;
    if (kind === "shared-worker") {
      return new SharedWorkerBackend({ webllmUrl, sharedWorkerUrl: new URL("./shared-worker.js", import.meta.url).href });
    }
    return new DedicatedWorkerBackend({ webllmUrl, workerUrl: new URL("./worker.js", import.meta.url).href });
  }

  // -- loading -------------------------------------------------------------------------------

  /**
   * Load a model (default: defaultModel()). Concurrent calls are serialized: the
   * same model shares one load, a different one waits for the current load.
   */
  load(modelId) {
    if (this._loading && (!modelId || modelId === this._loadingId)) return this._loading;
    const prev = this._loading || Promise.resolve();
    const p = prev.catch(() => {}).then(async () => {
      const want = modelId || (await this.defaultModel());
      if (this.ready && (this.modelId === want || this.requestedModel === want)) return this.status;
      return this._doLoad(want);
    });
    this._loading = p;
    this._loadingId = modelId || null;
    const clear = () => { if (this._loading === p) { this._loading = null; this._loadingId = null; } };
    p.then(clear, clear);
    return p;
  }

  async _doLoad(requested) {
    const custom = !!this.options.backend;
    if (!custom && !(await this.hasWebGPU())) {
      const err = new Error("WebGPU is not available in this browser");
      this.setState("error", { error: err });
      throw err;
    }

    let id = requested;
    const d = this.descriptor(requested);
    if (!custom && d && d.local) {
      const hosted = await detectLocalModel(localModelUrl(d.id, this.options.weightsBaseUrl));
      if (!hosted) {
        id = d.fallback || FALLBACK_MODEL;
        this.progress({ progress: 0, text: `${d.id} is not hosted here; using ${id}` });
      }
    }

    this.dispose();
    this.requestedModel = requested;
    this.setState("loading", { modelId: id });
    const t0 = now();
    const appConfig = await this.appConfigFor();
    const onProgress = (report) => this.progress(report);

    const order = [];
    if (this.options.preferSharedWorker && (custom || typeof SharedWorker !== "undefined")) order.push("shared-worker");
    order.push("worker");

    let lastErr;
    for (const kind of order) {
      const backend = this.makeBackend(kind);
      try {
        await backend.load(id, appConfig, onProgress);
        this.backend = backend;
        this.modelId = id;
        this.setState("ready", { modelId: id, loadMs: Math.round(now() - t0) });
        return this.status;
      } catch (err) {
        lastErr = err;
        try { backend.dispose(); } catch { /* ignore */ }
        if (custom) break;
      }
    }
    this.setState("error", { error: lastErr });
    throw lastErr;
  }

  async _reload(reason) {
    const id = this.modelId;
    const backend = this.backend;
    if (backend && typeof backend.reset === "function") await backend.reset(reason);
    this.dispose();
    if (!id) throw new Error("no model to reload");
    this.progress({ progress: 0, text: `Reloading ${id} (${reason})…` });
    await this.load(id);
  }

  // -- generation ---------------------------------------------------------------------------

  /** Serialize engine calls: one completion at a time per engine. */
  enqueue(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.then(() => {}, () => {});
    return run;
  }

  async _complete(messages, schema) {
    if (!this.backend) throw new Error("ModelNotLoaded: the engine was disposed");
    const request = {
      messages,
      response_format: { type: "json_object", schema: JSON.stringify(schema) },
      temperature: 0.2,
      max_tokens: 512,
      extra_body: { enable_thinking: false },
    };
    return withTimeout(this.backend.complete(request), this.options.timeoutMs, "no answer");
  }

  async _askModel({ desc, rows, hint, policy, registry, schemaMode }) {
    const core = await this.core();
    const opts = { schemaMode, registry };
    const messages = core.prompt(desc, rows, hint, policy, opts);
    const schema = core.layoutSchema(desc, policy, opts);
    let t0 = 0;
    // The retry runs inside the queue, so requests queued behind this one wait
    // for the reloaded worker instead of hitting the dead one.
    const reply = await this.enqueue(async () => {
      t0 = now();
      try {
        return await this._complete(messages, schema);
      } catch (err) {
        if (!isDeadWorkerError(err)) throw err;
        await this._reload(messageOf(err).slice(0, 80));
        return this._complete(messages, schema);
      }
    });
    const ms = Math.round(now() - t0);
    const raw = reply && reply.choices ? reply.choices[0].message.content : reply;
    let spec = parseSpec(raw);
    if (schemaMode === "positional" && typeof core.decodePositional === "function") spec = core.decodePositional(spec, desc);
    spec = core.tidy(spec, desc, rows, policy, { registry });
    const u = (reply && reply.usage) || {};
    const tps = u.extra && u.extra.decode_tokens_per_s;
    return {
      spec,
      ms,
      tokens: u.completion_tokens,
      promptTokens: u.prompt_tokens,
      tps: typeof tps === "number" ? tps : undefined,
    };
  }

  rules(core, desc, rows, policy, registry, extra = {}) {
    return { spec: core.heuristic(desc, rows, policy, { registry }), source: "rules", cached: false, ms: 0, ...extra };
  }

  /** Read-only cache lookup so an element can show a 0 ms cached spec before loading a model. */
  async peekCache({ desc, rows = [], hint = "", policy = null, registry = null, schemaMode } = {}) {
    if (!this.cache || !Array.isArray(desc) || !desc.length) return null;
    const modelId = this.ready ? this.modelId : (this.options.model || null);
    if (!modelId) return null;
    const core = await this.core();
    const mode = this.resolveSchemaMode(modelId, schemaMode);
    const key = this.cache.makeKey({
      schemaSig: core.schemaSignature(desc),
      policyHash: policy ? core.hashPolicy(policy) : "auto",
      hint,
      modelId,
      schemaMode: mode,
      registryKey: registryKey(registry),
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
   * Generate a MiniUI spec for prepared data.
   * @returns {Promise<{spec, source, cached, ms, tokens?, promptTokens?, tps?, schemaMode?, error?}>}
   */
  async generate({ desc, rows, hint = "", policy = null, registry = null, schemaMode } = {}) {
    if (!Array.isArray(desc) || !desc.length) throw new TypeError("generate() needs a non-empty desc (from prepare())");
    rows = Array.isArray(rows) ? rows : [];
    const core = await this.core();
    const modelId = this.ready ? this.modelId : (this.options.model || null);
    const mode = this.resolveSchemaMode(modelId, schemaMode);
    const base = {
      schemaSig: core.schemaSignature(desc),
      policyHash: policy ? core.hashPolicy(policy) : "auto",
      hint,
      schemaMode: mode,
      registryKey: registryKey(registry),
    };

    // 1. Cache.
    if (this.cache && modelId) {
      const key = this.cache.makeKey({ ...base, modelId });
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

    // 2. The WebGPU model. Identical concurrent requests share one answer.
    if (this.ready) {
      const key = this.cache ? this.cache.makeKey({ ...base, modelId }) : `${modelId}:${JSON.stringify(base)}`;
      if (this._inflight.has(key)) return this._inflight.get(key);
      const task = (async () => {
        try {
          const r = await this._askModel({ desc, rows, hint, policy, registry, schemaMode: mode });
          const result = { ...r, source: this.modelId, cached: false, schemaMode: mode };
          if (this.cache) await this.cache.set(key, { spec: r.spec, source: this.modelId, schemaMode: mode, tokens: r.tokens, tps: r.tps }).catch(() => {});
          return this.finish(result);
        } catch (err) {
          if (isLostDevice(err) || isDeadWorkerError(err)) {
            this.dispose();
            this.setState("error", { error: err });
          }
          this.emit("error", { error: messageOf(err) });
          if (this.remoteFallback) return this._remote(core, { desc, rows, hint, policy, registry, base, error: err });
          return this.finish(this.rules(core, desc, rows, policy, registry, { error: messageOf(err) }));
        } finally {
          this._inflight.delete(key);
        }
      })();
      this._inflight.set(key, task);
      return task;
    }

    // 3. Remote fallback, 4. rules.
    if (this.remoteFallback) return this._remote(core, { desc, rows, hint, policy, registry, base });
    return this.finish(this.rules(core, desc, rows, policy, registry));
  }

  async _remote(core, { desc, rows, hint, policy, registry, base, error }) {
    const opts = { ...base, schemaMode: "exact", modelId: "remote" };
    const key = this.cache ? this.cache.makeKey(opts) : null;
    if (key) {
      const hit = await this.cache.get(key).catch(() => undefined);
      if (hit && hit.spec) {
        return this.finish({ spec: core.tidy(hit.spec, desc, rows, policy, { registry }), source: "cache", model: "remote", cached: true, ms: 0 });
      }
    }
    const t0 = now();
    try {
      const schema = core.layoutSchema(desc, policy, { schemaMode: "exact", registry });
      const raw = await withTimeout(
        Promise.resolve(this.remoteFallback({ desc, rows, hint, policy, schema })),
        this.options.timeoutMs,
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

  /** Terminate the worker (a SharedWorker stays up for other tabs; this page detaches). */
  dispose() {
    if (this.backend) {
      try { this.backend.dispose(); } catch { /* ignore */ }
    }
    const had = !!this.backend;
    this.backend = null;
    this.modelId = null;
    if (had) this.setState("idle");
  }
}

/** Create an engine. See GenUIEngine for options. */
export function createEngine(options = {}) {
  return new GenUIEngine(options);
}
