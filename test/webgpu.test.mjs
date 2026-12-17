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
} from "../src/webgpu/index.js";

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
