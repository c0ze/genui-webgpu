// node --test test/engine.test.mjs
// Round 2 engine fixes: request identity (eligible custom components in the
// cache and in-flight keys, per-caller finalize), cache: "reload", stall-based
// load timeouts, hasWebGPU({ fresh }), and SharedWorker queue waits that are
// never mistaken for a dead worker. No GPU, no network.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import * as realCore from "../src/core/index.js";
import { SpecCache, createEngine, isDeadWorkerError, registryKey } from "../src/webgpu/index.js";
import { SharedWorkerBackend } from "../src/webgpu/engine.js";
import { createSharedHost } from "../src/webgpu/shared-worker.js";

const A = "Qwen3-1.7B-q4f16_1-MLC";
const WEBLLM = "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm";

const desc = [
  { key: "title", kind: "short text", distinct: 3, filled: 3, sample: "A" },
  { key: "score", kind: "number", distinct: 3, filled: 3, sample: "1" },
];
const rows = [{ title: "A", score: 1 }, { title: "B", score: 2 }, { title: "C", score: 3 }];
const policy = { id: "auto", presetId: "auto", locks: {}, summary: [] };

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function until(cond, what = "condition", ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const answer = (spec = { primary: "title", columns: ["title"], sort_by: "none", layout: "cards" }) => ({
  choices: [{ message: { content: JSON.stringify(spec) } }],
  usage: { completion_tokens: 7 },
});

// Mock core: records the rows every tidy() saw.
function mockCore() {
  const calls = { tidy: [], heuristic: 0 };
  return {
    calls,
    schemaSignature: (d) => d.map((x) => `${x.key}:${x.kind}`).join(","),
    hashPolicy: (p) => p.id,
    prompt: (d, r, hint, p, opts) => [{ role: "system", content: `mode=${opts.schemaMode}` }, { role: "user", content: hint }],
    layoutSchema: (d, p, opts) => ({ type: "object", mode: opts.schemaMode }),
    decodePositional: (spec) => spec,
    tidy: (spec, d, r) => { calls.tidy.push(r); return { ...spec, tidiedFor: Array.isArray(r) ? r.length : r }; },
    heuristic: () => { calls.heuristic++; return { layout: "cards", from: "rules" }; },
  };
}

// Answers from a counter; every completion can be gated by the test.
function gatedBackend() {
  const b = {
    kind: "mock",
    loads: [],
    requests: [],
    gates: [],
    resets: 0,
    disposed: 0,
    async load(id) { b.loads.push(id); },
    complete(request) {
      b.requests.push(request);
      const d = deferred();
      b.gates.push(d);
      return d.promise;
    },
    async reset() { b.resets++; },
    dispose() { b.disposed++; },
  };
  return b;
}

function instantBackend(make = (n) => answer({ primary: "title", columns: ["title"], sort_by: "none", layout: "cards", n })) {
  const b = gatedBackend();
  b.complete = async (request) => { b.requests.push(request); return make(b.requests.length); };
  return b;
}

// ---- request identity --------------------------------------------------------------------

describe("request identity: eligible custom components (P1)", () => {
  const registryWithBig = () => {
    const reg = realCore.createRegistry();
    reg.register("big_board", {
      description: "a board for large datasets",
      when: (d, r) => Array.isArray(r) && r.length >= 3,
      render: () => null,
    });
    return reg;
  };

  test("registryKey names the components eligible for the data", () => {
    const reg = registryWithBig();
    const plain = registryKey(reg);
    assert.equal(plain, "big_board:a board for large datasets", "no desc: unchanged key");
    const many = registryKey(reg, desc, rows);
    const few = registryKey(reg, desc, rows.slice(0, 1));
    assert.notEqual(many, few);
    assert.match(many, /#eligible:big_board$/);
    assert.match(few, /#eligible:$/);
    assert.equal(registryKey(null, desc, rows), "");
    const broken = { list: () => ["x"], get: () => ({ description: "d" }), availableFor: () => { throw new Error("bug"); } };
    assert.equal(registryKey(broken, desc, rows), "x:d#eligible:");
  });

  test("callers with different eligible sets never share a completion or a cache entry; no when() leak", async () => {
    const backend = gatedBackend();
    const cache = new SpecCache({ memoryOnly: true });
    const engine = createEngine({ core: realCore, backend: () => backend, cache });
    await engine.load(A);
    const reg = registryWithBig();
    const { desc: d, rows: r } = realCore.prepare(rows.map((x) => ({ ...x })));
    const big = { primary: "title", columns: ["title"], sort_by: "none", layout: "big_board" };

    const many = engine.generate({ desc: d, rows: r, registry: reg, schemaMode: "exact", hint: "h" });
    await until(() => backend.gates.length === 1, "first completion");
    const one = engine.generate({ desc: d, rows: r.slice(0, 1), registry: reg, schemaMode: "exact", hint: "h" });
    backend.gates[0].resolve(answer(big));
    // Completions are serialized: the second caller asks once the first is done.
    await until(() => backend.gates.length === 2, "second completion (not coalesced)");
    backend.gates[1].resolve(answer(big));
    const [rMany, rOne] = await Promise.all([many, one]);
    assert.equal(rMany.spec.layout, "big_board");
    assert.notEqual(rOne.spec.layout, "big_board", "ineligible caller never gets the component");

    // Cached separately: the 1-row caller never reads the 3-row answer.
    const again = await engine.generate({ desc: d, rows: r.slice(0, 1), registry: reg, schemaMode: "exact", hint: "h" });
    assert.equal(again.source, "cache");
    assert.notEqual(again.spec.layout, "big_board");
    assert.equal(backend.requests.length, 2);
  });

  test("identical concurrent requests share one completion, each finalized for its own rows", async () => {
    const backend = gatedBackend();
    const core = mockCore();
    const engine = createEngine({ core, backend: () => backend, cache: new SpecCache({ memoryOnly: true }) });
    await engine.load(A);
    const rowsB = [...rows, { title: "D", score: 4 }];
    const p1 = engine.generate({ desc, rows, policy, hint: "same" });
    await until(() => backend.gates.length === 1, "completion");
    const p2 = engine.generate({ desc, rows: rowsB, policy, hint: "same" });
    backend.gates[0].resolve(answer());
    const [a, b] = await Promise.all([p1, p2]);
    await sleep(5);
    assert.equal(backend.requests.length, 1, "coalesced into one completion");
    assert.equal(a.spec.tidiedFor, 3);
    assert.equal(b.spec.tidiedFor, 4, "the joiner is finalized against its own rows");
    assert.equal(a.source, A);
    assert.equal(b.source, A);
    assert.notEqual(a, b, "separate result objects");
  });

  test("a shared failure falls back per caller", async () => {
    const backend = gatedBackend();
    const core = mockCore();
    const engine = createEngine({ core, backend: () => backend, cache: null });
    await engine.load(A);
    const errors = [];
    engine.addEventListener("error", (e) => errors.push(e.detail.error));
    const p1 = engine.generate({ desc, rows, policy });
    await until(() => backend.gates.length === 1, "completion");
    const p2 = engine.generate({ desc, rows, policy });
    backend.gates[0].reject(new Error("bad JSON from model"));
    const [a, b] = await Promise.all([p1, p2]);
    assert.equal(a.source, "rules");
    assert.equal(b.source, "rules");
    assert.match(a.error, /bad JSON/);
    assert.equal(errors.length, 1, "one error event per failed completion");
  });
});

// ---- cache: "reload" ------------------------------------------------------------------------

describe('generate({ cache: "reload" }) / bypassCache (P1)', () => {
  test("skips the cached spec, asks the model again and overwrites the entry", async () => {
    const backend = instantBackend((n) => answer({ primary: "title", columns: ["title"], sort_by: "none", layout: n === 1 ? "cards" : "data_grid" }));
    const engine = createEngine({ core: mockCore(), backend: () => backend, cache: new SpecCache({ memoryOnly: true }) });
    await engine.load(A);
    const first = await engine.generate({ desc, rows, policy });
    assert.equal(first.cached, false);
    assert.equal(first.spec.layout, "cards");
    const hit = await engine.generate({ desc, rows, policy });
    assert.equal(hit.source, "cache");
    assert.equal(backend.requests.length, 1);

    const fresh = await engine.generate({ desc, rows, policy, cache: "reload" });
    assert.equal(fresh.cached, false);
    assert.equal(fresh.source, A);
    assert.equal(fresh.spec.layout, "data_grid");
    assert.equal(backend.requests.length, 2);

    const after = await engine.generate({ desc, rows, policy });
    assert.equal(after.source, "cache");
    assert.equal(after.spec.layout, "data_grid", "the reload overwrote the cache entry");

    await engine.generate({ desc, rows, policy, bypassCache: true });
    assert.equal(backend.requests.length, 3, "bypassCache: true is the same as cache: reload");
  });

  test("a reload never joins a normal in-flight completion", async () => {
    const backend = gatedBackend();
    const engine = createEngine({ core: mockCore(), backend: () => backend, cache: new SpecCache({ memoryOnly: true }) });
    await engine.load(A);
    const normal = engine.generate({ desc, rows, policy });
    await until(() => backend.gates.length === 1, "first");
    const reload = engine.generate({ desc, rows, policy, cache: "reload" });
    backend.gates[0].resolve(answer());
    await until(() => backend.gates.length === 2, "reload asks separately");
    backend.gates[1].resolve(answer());
    const [a, b] = await Promise.all([normal, reload]);
    assert.equal(a.source, A);
    assert.equal(b.source, A);
    assert.equal(backend.requests.length, 2);
  });

  test("reload also bypasses the remote fallback's cache", async () => {
    let calls = 0;
    const engine = createEngine({
      core: mockCore(),
      cache: new SpecCache({ memoryOnly: true }),
      remoteFallback: async () => ({ layout: ++calls === 1 ? "cards" : "timeline", primary: "title" }),
    });
    assert.equal((await engine.generate({ desc, rows, policy })).source, "remote");
    assert.equal((await engine.generate({ desc, rows, policy })).source, "cache");
    const fresh = await engine.generate({ desc, rows, policy, cache: "reload" });
    assert.equal(fresh.source, "remote");
    assert.equal(fresh.spec.layout, "timeline");
    assert.equal(calls, 2);
    const cached = await engine.generate({ desc, rows, policy });
    assert.equal(cached.spec.layout, "timeline");
  });
});

// ---- stall-based load timeout -----------------------------------------------------------------

describe("load timeout restarts on progress (P1)", () => {
  test("a slow load that keeps reporting progress never times out", async () => {
    const backend = gatedBackend();
    backend.load = async (id, cfg, onProgress) => {
      backend.loads.push(id);
      for (let i = 1; i <= 8; i++) {
        await sleep(15);
        onProgress({ progress: i / 8, text: `chunk ${i}` });
      }
    };
    const reports = [];
    const engine = createEngine({ core: mockCore(), backend: () => backend, cache: null, loadTimeoutMs: 50, onProgress: (r) => reports.push(r) });
    await engine.load(A);                       // ~120 ms in total, > loadTimeoutMs
    assert.equal(engine.ready, true);
    assert.equal(reports.length, 8);
  });

  test("a load that stops reporting progress still times out", async () => {
    const backend = gatedBackend();
    backend.load = async (id, cfg, onProgress) => {
      onProgress({ progress: 0.1 });
      await sleep(10);
      onProgress({ progress: 0.2 });
      return new Promise(() => {});
    };
    const engine = createEngine({ core: mockCore(), backend: () => backend, cache: null, loadTimeoutMs: 40 });
    const t0 = Date.now();
    await assert.rejects(engine.load(A), /model load: timed out after .* without progress/);
    assert.ok(Date.now() - t0 >= 45, "timed out from the last report, not the start");
    assert.equal(engine.status.state, "error");
    assert.equal(backend.disposed, 1);
  });
});

// ---- hasWebGPU({ fresh }) ---------------------------------------------------------------------

describe("hasWebGPU({ fresh }) (P1)", () => {
  test("memoized by default; fresh: true probes requestAdapter() again", async (t) => {
    const nav = globalThis.navigator;
    if (!nav) return t.skip("no navigator global");
    let probes = 0;
    let adapter = null;
    Object.defineProperty(nav, "gpu", { configurable: true, get: () => ({ requestAdapter: async () => { probes++; return adapter; } }) });
    try {
      const engine = createEngine({ core: mockCore(), cache: null });
      assert.equal(await engine.hasWebGPU(), false);
      adapter = {};
      assert.equal(await engine.hasWebGPU(), false, "memoized");
      assert.equal(probes, 1);
      assert.equal(await engine.hasWebGPU({ fresh: true }), true);
      assert.equal(probes, 2);
      assert.equal(await engine.hasWebGPU(), true, "the fresh answer is memoized");
      assert.equal(probes, 2);
    } finally {
      delete nav.gpu;
    }
  });
});

// ---- shared queue waits ------------------------------------------------------------------------

describe("SharedWorker queue waits are not dead workers (P1)", () => {
  test("isDeadWorkerError ignores QueueTimeoutError", () => {
    const q = Object.assign(new Error("waited 300 s in the shared engine queue: timed out"), { name: "QueueTimeoutError" });
    assert.equal(isDeadWorkerError(q), false);
    assert.equal(isDeadWorkerError(new Error("no answer: timed out after 90 s")), true);
    assert.equal(isDeadWorkerError(new Error("GrammarMatcherInitError")), true);
  });

  // A backend with a queue: the test says when the request starts and answers.
  function queuedBackend() {
    const b = gatedBackend();
    b.reportsQueueStart = true;
    b.runs = [];
    b.complete = (request, { onStart, signal } = {}) => {
      b.requests.push(request);
      const d = deferred();
      const run = { start: () => onStart && onStart(), answer: (v) => d.resolve(v), fail: (e) => d.reject(e), signal };
      if (signal) signal.addEventListener("abort", () => d.reject(signal.reason), { once: true });
      b.runs.push(run);
      return d.promise;
    };
    return b;
  }

  test("the answer timeout starts when the request leaves the queue", async () => {
    const backend = queuedBackend();
    const engine = createEngine({ core: mockCore(), backend: () => backend, cache: null, timeoutMs: 30, queueTimeoutMs: 2000 });
    await engine.load(A);
    const p = engine.generate({ desc, rows, policy });
    await until(() => backend.runs.length === 1, "queued");
    await sleep(80);                             // queued far longer than timeoutMs
    backend.runs[0].start();
    await sleep(10);
    backend.runs[0].answer(answer());
    const r = await p;
    assert.equal(r.source, A, "no timeout while waiting behind other tabs");
    assert.equal(backend.resets, 0);
  });

  test("a queue-wait timeout falls back without resetting the shared worker", async () => {
    const backend = queuedBackend();
    const engine = createEngine({ core: mockCore(), backend: () => backend, cache: null, timeoutMs: 1000, queueTimeoutMs: 30 });
    await engine.load(A);
    const epoch = engine.epoch;
    const r = await engine.generate({ desc, rows, policy });
    assert.equal(r.source, "rules");
    assert.match(r.error, /shared engine queue/);
    assert.equal(backend.resets, 0, "other tabs keep their engine");
    assert.equal(engine.ready, true);
    assert.equal(engine.epoch, epoch, "no reload");
    assert.equal(backend.runs[0].signal.aborted, true, "the queued request is cancelled");
  });

  test("a request that runs and then hangs is still a dead worker", async () => {
    const backend = queuedBackend();
    const engine = createEngine({ core: mockCore(), backend: () => backend, cache: null, timeoutMs: 30, queueTimeoutMs: 2000 });
    await engine.load(A);
    const p = engine.generate({ desc, rows, policy });
    await until(() => backend.runs.length === 1, "queued");
    backend.runs[0].start();
    await until(() => backend.runs.length === 2, "retried after reload", 1000);
    assert.equal(backend.resets, 1);
    backend.runs[1].start();
    backend.runs[1].answer(answer());
    assert.equal((await p).source, A);
  });

  // Two pages (two SharedWorkerBackends) on one real host over MessageChannels.
  function sharedSetup() {
    const gates = [];
    const created = [];
    const mod = {
      MLCEngine: class {
        constructor() {
          this.chat = { completions: { create: (req) => { created.push(req); const d = deferred(); gates.push(d); return d.promise; } } };
        }
        setAppConfig() {}
        setInitProgressCallback() {}
        async reload() {}
      },
    };
    const scope = { location: { href: `https://app.example/src/webgpu/shared-worker.js?webllm=${encodeURIComponent(WEBLLM)}` }, navigator: {}, close() {} };
    const host = createSharedHost(scope, { importModule: async () => mod });
    const channels = [];
    class FakeSharedWorker {
      constructor() {
        const ch = new MessageChannel();
        channels.push(ch);
        host.connect(ch.port2);
        this.port = ch.port1;
        this.onerror = null;
      }
    }
    const page = () => new SharedWorkerBackend({ webllmUrl: WEBLLM, sharedWorkerUrl: "https://app.example/src/webgpu/shared-worker.js", SharedWorkerImpl: FakeSharedWorker });
    const close = () => { for (const ch of channels) { ch.port1.close(); ch.port2.close(); } };
    return { host, gates, created, page, close };
  }

  test("the shared host reports queue starts and skips cancelled requests", async () => {
    const s = sharedSetup();
    try {
      const tab1 = s.page();
      const tab2 = s.page();
      await tab1.load(A, null, () => {});
      await tab2.load(A, null, () => {});
      assert.equal(tab1.reportsQueueStart, true, "handshake advertises queue events");

      let started1 = 0;
      let started2 = 0;
      const r1 = tab1.complete({ n: 1 }, { onStart: () => started1++ });
      await until(() => started1 === 1 && s.created.length === 1, "tab 1 running");

      const ctl = new AbortController();
      const r2 = tab2.complete({ n: 2 }, { onStart: () => started2++, signal: ctl.signal });
      const r3 = tab2.complete({ n: 3 }, { onStart: () => started2++ });
      await sleep(10);
      assert.equal(started2, 0, "tab 2 waits in the queue: no answer clock yet");
      ctl.abort(Object.assign(new Error("gave up"), { name: "QueueTimeoutError" }));
      await assert.rejects(r2, { name: "QueueTimeoutError" });
      assert.equal(tab2.pending.size, 1, "only the live request is pending");
      await sleep(10);                           // let the cancel message reach the worker

      s.gates[0].resolve(answer());
      await r1;
      await until(() => started2 === 1 && s.created.length === 2, "tab 2's live request runs");
      assert.deepEqual(s.created.map((r) => r.n), [1, 3], "the cancelled request never ran");
      s.gates[1].resolve(answer());
      await r3;
      tab1.dispose();
      tab2.dispose();
    } finally {
      s.close();
    }
  });

  test("host: a cancelled queued complete is skipped; the started notice precedes the reply", async () => {
    const created = [];
    const gate = deferred();
    const mod = {
      MLCEngine: class {
        constructor() { this.chat = { completions: { create: async (req) => { created.push(req); if (req.n === 1) await gate.promise; return answer(); } } }; }
        async reload() {}
      },
    };
    const host = createSharedHost({ location: { href: "https://app.example/sw.js" }, navigator: {}, close() {} }, { importModule: async () => mod });
    const port = { sent: [], postMessage(m) { port.sent.push(m); }, close() {} };
    const hello = await (async () => { await host.handle(port, { id: 1, type: "hello" }); return port.sent.find((m) => m.id === 1); })();
    assert.equal(hello.value.queueEvents, true);
    const first = host.handle(port, { id: 2, type: "complete", modelId: A, request: { n: 1 } });
    const second = host.handle(port, { id: 3, type: "complete", modelId: A, request: { n: 2 } });
    await host.handle(port, { type: "cancel", ref: 3 });
    gate.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(created.map((r) => r.n), [1]);
    const started = port.sent.findIndex((m) => m.type === "started" && m.ref === 2);
    const reply = port.sent.findIndex((m) => m.id === 2 && m.ok);
    assert.ok(started >= 0 && started < reply, "started, then the answer");
    assert.equal(port.sent.find((m) => m.id === 3).ok, false);
    assert.equal(port.sent.find((m) => m.id === 3).error.name, "AbortError");
    assert.equal(port.sent.some((m) => m.type === "started" && m.ref === 3), false);
  });

  test("an old worker without queue events keeps the plain answer timeout", async () => {
    const backend = gatedBackend();             // no reportsQueueStart
    const engine = createEngine({ core: mockCore(), backend: () => backend, cache: null, timeoutMs: 20 });
    await engine.load(A);
    const p = engine.generate({ desc, rows, policy });
    await until(() => backend.resets === 1, "dead-worker reset after the plain timeout", 1000);
    await until(() => backend.gates.length === 2, "retry");
    backend.gates[1].resolve(answer());
    assert.equal((await p).source, A);
  });
});
