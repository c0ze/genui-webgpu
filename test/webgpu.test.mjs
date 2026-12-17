// node --test test/webgpu.test.mjs
// SpecCache (memory fallback), GenUIEngine routing (cache → model → remote →
// rules), retry after a dead worker, and schema-mode selection, all with a
// mocked core and a mocked completion backend: no GPU, no network.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test, describe } from "node:test";
import { fileURLToPath } from "node:url";

import {
  SpecCache,
  GenUIEngine,
  createEngine,
  DEFAULT_MODELS,
  defaultSchemaMode,
  detectLocalModel,
  registryKey,
  stripThink,
  checkWebllmUrl,
  modelConfigHash,
  TRUSTED_WEBLLM_ORIGINS,
  DEFAULT_LOAD_TIMEOUT_MS,
} from "../src/webgpu/index.js";
import { SharedWorkerBackend } from "../src/webgpu/engine.js";
import { createSharedHost } from "../src/webgpu/shared-worker.js";

// ---- fixtures ------------------------------------------------------------------

const desc = [
  { key: "title", kind: "short text", distinct: 3, filled: 3, sample: "A" },
  { key: "score", kind: "number", distinct: 3, filled: 3, sample: "1" },
  { key: "status", kind: "short text", distinct: 2, filled: 3, sample: "open" },
];
const rows = [
  { title: "A", score: 1, status: "open" },
  { title: "B", score: 2, status: "done" },
  { title: "C", score: 3, status: "open" },
];
const policy = { id: "auto", presetId: "auto", locks: {}, summary: [] };

// A minimal stand-in for src/core with the agreed signatures.
function mockCore() {
  const calls = { prompt: [], layoutSchema: [], decode: 0, tidy: 0, heuristic: 0 };
  return {
    calls,
    schemaSignature: (d) => d.map((x) => `${x.key}:${x.kind}`).join(","),
    hashPolicy: (p) => p.id,
    prompt: (d, r, hint, p, opts) => {
      calls.prompt.push(opts);
      return [{ role: "system", content: `mode=${opts.schemaMode}` }, { role: "user", content: hint }];
    },
    layoutSchema: (d, p, opts) => {
      calls.layoutSchema.push(opts);
      return { type: "object", mode: opts.schemaMode };
    },
    decodePositional: (spec, d) => {
      calls.decode++;
      const map = (v) => (typeof v === "string" && /^f\d+$/.test(v) ? d[Number(v.slice(1))]?.key ?? "none" : v);
      return { ...spec, primary: map(spec.primary), sort_by: map(spec.sort_by), columns: (spec.columns || []).map(map) };
    },
    tidy: (spec) => { calls.tidy++; return { ...spec, tidied: true }; },
    heuristic: (d, r, p, opts) => { calls.heuristic++; return { layout: "cards", primary: d[0].key, from: "rules", registry: !!opts?.registry }; },
  };
}

// A completion backend that answers from a script of replies or errors.
function mockBackend(script = []) {
  const backend = {
    kind: "mock",
    loads: [],
    requests: [],
    resets: 0,
    disposed: 0,
    async load(modelId) { backend.loads.push(modelId); },
    async complete(request) {
      backend.requests.push(request);
      const next = script.length ? script.shift() : { primary: "f0", columns: ["f0", "f1"], sort_by: "f1", layout: "data_grid" };
      if (next instanceof Error) throw next;
      if (next === "hang") return new Promise(() => {});
      return {
        choices: [{ message: { content: `<think>\n</think>\n${JSON.stringify(next)}` } }],
        usage: { completion_tokens: 42, prompt_tokens: 300, extra: { decode_tokens_per_s: 70 } },
      };
    },
    async reset() { backend.resets++; },
    dispose() { backend.disposed++; },
  };
  return backend;
}

const engineWith = (extra = {}) => {
  const core = mockCore();
  const backend = extra.backend || mockBackend(extra.script);
  const engine = createEngine({ core, backend: () => backend, cache: new SpecCache({ memoryOnly: true }), ...extra.options });
  return { engine, core, backend };
};

// ---- SpecCache -------------------------------------------------------------------

describe("SpecCache (memory fallback)", () => {
  test("uses memory when IndexedDB is unavailable (Node)", async () => {
    const cache = new SpecCache();
    assert.equal(cache.backendName, "memory");
    const s = await cache.stats();
    assert.equal(s.backend, "memory");
    assert.equal(s.entries, 0);
    assert.equal(s.dbName, "miniui-gen-spec-cache");
    assert.equal(s.storeName, "specs");
  });

  test("set / get round-trip returns a copy", async () => {
    const cache = new SpecCache({ memoryOnly: true });
    const value = { spec: { layout: "cards" } };
    await cache.set("k", value);
    const got = await cache.get("k");
    assert.deepEqual(got, value);
    got.spec.layout = "mutated";
    assert.equal((await cache.get("k")).spec.layout, "cards");
    assert.equal(await cache.get("missing"), undefined);
    const s = await cache.stats();
    assert.equal(s.hits, 2);
    assert.equal(s.misses, 1);
    assert.equal(s.writes, 1);
  });

  test("entries expire after their TTL", async () => {
    let t = 1_000;
    const cache = new SpecCache({ memoryOnly: true, now: () => t });
    await cache.set("short", { v: 1 }, 50);
    await cache.set("long", { v: 2 });
    t += 49;
    assert.deepEqual(await cache.get("short"), { v: 1 });
    t += 2;
    assert.equal(await cache.get("short"), undefined);
    assert.deepEqual(await cache.get("long"), { v: 2 });
    assert.equal((await cache.stats()).entries, 1);
    t += 7 * 86_400_000;
    assert.equal(await cache.get("long"), undefined);
  });

  test("caps the store, evicting the least recently used", async () => {
    let t = 0;
    const cache = new SpecCache({ memoryOnly: true, maxEntries: 3, now: () => ++t });
    await cache.set("a", 1);
    await cache.set("b", 2);
    await cache.set("c", 3);
    await cache.get("a"); // a is now the most recent
    await cache.set("d", 4);
    assert.equal((await cache.stats()).entries, 3);
    assert.equal(await cache.get("b"), undefined);
    assert.equal(await cache.get("a"), 1);
    assert.equal(await cache.get("d"), 4);
  });

  test("clear empties the store and resets counters", async () => {
    const cache = new SpecCache({ memoryOnly: true });
    await cache.set("a", 1);
    await cache.get("a");
    await cache.clear();
    const s = await cache.stats();
    assert.equal(s.entries, 0);
    assert.equal(s.hits, 0);
    assert.equal(await cache.get("a"), undefined);
  });

  test("makeKey is stable and sensitive to every part", () => {
    const cache = new SpecCache({ memoryOnly: true });
    const parts = { schemaSig: "s", policyHash: "p", hint: "Worst  first", modelId: "m", schemaMode: "positional", registryKey: "" };
    const k = cache.makeKey(parts);
    assert.equal(k, cache.makeKey({ ...parts }));
    assert.equal(k, cache.makeKey({ ...parts, hint: "  worst first " }), "hint is normalized");
    for (const [field, other] of Object.entries({ schemaSig: "s2", policyHash: "p2", hint: "x", modelId: "m2", schemaMode: "exact", registryKey: "stat_cards" })) {
      assert.notEqual(k, cache.makeKey({ ...parts, [field]: other }), field);
    }
  });

  test("falls back to memory when IndexedDB throws", async () => {
    const broken = { open() { throw new Error("SecurityError: private mode"); } };
    const cache = new SpecCache({ indexedDB: broken });
    assert.equal(cache.backendName, "indexeddb");
    await cache.set("k", 1);
    assert.equal(cache.backendName, "memory");
    assert.equal(await cache.get("k"), 1);
    assert.match((await cache.stats()).fallbackReason, /private mode/);
  });
});

// ---- engine routing ----------------------------------------------------------------

describe("GenUIEngine", () => {
  test("exports the agreed API", () => {
    assert.equal(typeof createEngine, "function");
    assert.ok(createEngine({ cache: null }) instanceof GenUIEngine);
    const ids = DEFAULT_MODELS.map((m) => m.id);
    for (const id of [
      "Qwen3-4B-q4f16_1-MLC",
      "Qwen3-1.7B-q4f16_1-MLC",
      "Qwen3-0.6B-q4f16_1-MLC",
      "Qwen3-1.7B-miniui-q4rec-q4f16_1-MLC",
      "Qwen3-1.7B-genui-q4rec-q4f16_1-MLC",
    ]) assert.ok(ids.includes(id), id);
    for (const m of DEFAULT_MODELS.filter((x) => x.local)) assert.ok(m.fallback && m.base, m.id);
  });

  test("hasWebGPU is false in Node without throwing", async () => {
    assert.equal(await createEngine({ cache: null }).hasWebGPU(), false);
  });

  test("load() without WebGPU rejects and leaves the engine on rules", async () => {
    const engine = createEngine({ core: mockCore(), cache: null });
    await assert.rejects(engine.load("Qwen3-1.7B-q4f16_1-MLC"), /WebGPU/);
    assert.equal(engine.status.state, "error");
    const r = await engine.generate({ desc, rows, policy });
    assert.equal(r.source, "rules");
  });

  test("falls back to rules without a model", async () => {
    const { engine, core } = engineWith();
    const r = await engine.generate({ desc, rows, policy, registry: { list: () => ["stat_cards"] } });
    assert.equal(r.source, "rules");
    assert.equal(r.cached, false);
    assert.equal(r.ms, 0);
    assert.equal(r.spec.from, "rules");
    assert.equal(r.spec.registry, true, "registry is passed to heuristic");
    assert.equal(core.calls.heuristic, 1);
  });

  test("uses remoteFallback without a model, then caches it", async () => {
    let calls = 0;
    let seen;
    const remoteFallback = async (req) => { calls++; seen = req; return { layout: "timeline", primary: "title" }; };
    const { engine, core } = engineWith({ options: { remoteFallback } });
    const r = await engine.generate({ desc, rows, hint: "newest first", policy });
    assert.equal(r.source, "remote");
    assert.equal(r.cached, false);
    assert.equal(r.spec.layout, "timeline");
    assert.equal(r.spec.tidied, true);
    assert.equal(seen.hint, "newest first");
    assert.equal(seen.schema.mode, "exact", "remote gets the exact-key schema");
    assert.deepEqual(Object.keys(seen).sort(), ["desc", "hint", "policy", "rows", "schema"]);

    const again = await engine.generate({ desc, rows, hint: "newest first", policy });
    assert.equal(again.source, "cache");
    assert.equal(again.cached, true);
    assert.equal(again.ms, 0);
    assert.equal(calls, 1);
    assert.equal(core.calls.heuristic, 0);
  });

  test("a failing remoteFallback degrades to rules with the error", async () => {
    const { engine } = engineWith({ options: { remoteFallback: async () => { throw new Error("503"); } } });
    const r = await engine.generate({ desc, rows, policy });
    assert.equal(r.source, "rules");
    assert.match(r.error, /503/);
  });

  test("model answer: strips <think>, decodes positional slots, tidies, reports usage", async () => {
    const { engine, core, backend } = engineWith();
    await engine.load("Qwen3-1.7B-q4f16_1-MLC");
    assert.equal(engine.ready, true);
    assert.equal(engine.status.state, "ready");
    assert.deepEqual(backend.loads, ["Qwen3-1.7B-q4f16_1-MLC"]);

    const r = await engine.generate({ desc, rows, hint: "best first", policy });
    assert.equal(r.source, "Qwen3-1.7B-q4f16_1-MLC");
    assert.equal(r.cached, false);
    assert.equal(r.schemaMode, "positional");
    assert.equal(r.spec.primary, "title");
    assert.equal(r.spec.sort_by, "score");
    assert.deepEqual(r.spec.columns, ["title", "score"]);
    assert.equal(r.spec.tidied, true);
    assert.equal(r.tokens, 42);
    assert.equal(r.promptTokens, 300);
    assert.equal(r.tps, 70);
    assert.equal(core.calls.decode, 1);

    const req = backend.requests[0];
    assert.equal(req.response_format.type, "json_object");
    assert.equal(JSON.parse(req.response_format.schema).mode, "positional");
    assert.equal(req.extra_body.enable_thinking, false);
  });

  test("cache hit short-circuits the model in 0 ms", async () => {
    const { engine, backend } = engineWith();
    await engine.load("Qwen3-1.7B-q4f16_1-MLC");
    const first = await engine.generate({ desc, rows, hint: "x", policy });
    assert.equal(first.cached, false);
    const second = await engine.generate({ desc, rows, hint: "x", policy });
    assert.equal(second.source, "cache");
    assert.equal(second.cached, true);
    assert.equal(second.ms, 0);
    assert.equal(second.model, "Qwen3-1.7B-q4f16_1-MLC");
    assert.deepEqual(second.spec.columns, first.spec.columns);
    assert.equal(backend.requests.length, 1);

    // A different hint is a different view.
    const third = await engine.generate({ desc, rows, hint: "y", policy });
    assert.equal(third.cached, false);
    assert.equal(backend.requests.length, 2);
  });

  test("a cached spec is served for the configured model before it loads", async () => {
    const cache = new SpecCache({ memoryOnly: true });
    const core = mockCore();
    const backend = mockBackend();
    const a = createEngine({ core, backend: () => backend, cache, model: "Qwen3-1.7B-q4f16_1-MLC" });
    await a.load();
    await a.generate({ desc, rows, policy });
    const b = createEngine({ core, backend: () => mockBackend(), cache, model: "Qwen3-1.7B-q4f16_1-MLC" });
    const r = await b.generate({ desc, rows, policy });
    assert.equal(r.source, "cache");
    assert.equal(b.ready, false);
  });

  test("identical concurrent requests share one completion", async () => {
    const { engine, backend } = engineWith();
    await engine.load("Qwen3-1.7B-q4f16_1-MLC");
    const [x, y] = await Promise.all([
      engine.generate({ desc, rows, policy }),
      engine.generate({ desc, rows, policy }),
    ]);
    assert.equal(backend.requests.length, 1);
    assert.deepEqual(x.spec, y.spec);
  });

  test("completions are serialized one at a time", async () => {
    let active = 0;
    let peak = 0;
    const backend = mockBackend();
    const complete = backend.complete;
    backend.complete = async (req) => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return complete(req);
    };
    const { engine } = engineWith({ backend });
    await engine.load("Qwen3-1.7B-q4f16_1-MLC");
    await Promise.all(["a", "b", "c"].map((hint) => engine.generate({ desc, rows, hint, policy })));
    assert.equal(peak, 1);
    assert.equal(backend.requests.length, 3);
  });

  test("concurrent load() calls for one model load it once", async () => {
    const { engine, backend } = engineWith();
    await Promise.all([engine.load("Qwen3-0.6B-q4f16_1-MLC"), engine.load("Qwen3-0.6B-q4f16_1-MLC")]);
    assert.deepEqual(backend.loads, ["Qwen3-0.6B-q4f16_1-MLC"]);
    await engine.load("Qwen3-0.6B-q4f16_1-MLC");
    assert.deepEqual(backend.loads, ["Qwen3-0.6B-q4f16_1-MLC"], "already loaded");
  });

  test("reloads the worker once after GrammarMatcherInitError and retries", async () => {
    const backend = mockBackend([new Error("GrammarMatcherInitError: Aborted(OOM)")]);
    const { engine } = engineWith({ backend });
    await engine.load("Qwen3-1.7B-q4f16_1-MLC");
    const r = await engine.generate({ desc, rows, policy });
    assert.equal(r.cached, false);
    assert.equal(r.source, "Qwen3-1.7B-q4f16_1-MLC");
    assert.equal(backend.resets, 1);
    assert.equal(backend.loads.length, 2, "loaded again");
    assert.equal(backend.requests.length, 2);
  });

  test("a timeout triggers the same reload and retry", async () => {
    const backend = mockBackend(["hang"]);
    const { engine } = engineWith({ backend, options: { timeoutMs: 30 } });
    await engine.load("Qwen3-1.7B-q4f16_1-MLC");
    const r = await engine.generate({ desc, rows, policy });
    assert.equal(r.cached, false);
    assert.equal(backend.loads.length, 2);
  });

  test("a second failure falls back to rules and reports the error", async () => {
    const backend = mockBackend([new Error("Aborted(1)"), new Error("Aborted(2)")]);
    const { engine } = engineWith({ backend });
    await engine.load("Qwen3-1.7B-q4f16_1-MLC");
    const r = await engine.generate({ desc, rows, policy });
    assert.equal(r.source, "rules");
    assert.match(r.error, /Aborted\(2\)/);
    assert.equal(engine.ready, false);
  });

  test("dispose() terminates the backend", async () => {
    const { engine, backend } = engineWith();
    await engine.load("Qwen3-1.7B-q4f16_1-MLC");
    engine.dispose();
    assert.equal(backend.disposed, 1);
    assert.equal(engine.ready, false);
    assert.equal(engine.status.state, "idle");
  });

  test("emits status and result events", async () => {
    const { engine } = engineWith();
    const states = [];
    const results = [];
    engine.addEventListener("status", (e) => states.push(e.detail.state));
    engine.addEventListener("result", (e) => results.push(e.detail.source));
    await engine.load("Qwen3-1.7B-q4f16_1-MLC");
    await engine.generate({ desc, rows, policy });
    assert.deepEqual(states.slice(-2), ["loading", "ready"]);
    assert.deepEqual(results, ["Qwen3-1.7B-q4f16_1-MLC"]);
  });

  test("generate() rejects without a desc", async () => {
    const { engine } = engineWith();
    await assert.rejects(engine.generate({ desc: [], rows: [] }), TypeError);
  });
});

// ---- schema mode ---------------------------------------------------------------------

describe("schema mode selection", () => {
  test("fine-tuned checkpoints default to exact, base models to positional", () => {
    assert.equal(defaultSchemaMode("Qwen3-1.7B-miniui-q4rec-q4f16_1-MLC"), "exact");
    assert.equal(defaultSchemaMode("Qwen3-1.7B-genui-q4rec-q4f16_1-MLC"), "exact");
    assert.equal(defaultSchemaMode("Qwen3-1.7B-genui-q4f16_1-MLC"), "exact");
    assert.equal(defaultSchemaMode("Qwen3-0.6B-genui-q4f16_1-MLC"), "exact");
    assert.equal(defaultSchemaMode("Qwen3-1.7B-q4f16_1-MLC"), "positional");
    assert.equal(defaultSchemaMode("Qwen3-4B-q4f16_1-MLC"), "positional");
  });

  test("the loaded fine-tune gets the exact-key schema, no positional decode", async () => {
    const { engine, core, backend } = engineWith({ script: [{ primary: "title", columns: ["title"], sort_by: "none" }] });
    await engine.load("Qwen3-1.7B-miniui-q4rec-q4f16_1-MLC");
    const r = await engine.generate({ desc, rows, policy });
    assert.equal(r.schemaMode, "exact");
    assert.equal(core.calls.prompt[0].schemaMode, "exact");
    assert.equal(core.calls.layoutSchema[0].schemaMode, "exact");
    assert.equal(JSON.parse(backend.requests[0].response_format.schema).mode, "exact");
    assert.equal(core.calls.decode, 0);
    assert.equal(r.spec.primary, "title");
  });

  test("a per-call schemaMode overrides the model default", async () => {
    const { engine, core } = engineWith();
    await engine.load("Qwen3-1.7B-miniui-q4rec-q4f16_1-MLC");
    const r = await engine.generate({ desc, rows, policy, schemaMode: "positional" });
    assert.equal(r.schemaMode, "positional");
    assert.equal(core.calls.decode, 1);
  });

  test("an explicit engine schemaMode overrides the model default; 'auto' does not", () => {
    const exactEngine = createEngine({ cache: null, schemaMode: "exact" });
    assert.equal(exactEngine.resolveSchemaMode("Qwen3-4B-q4f16_1-MLC"), "exact");
    const posEngine = createEngine({ cache: null, schemaMode: "positional" });
    assert.equal(posEngine.resolveSchemaMode("Qwen3-1.7B-miniui-q4rec-q4f16_1-MLC"), "positional");
    const auto = createEngine({ cache: null, schemaMode: "auto" });
    assert.equal(auto.resolveSchemaMode("Qwen3-1.7B-miniui-q4rec-q4f16_1-MLC"), "exact");
    assert.equal(auto.resolveSchemaMode("Qwen3-4B-q4f16_1-MLC"), "positional");
    assert.equal(auto.resolveSchemaMode("Qwen3-4B-q4f16_1-MLC", "auto"), "positional");
  });

  test("positional and exact answers are cached separately", async () => {
    const { engine, backend } = engineWith();
    await engine.load("Qwen3-1.7B-q4f16_1-MLC");
    await engine.generate({ desc, rows, policy, schemaMode: "positional" });
    const r = await engine.generate({ desc, rows, policy, schemaMode: "exact" });
    assert.equal(r.cached, false);
    assert.equal(backend.requests.length, 2);
  });
});

// ---- helpers ------------------------------------------------------------------------------

describe("helpers", () => {
  test("stripThink removes an empty think block", () => {
    assert.equal(stripThink("<think>\n\n</think>\n{\"a\":1}"), "{\"a\":1}");
    assert.equal(stripThink("{\"a\":1}"), "{\"a\":1}");
  });

  test("registryKey is order-independent", () => {
    const a = registryKey({ list: () => [{ name: "b", description: "B" }, { name: "a", description: "A" }] });
    const b = registryKey({ list: () => [{ name: "a", description: "A" }, { name: "b", description: "B" }] });
    assert.equal(a, b);
    assert.equal(registryKey(null), "");
  });

  test("detectLocalModel: HEAD on tensor-cache.json, false on 404 or network error", async () => {
    const seen = [];
    const ok = await detectLocalModel("http://x.test/models/A/", { fetch: async (url, init) => { seen.push([url, init.method]); return { ok: true }; } });
    assert.equal(ok, true);
    assert.deepEqual(seen, [["http://x.test/models/A/resolve/main/tensor-cache.json", "HEAD"]]);
    assert.equal(await detectLocalModel("http://x.test/models/B", { fetch: async () => ({ ok: false, status: 404 }) }), false);
    assert.equal(await detectLocalModel("http://x.test/models/C/", { fetch: async () => { throw new TypeError("offline"); } }), false);
  });

  test("an unhosted local fine-tune falls back to its prebuilt base", async () => {
    // The default weightsBaseUrl points at ../../models/ on the file system, where
    // fetch() fails in Node, so detection is false and load() falls back.
    const core = mockCore();
    const backend = mockBackend();
    const engine = createEngine({ core, cache: null, backend: () => backend });
    engine.options.backend = null; // exercise the real local-model check …
    engine.hasWebGPU = async () => true;
    engine.makeBackend = () => backend; // … with the mocked completion backend
    engine.appConfigFor = async () => null;
    await engine.load("Qwen3-1.7B-miniui-q4rec-q4f16_1-MLC");
    assert.deepEqual(backend.loads, ["Qwen3-1.7B-q4f16_1-MLC"]);
    assert.equal(engine.modelId, "Qwen3-1.7B-q4f16_1-MLC");
    assert.equal(engine.resolveSchemaMode(engine.modelId), "positional");
  });
});

// ---- integration with the real core (once src/core is merged) -------------------------

const coreUrl = new URL("../src/core/index.js", import.meta.url);
const hasCore = existsSync(fileURLToPath(coreUrl));

describe("with src/core", { skip: hasCore ? false : "src/core/index.js not present in this checkout" }, () => {
  test("positional round trip through the real prompt, schema, decode and tidy", async () => {
    const core = await import(coreUrl.href);
    const { rows: r, desc: d } = core.prepare([
      { title: "Alpha", score: 3, status: "open" },
      { title: "Beta", score: 9, status: "done" },
      { title: "Gamma", score: 5, status: "open" },
    ]);
    const policy = core.compilePolicy("auto");
    const backend = mockBackend();
    const titleSlot = `f${d.findIndex((x) => x.key === "title")}`;
    const scoreSlot = `f${d.findIndex((x) => x.key === "score")}`;
    backend.complete = async (request) => {
      backend.requests.push(request);
      const schema = JSON.parse(request.response_format.schema);
      const spec = {};
      for (const [k, p] of Object.entries(schema.properties)) {
        if (k === "design") spec.design = Object.fromEntries(Object.entries(p.properties).map(([a, q]) => [a, q.enum[0]]));
        else if (p.enum) spec[k] = p.enum.includes(titleSlot) && (k === "primary") ? titleSlot : p.enum.includes(scoreSlot) && k === "sort_by" ? scoreSlot : p.enum[0];
        else if (p.type === "array") spec[k] = [titleSlot];
        else if (p.type === "boolean") spec[k] = false;
        else spec[k] = "x";
      }
      return { choices: [{ message: { content: JSON.stringify(spec) } }], usage: {} };
    };
    const engine = createEngine({ core, backend: () => backend, cache: new SpecCache({ memoryOnly: true }) });
    await engine.load("Qwen3-1.7B-q4f16_1-MLC");
    const out = await engine.generate({ desc: d, rows: r, policy });
    assert.equal(out.schemaMode, "positional");
    assert.equal(out.spec.primary, "title");
    assert.equal(out.spec.sort_by, "score");
    const cached = await engine.generate({ desc: d, rows: r, policy });
    assert.equal(cached.source, "cache");
  });
});

// ---- review regressions: lifecycle, timeouts, cache isolation, workers ---------------------

const A = "Qwen3-1.7B-q4f16_1-MLC";                 // positional
const B = "Qwen3-1.7B-miniui-q4rec-q4f16_1-MLC";    // exact-key fine-tune

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const answer = (spec = { primary: "title", columns: ["title"], sort_by: "none", layout: "cards" }) => ({
  choices: [{ message: { content: JSON.stringify(spec) } }],
  usage: { completion_tokens: 7 },
});

// Every completion waits for the test to release it.
function gatedBackend() {
  const b = mockBackend();
  b.gates = [];
  b.complete = (request) => {
    b.requests.push(request);
    const d = deferred();
    b.gates.push(d);
    return d.promise;
  };
  return b;
}

async function until(cond, what = "condition", ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

describe("model switches and dispose() (P0)", () => {
  test("a switch waits for the in-flight answer; each answer is labelled and cached under its own model", async () => {
    const cache = new SpecCache({ memoryOnly: true });
    const backend = gatedBackend();
    const core = mockCore();
    const engine = createEngine({ core, backend: () => backend, cache });
    await engine.load(A);

    const onA = engine.generate({ desc, rows, hint: "h1", policy });
    await until(() => backend.gates.length === 1, "first completion");
    const switching = engine.load(B);
    // Asked while A is still ready, but queued behind the switch: answered by B.
    const onB = engine.generate({ desc, rows, hint: "h2", policy });
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(backend.loads, [A], "the switch waits for the in-flight completion");

    backend.gates[0].resolve(answer({ primary: "f0", columns: ["f0"], sort_by: "none", layout: "cards" }));
    const r1 = await onA;
    assert.equal(r1.source, A);
    assert.equal(r1.schemaMode, "positional");
    await switching;
    assert.equal(engine.modelId, B);

    await until(() => backend.gates.length === 2, "second completion");
    backend.gates[1].resolve(answer());
    const r2 = await onB;
    assert.equal(r2.source, B, "never labelled with the model that was ready at call time");
    assert.equal(r2.schemaMode, "exact", "mode comes from the model that answered");
    assert.equal(JSON.parse(backend.requests[1].response_format.schema).mode, "exact");

    // The cache holds h1 under A and h2 under B, nothing crossed.
    const peek = (model, hint) => createEngine({ core, backend: () => mockBackend(), cache, model }).peekCache({ desc, rows, hint, policy });
    assert.equal((await peek(A, "h1")).model, A);
    assert.equal(await peek(B, "h1"), null);
    assert.equal((await peek(B, "h2")).model, B);
    assert.equal(await peek(A, "h2"), null);
  });

  test("dispose() during load() rejects it with AbortError and never becomes ready", async () => {
    const backend = mockBackend();
    const gate = deferred();
    backend.load = async (id) => { backend.loads.push(id); await gate.promise; };
    const { engine } = engineWith({ backend });
    const states = [];
    engine.addEventListener("status", (e) => states.push(e.detail.state));

    const p = engine.load(A);
    await until(() => backend.loads.length === 1, "load start");
    engine.dispose();
    await assert.rejects(p, { name: "AbortError" });
    assert.equal(engine.status.state, "idle");
    assert.ok(backend.disposed >= 1, "the half-loaded backend is disposed at once");

    gate.resolve();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(engine.ready, false);
    assert.equal(engine.status.state, "idle");
    assert.ok(!states.includes("ready"), `never ready: ${states}`);

    // The engine stays usable.
    backend.load = async (id) => { backend.loads.push(id); };
    await engine.load(A);
    assert.equal(engine.ready, true);
  });

  test("dispose() cancels a load() still queued behind a completion", async () => {
    const backend = gatedBackend();
    const { engine } = engineWith({ backend });
    await engine.load(A);
    const gen = engine.generate({ desc, rows, policy });
    await until(() => backend.gates.length === 1, "completion");
    const queued = engine.load(B);
    engine.dispose();
    backend.gates[0].resolve(answer());
    await assert.rejects(queued, { name: "AbortError" });
    await gen;
    assert.deepEqual(backend.loads, [A], "B was never loaded");
    assert.equal(engine.ready, false);
  });

  test("a dead-worker error after dispose() does not resurrect the worker", async () => {
    const backend = gatedBackend();
    const { engine } = engineWith({ backend });
    await engine.load(A);
    const gen = engine.generate({ desc, rows, policy });
    await until(() => backend.gates.length === 1, "completion");
    engine.dispose();
    backend.gates[0].reject(new Error("GrammarMatcherInitError: Aborted(OOM)"));
    const r = await gen;
    assert.equal(r.source, "rules");
    assert.equal(backend.resets, 0, "no reset of a disposed engine");
    assert.deepEqual(backend.loads, [A], "no reload");
    assert.equal(engine.ready, false);
    assert.equal(engine.status.state, "idle", "dispose() wins over the late error");
  });

  test("an answer that lands after dispose() is labelled with its own model", async () => {
    const backend = gatedBackend();
    const { engine } = engineWith({ backend });
    await engine.load(A);
    const gen = engine.generate({ desc, rows, policy });
    await until(() => backend.gates.length === 1, "completion");
    engine.dispose();
    backend.gates[0].resolve(answer());
    const r = await gen;
    assert.equal(r.source, A);
    assert.equal(engine.modelId, null);
  });

  test("the epoch moves on dispose(), loads and reloads", async () => {
    const backend = mockBackend([new Error("Aborted(1)")]);
    const { engine } = engineWith({ backend });
    const e0 = engine.epoch;
    await engine.load(A);
    const e1 = engine.epoch;
    assert.ok(e1 > e0);
    await engine.generate({ desc, rows, policy });
    const e2 = engine.epoch;
    assert.ok(e2 > e1, "reload after a dead worker");
    engine.dispose();
    assert.ok(engine.epoch > e2);
  });
});

describe("load timeouts and errors (P1)", () => {
  test("loadTimeoutMs bounds backend.load and disposes the timed-out backend", async () => {
    const backend = mockBackend();
    backend.load = (id) => { backend.loads.push(id); return new Promise(() => {}); };
    const { engine } = engineWith({ backend, options: { loadTimeoutMs: 30 } });
    await assert.rejects(engine.load(A), /model load: timed out/);
    assert.equal(engine.status.state, "error");
    assert.match(engine.status.error, /timed out/);
    assert.equal(backend.disposed, 1);
    assert.equal(engine.ready, false);
  });

  test("loadTimeoutMs defaults to 180 s", () => {
    assert.equal(DEFAULT_LOAD_TIMEOUT_MS, 180_000);
    assert.equal(createEngine({ cache: null }).options.loadTimeoutMs, 180_000);
  });

  test("an appConfigFor() rejection ends in state error, not loading", async () => {
    const { engine } = engineWith();
    engine.appConfigFor = async () => { throw new Error("CDN unreachable"); };
    await assert.rejects(engine.load(A), /CDN unreachable/);
    assert.equal(engine.status.state, "error");
    assert.match(engine.status.error, /CDN unreachable/);
  });

  test("a hanging appConfigFor() (WebLLM import) times out", async () => {
    const { engine } = engineWith({ options: { loadTimeoutMs: 30 } });
    engine.appConfigFor = () => new Promise(() => {});
    await assert.rejects(engine.load(A), /timed out/);
    assert.equal(engine.status.state, "error");
  });

  test("an untrusted webllmUrl is refused before any import()", async () => {
    const engine = createEngine({ core: mockCore(), cache: null, webllmUrl: "https://evil.example/web-llm.js" });
    engine.hasWebGPU = async () => true;
    let imported = false;
    engine.appConfigFor = async () => { imported = true; return null; };
    await assert.rejects(engine.load(A), { name: "SecurityError" });
    assert.equal(imported, false);
    assert.equal(engine.status.state, "error");

    const allowed = createEngine({ core: mockCore(), cache: null, webllmUrl: "https://evil.example/web-llm.js", allowUntrustedWebllmUrl: true });
    assert.equal(allowed.webllmUrl(), "https://evil.example/web-llm.js");
  });
});

describe("cache isolation and engine defaults (P1)", () => {
  test("two engines with different remoteFallback functions never share answers", async () => {
    const cache = new SpecCache({ memoryOnly: true });
    let aCalls = 0;
    let bCalls = 0;
    const a = createEngine({ core: mockCore(), cache, remoteFallback: async () => { aCalls++; return { layout: "timeline", primary: "title" }; } });
    const b = createEngine({ core: mockCore(), cache, remoteFallback: async () => { bCalls++; return { layout: "kanban", primary: "title" }; } });
    assert.equal(a.hasRemoteFallback, true);
    assert.equal(createEngine({ cache: null }).hasRemoteFallback, false);

    assert.equal((await a.generate({ desc, rows, policy })).spec.layout, "timeline");
    const rb = await b.generate({ desc, rows, policy });
    assert.equal(rb.source, "remote");
    assert.equal(rb.spec.layout, "kanban");
    assert.equal(bCalls, 1);
    assert.equal((await a.generate({ desc, rows, policy })).source, "cache", "each engine still caches its own");
    assert.equal(aCalls, 1);
  });

  test("an explicit remoteCacheKey shares remote answers on purpose", async () => {
    const cache = new SpecCache({ memoryOnly: true });
    let calls = 0;
    const fb = async () => { calls++; return { layout: "timeline", primary: "title" }; };
    const a = createEngine({ core: mockCore(), cache, remoteFallback: fb, remoteCacheKey: "acme-api" });
    const b = createEngine({ core: mockCore(), cache, remoteFallback: async () => { throw new Error("not called"); }, remoteCacheKey: "acme-api" });
    await a.generate({ desc, rows, policy });
    const r = await b.generate({ desc, rows, policy });
    assert.equal(r.source, "cache");
    assert.equal(calls, 1);
  });

  test("a namespace separates apps sharing one origin and cache", async () => {
    const cache = new SpecCache({ memoryOnly: true });
    const core = mockCore();
    const a = createEngine({ core, cache, backend: () => mockBackend(), model: A, namespace: "app-one" });
    await a.load();
    await a.generate({ desc, rows, policy });
    const same = createEngine({ core, cache, backend: () => mockBackend(), model: A, namespace: "app-one" });
    const other = createEngine({ core, cache, backend: () => mockBackend(), model: A, namespace: "app-two" });
    assert.ok(await same.peekCache({ desc, rows, policy }));
    assert.equal(await other.peekCache({ desc, rows, policy }), null);

    const nsCache = new SpecCache({ memoryOnly: true, namespace: "site" });
    assert.notEqual(nsCache.makeKey({ modelId: "m" }), cache.makeKey({ modelId: "m" }));
    assert.notEqual(cache.makeKey({ modelId: "m", namespace: "x" }), cache.makeKey({ modelId: "m" }));
  });

  test("new weights under the same model id miss the cache (modelConfigHash)", async () => {
    const cache = new SpecCache({ memoryOnly: true });
    const core = mockCore();
    const cfg = (url) => ({ model_list: [{ model_id: A, model: url, model_lib: "lib.wasm" }] });
    const v1 = createEngine({ core, cache, backend: () => mockBackend(), model: A, appConfig: cfg("https://w.example/v1/") });
    await v1.load();
    await v1.generate({ desc, rows, policy });
    const again = createEngine({ core, cache, backend: () => mockBackend(), model: A, appConfig: cfg("https://w.example/v1/") });
    const v2 = createEngine({ core, cache, backend: () => mockBackend(), model: A, appConfig: cfg("https://w.example/v2/") });
    assert.ok(await again.peekCache({ desc, rows, policy }));
    assert.equal(await v2.peekCache({ desc, rows, policy }), null);
    assert.notEqual(modelConfigHash(cfg("a"), A), modelConfigHash(cfg("b"), A));
    assert.equal(
      modelConfigHash({ model_list: [{ model_id: A, a: 1, b: 2 }] }, A),
      modelConfigHash({ model_list: [{ b: 2, a: 1, model_id: A }] }, A),
      "key order does not matter",
    );
  });

  test("generate() and peekCache() default to the engine's contract and registry", async () => {
    const contract = { id: "acme", presetId: "acme", locks: {}, summary: [] };
    const registry = { list: () => ["stat_cards"] };
    let seen;
    const core = mockCore();
    const engine = createEngine({
      core,
      cache: new SpecCache({ memoryOnly: true }),
      contract,
      registry,
      remoteFallback: async (req) => { seen = req; return { layout: "cards", primary: "title" }; },
    });
    await engine.generate({ desc, rows });
    assert.equal(seen.policy, contract, "remote gets the default contract");
    assert.equal(core.calls.layoutSchema[0].registry, registry, "schema gets the default registry");
    assert.equal((await engine.generate({ desc, rows })).source, "cache", "the default contract is part of the key");
    assert.equal((await engine.generate({ desc, rows, policy })).source, "remote", "an explicit policy is another entry");

    const rulesOnly = createEngine({ core, cache: null, registry });
    const r = await rulesOnly.generate({ desc, rows });
    assert.equal(r.spec.registry, true, "heuristic gets the default registry");

    // The model path and peekCache use the same defaults.
    const cache = new SpecCache({ memoryOnly: true });
    const m = createEngine({ core, cache, backend: () => mockBackend(), model: A, contract, registry });
    await m.load();
    await m.generate({ desc, rows });
    const mp = core.calls.prompt.at(-1);
    assert.equal(mp.registry, registry);
    assert.ok(await m.peekCache({ desc, rows }), "peek without policy finds the default-contract entry");
    const plain = createEngine({ core, cache, backend: () => mockBackend(), model: A });
    assert.equal(await plain.peekCache({ desc, rows }), null, "another contract is another entry");
  });

  test("rows reach layoutSchema() on the model and remote paths", async () => {
    const { engine, core } = engineWith();
    await engine.load(A);
    await engine.generate({ desc, rows, policy });
    assert.equal(core.calls.layoutSchema.at(-1).rows, rows);
    assert.equal(core.calls.prompt.at(-1).rows, rows);

    const remote = engineWith({ options: { remoteFallback: async () => ({ layout: "cards", primary: "title" }) } });
    await remote.engine.generate({ desc, rows, policy });
    assert.equal(remote.core.calls.layoutSchema.at(-1).rows, rows);
  });
});

describe("worker URL trust (P1)", () => {
  test("checkWebllmUrl: same origin and the CDN allowlist only", () => {
    const base = "https://app.example/demo/";
    assert.deepEqual([...TRUSTED_WEBLLM_ORIGINS], ["https://cdn.jsdelivr.net", "https://esm.sh", "https://unpkg.com"]);
    assert.equal(checkWebllmUrl("https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm", { base }), "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm");
    assert.equal(checkWebllmUrl("https://esm.sh/@mlc-ai/web-llm@0.2.88", { base }), "https://esm.sh/@mlc-ai/web-llm@0.2.88");
    assert.equal(checkWebllmUrl("https://unpkg.com/@mlc-ai/web-llm@0.2.88/lib/index.js", { base }), "https://unpkg.com/@mlc-ai/web-llm@0.2.88/lib/index.js");
    assert.equal(checkWebllmUrl("../vendor/web-llm.js", { base }), "https://app.example/vendor/web-llm.js");
    assert.throws(() => checkWebllmUrl("https://evil.example/x.js", { base }), { name: "SecurityError" });
    assert.throws(() => checkWebllmUrl("http://cdn.jsdelivr.net/npm/x", { base }), { name: "SecurityError" }, "CDNs over https only");
    assert.throws(() => checkWebllmUrl("https://cdn.jsdelivr.net.evil.example/x", { base }), { name: "SecurityError" });
    assert.throws(() => checkWebllmUrl("data:text/javascript,1", { base, allowUntrusted: true }), TypeError);
    assert.equal(checkWebllmUrl("https://evil.example/x.js", { base, allowUntrusted: true }), "https://evil.example/x.js");
  });
});

// A SharedWorker stand-in: records what each page posts and answers RPCs.
function fakeSharedWorker({ throwOn = null } = {}) {
  const made = [];
  class FakeSharedWorker {
    constructor(url, opts) {
      this.url = url;
      this.opts = opts;
      this.onerror = null;
      const port = {
        sent: [],
        closed: false,
        onmessage: null,
        start() {},
        close() { port.closed = true; },
        postMessage(msg) {
          if (port.closed) throw new Error("port closed");
          if (throwOn && msg.type === throwOn) throw new DOMException("could not be cloned", "DataCloneError");
          port.sent.push(msg);
          if (msg.id) queueMicrotask(() => port.onmessage && port.onmessage({ data: { id: msg.id, ok: true, value: { type: msg.type } } }));
        },
      };
      this.port = port;
      made.push(this);
    }
  }
  return { FakeSharedWorker, made };
}

describe("SharedWorkerBackend RPC and port cleanup (P1)", () => {
  const make = (fake, extra = {}) => new SharedWorkerBackend({
    webllmUrl: "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm",
    sharedWorkerUrl: "https://app.example/src/webgpu/shared-worker.js",
    SharedWorkerImpl: fake.FakeSharedWorker,
    ...extra,
  });

  test("the WebLLM build is bound into the worker's script URL", async () => {
    const fake = fakeSharedWorker();
    const b = make(fake);
    await b.load(A, null, () => {});
    const url = new URL(fake.made[0].url);
    assert.equal(url.searchParams.get("webllm"), "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm");
    assert.equal(url.searchParams.get("trust"), null);
    const untrusted = make(fakeSharedWorker(), { allowUntrusted: true });
    assert.equal(new URL(untrusted.scriptUrl()).searchParams.get("trust"), "any");
  });

  test("a postMessage() that throws rejects the call and leaves no pending entry", async () => {
    const fake = fakeSharedWorker({ throwOn: "complete" });
    const b = make(fake);
    await b.load(A, null, () => {});
    await assert.rejects(b.complete({ messages: [] }), { name: "DataCloneError" });
    assert.equal(b.pending.size, 0);
  });

  test("dispose() and reset() detach and close the port, rejecting pending calls", async () => {
    const fake = fakeSharedWorker();
    const b = make(fake);
    await b.load(A, null, () => {});
    const port = fake.made[0].port;
    const stuck = new Promise((resolve, reject) => b.pending.set(999, { resolve, reject }));
    b.dispose();
    await assert.rejects(stuck, { name: "AbortError" });
    assert.ok(port.sent.some((m) => m.type === "detach"));
    assert.equal(port.closed, true);
    assert.equal(b.port, null);

    const fake2 = fakeSharedWorker();
    const c = make(fake2);
    await c.load(A, null, () => {});
    await c.reset("Aborted()");
    const p2 = fake2.made[0].port;
    assert.deepEqual(p2.sent.map((m) => m.type).slice(-2), ["reset", "detach"]);
    assert.equal(p2.closed, true);
  });

  test("a worker error or failed handshake detaches too", async () => {
    const fake = fakeSharedWorker();
    const b = make(fake);
    await b.load(A, null, () => {});
    const w = fake.made[0];
    w.onerror({ message: "boom" });
    assert.ok(w.port.sent.some((m) => m.type === "detach"));
    assert.equal(w.port.closed, true);

    class Silent extends fakeSharedWorker().FakeSharedWorker {
      constructor(...args) { super(...args); const post = this.port.postMessage; this.port.postMessage = (m) => { if (!m.id) post(m); else this.port.sent.push(m); }; }
    }
    const silent = new SharedWorkerBackend({ webllmUrl: "https://esm.sh/x", sharedWorkerUrl: "https://app.example/sw.js", SharedWorkerImpl: Silent, handshakeMs: 20 });
    await assert.rejects(silent.load(A, null, () => {}), /handshake: timed out/);
    assert.equal(silent.port, null);
    assert.equal(silent.pending.size, 0);
  });
});

describe("SharedWorker host: URL trust and config drift (P1)", () => {
  const scopeFor = (query) => ({ location: { href: `https://app.example/src/webgpu/shared-worker.js${query}` }, navigator: {}, close() {} });
  const cfg = (url) => ({ model_list: [{ model_id: A, model: url, model_lib: "lib.wasm" }] });

  function fakeWebllm() {
    const log = { imports: [], reloads: [], configs: [] };
    const mod = {
      MLCEngine: class {
        constructor({ appConfig }) { log.configs.push(appConfig); this.chat = { completions: { create: async () => answer() } }; }
        setAppConfig(c) { log.configs.push(c); }
        setInitProgressCallback() {}
        async reload(id) { log.reloads.push(id); }
      },
    };
    return { log, importModule: async (url) => { log.imports.push(url); return mod; } };
  }

  function rpc(host) {
    const port = { replies: [], postMessage(m) { port.replies.push(m); }, close() {} };
    let id = 0;
    return async (msg) => {
      const mine = ++id;
      await host.handle(port, { id: mine, ...msg });
      return port.replies.find((r) => r.id === mine);
    };
  }

  test("reloads when the appConfig entry changes for the same model id", async () => {
    const { log, importModule } = fakeWebllm();
    const host = createSharedHost(scopeFor(""), { importModule });
    const call = rpc(host);
    assert.equal((await call({ type: "load", modelId: A, appConfig: cfg("https://w.example/v1/") })).ok, true);
    assert.equal((await call({ type: "load", modelId: A, appConfig: cfg("https://w.example/v1/") })).ok, true);
    assert.deepEqual(log.reloads, [A], "same config: reused");
    const r = await call({ type: "complete", modelId: A, appConfig: cfg("https://w.example/v2/"), request: {} });
    assert.equal(r.ok, true);
    assert.deepEqual(log.reloads, [A, A], "new weights URL: reloaded, not silently reused");
    assert.equal(host.state.modelConfigHash, modelConfigHash(cfg("https://w.example/v2/"), A));
    assert.deepEqual(log.imports, ["https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm"]);
  });

  test("refuses an untrusted bound URL before importing", async () => {
    const { log, importModule } = fakeWebllm();
    const host = createSharedHost(scopeFor(`?webllm=${encodeURIComponent("https://evil.example/x.js")}`), { importModule });
    const r = await rpc(host)({ type: "load", modelId: A, appConfig: null });
    assert.equal(r.ok, false);
    assert.equal(r.error.name, "SecurityError");
    assert.deepEqual(log.imports, []);
  });

  test("accepts same-origin builds, and untrusted ones only with trust=any", async () => {
    const same = fakeWebllm();
    const host = createSharedHost(scopeFor(`?webllm=${encodeURIComponent("/vendor/web-llm.js")}`), { importModule: same.importModule });
    assert.equal((await rpc(host)({ type: "load", modelId: A })).ok, true);
    assert.deepEqual(same.log.imports, ["https://app.example/vendor/web-llm.js"]);

    const any = fakeWebllm();
    const host2 = createSharedHost(scopeFor(`?webllm=${encodeURIComponent("https://evil.example/x.js")}&trust=any`), { importModule: any.importModule });
    assert.equal((await rpc(host2)({ type: "load", modelId: A })).ok, true);
  });

  test("a page cannot switch the bound build through a message", async () => {
    const { log, importModule } = fakeWebllm();
    const host = createSharedHost(scopeFor(""), { importModule });
    const r = await rpc(host)({ type: "load", modelId: A, webllmUrl: "https://esm.sh/@mlc-ai/web-llm@0.2.80" });
    assert.equal(r.ok, false);
    assert.match(r.error.message, /this shared engine runs/);
    assert.deepEqual(log.imports, []);
  });
});

describe("re-check regressions (reload dispose, switch cache, build hash)", () => {
  const desc = [
    { key: "title", kind: "short text", distinct: 2, filled: 2, sample: "Alpha" },
    { key: "score", kind: "number", distinct: 2, filled: 2, sample: "10" },
  ];
  const rows = [{ title: "Alpha", score: 10 }, { title: "Beta", score: 20 }];

  test("dispose() inside reload onProgress never resurrects the worker", async () => {
    let loads = 0;
    const engine = createEngine({
      model: "Qwen3-4B-q4f16_1-MLC",
      cache: null,
      core: mockCore(),
      onProgress(rep) {
        if (rep && /Reloading/.test(rep.text || "")) engine.dispose();
      },
      backend: () => ({
        kind: "fake",
        async load() { loads++; },
        async complete() { throw new Error("GrammarMatcherInitError: Aborted()"); },
        dispose() {},
      }),
    });
    await engine.load("Qwen3-4B-q4f16_1-MLC");
    assert.equal(loads, 1);
    const res = await engine.generate({ desc, rows });
    assert.equal(res.source, "rules");
    assert.equal(engine.ready, false);
    assert.equal(loads, 1, "must not start a second load after dispose() in reload progress");
  });

  test("load(B) followed by generate() does not serve A's stale cached spec", async () => {
    const cache = new SpecCache({ memoryOnly: true });
    let loaded = null;
    const engine = createEngine({
      model: "model-a",
      cache,
      core: mockCore(),
      backend: () => ({
        kind: "fake",
        async load(id) {
          await new Promise((r) => setTimeout(r, 15));
          loaded = id;
        },
        async complete() {
          return {
            choices: [{ message: { content: JSON.stringify({ layout: "cards", primary: "f0", columns: ["f0", "f1"], title: `from-${loaded}` }) } }],
            usage: { completion_tokens: 10 },
          };
        },
        dispose() {},
      }),
    });
    await engine.load("model-a");
    const first = await engine.generate({ desc, rows });
    assert.equal(first.spec.title, "from-model-a");
    const switchP = engine.load("model-b");
    const second = await engine.generate({ desc, rows });
    await switchP;
    assert.equal(second.source, "model-b");
    assert.equal(second.spec.title, "from-model-b");
  });

  test("explicit appConfig still distinguishes different webllmUrl builds in configHashFor", () => {
    const appConfig = { model_list: [{ model_id: "m1", model: "https://w.example/m1/" }] };
    const e1 = createEngine({ appConfig, webllmUrl: "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm", cache: null });
    const e2 = createEngine({ appConfig, webllmUrl: "https://esm.sh/@mlc-ai/web-llm@0.2.89", cache: null });
    assert.notEqual(e1.configHashFor("m1"), e2.configHashFor("m1"));
  });
});
