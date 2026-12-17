// Backend JSON in, interactive MiniUI + enforced Design System out: a small
// model in the browser (WebLLM on WebGPU) reads a description of the data plus
// an optional System-Prompt Style Contract, and fills a grammar-constrained
// MiniUI spec. data.js cleans the data; design-systems.js compiles policy locks;
// render.js builds interactive components safely with textContent only.
import { CreateWebWorkerMLCEngine, prebuiltAppConfig } from "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm";
import { prepare } from "./data.js";
import { LAYOUTS, STYLE_CONTRACTS, compilePolicy } from "./design-systems.js";
import { renderSpec } from "./render.js";
import { heuristic, layoutSchema, prompt, tidy } from "./spec.js";
import { BROKEN, SAMPLES, SOURCES } from "./samples.js";

const $ = (id) => document.getElementById(id);

// ---- the model ---------------------------------------------------------------

let engine = null;
let engineModel = null;
let worker = null;

// Fine-tuned & Astra Q4-recovered weights served locally from models/, reusing
// WebLLM's prebuilt WASM model library for the matching base & quantization.
const LOCAL_MODELS = [
  { base: "Qwen3-1.7B", id: "Qwen3-1.7B-miniui-q4rec-q4f16_1-MLC" },
  { base: "Qwen3-1.7B", id: "Qwen3-1.7B-genui-q4rec-q4f16_1-MLC" },
  { base: "Qwen3-1.7B", id: "Qwen3-1.7B-genui-q4f16_1-MLC" },
  { base: "Qwen3-0.6B", id: "Qwen3-0.6B-genui-q4f16_1-MLC" },
].map(({ base, id }) => {
  const lib = prebuiltAppConfig.model_list.find((m) => m.model_id === `${base}-q4f16_1-MLC`);
  return { ...lib, model: new URL(`models/${id}/`, location.href).href, model_id: id };
});
const appConfig = { ...prebuiltAppConfig, model_list: [...prebuiltAppConfig.model_list, ...LOCAL_MODELS] };

function dropEngine() {
  if (worker) worker.terminate();
  worker = null; engine = null; engineModel = null;
}

async function loadModel(modelId) {
  if (engine && engineModel === modelId) return engine;
  dropEngine();
  const t0 = performance.now();
  setStatus(`Loading ${modelId}…`);
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  engine = await CreateWebWorkerMLCEngine(worker, modelId,
    { appConfig, initProgressCallback: (p) => setStatus(p.text) });
  engineModel = modelId;
  setStatus(`${modelId} ready in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  return engine;
}

const MODEL_TIMEOUT_MS = 90_000;
const isDeadWorker = (e) => /GrammarMatcherInitError|Aborted\(|timed out/.test(e && e.message ? e.message : String(e));

async function askModel(desc, rows, hint, policy) {
  const t0 = performance.now();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer: timed out after ${MODEL_TIMEOUT_MS / 1000} s`)), MODEL_TIMEOUT_MS);
  });
  const reply = await Promise.race([timeout, engine.chat.completions.create({
    messages: prompt(desc, rows, hint, policy),
    response_format: { type: "json_object", schema: JSON.stringify(layoutSchema(desc, policy)) },
    temperature: 0.2,
    max_tokens: 512,
    extra_body: { enable_thinking: false },
  })]).finally(() => clearTimeout(timer));
  const ms = performance.now() - t0;
  const raw = reply.choices[0].message.content;
  const spec = JSON.parse(raw.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, ""));
  const u = reply.usage || {};
  return { spec, ms, tokens: u.completion_tokens, prompt: u.prompt_tokens, tps: u.extra && u.extra.decode_tokens_per_s };
}

// ---- page & policy state ----------------------------------------------------

function setStatus(text) { $("status").textContent = text; }

function activePolicy() {
  return compilePolicy($("contract").value, $("style-prompt").value);
}

function renderPolicyLocks(policy) {
  const host = $("contract-locks");
  host.replaceChildren();
  if (!policy.summary.length) {
    const span = document.createElement("span");
    span.className = "label";
    span.textContent = "No hard locks (model chooses all 6 design axes & components)";
    host.appendChild(span);
    return;
  }
  for (const text of policy.summary) {
    const pill = document.createElement("span");
    pill.className = "lock-pill";
    pill.textContent = text;
    host.appendChild(pill);
  }
}

const fetched = new Map();
async function currentInput() {
  const value = $("dataset").value, at = value.indexOf(":");
  const kind = value.slice(0, at), name = value.slice(at + 1);
  if (kind === "sample") return SAMPLES[name];
  if (kind === "broken") return BROKEN[name];
  if (kind === "paste") return $("paste").value;
  const url = SOURCES[name];
  if (!fetched.has(url)) {
    setStatus(`Fetching ${new URL(url).host}…`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    fetched.set(url, await res.json());
  }
  $("source").textContent = url;
  return fetched.get(url);
}

let current = null;   // { spec, desc, rows, label }
let runSeq = 0;

function show(spec, desc, rows, label, policy) {
  current = { spec, desc, rows, label };
  const layoutOverride = $("layout-override").value;
  const effectiveSpec = tidy(
    layoutOverride === "auto" ? spec : { ...spec, layout: layoutOverride },
    desc,
    rows,
    policy,
  );
  // If user explicitly forced a layout preview in the dropdown, honor it even over contract locks
  if (layoutOverride !== "auto") effectiveSpec.layout = layoutOverride;

  $("spec").textContent = JSON.stringify(effectiveSpec, null, 2);
  const notes = [label];
  if (policy.id !== "auto") notes.push(`contract: ${policy.presetId}${policy.id.includes("+custom") ? "+custom" : ""}`);
  if (layoutOverride !== "auto") notes.push(`preview: ${layoutOverride}`);
  $("decided-by").textContent = notes.join(" · ");
  renderSpec(effectiveSpec, rows.slice(0, 60), $("view"), policy);
}

async function run() {
  const seq = ++runSeq;
  $("source").textContent = "";
  const policy = activePolicy();
  renderPolicyLocks(policy);

  let prepared;
  try { prepared = prepare(await currentInput()); }
  catch (e) { if (seq === runSeq) { setStatus("Could not read that data: " + e.message); $("fixes").textContent = ""; } return; }
  if (seq !== runSeq) return;
  const { rows, desc, fixes } = prepared;
  if (!rows.length || !desc.length) { setStatus("No rows found in that data."); return; }
  $("fixes").textContent = fixes.length ? "Repaired: " + fixes.join(" · ") : "";

  show(heuristic(desc, rows, policy), desc, rows, "rules (instant)", policy);
  if (!engine) {
    setStatus(hasGpu ? "Rules only (instant MiniUI). Load a model to let WebGPU choose." : "No WebGPU here: rules only. Use Chrome or Edge with WebGPU.");
    return;
  }

  setStatus("The model is choosing components & design tokens…");
  try {
    const hint = $("hint").value.trim();
    let r;
    try { r = await askModel(desc, rows, hint, policy); }
    catch (e) {
      if (!isDeadWorker(e)) throw e;
      const id = engineModel;
      dropEngine();
      setStatus("The grammar compiler ran out of memory. Reloading the model…");
      await loadModel(id);
      setStatus("The model is choosing…");
      r = await askModel(desc, rows, hint, policy);
    }
    if (seq !== runSeq) return;
    show(tidy(r.spec, desc, rows, policy), desc, rows, engineModel, policy);
    setStatus(`Chosen in ${(r.ms / 1000).toFixed(2)} s · ${r.prompt ?? "?"} prompt + ${r.tokens ?? "?"} output tokens` +
              (r.tps ? ` · ${r.tps.toFixed(0)} tok/s` : ""));
  } catch (e) {
    if (seq !== runSeq) return;
    const msg = e && e.message ? e.message : String(e);
    if (/mapAsync|device (was )?lost|ModelNotLoaded|GPUDevice/i.test(msg)) {
      dropEngine();
      setStatus("The GPU device was lost (driver reset or timeout). The rules' layout stays; load the model again to retry.");
      return;
    }
    if (isDeadWorker(e)) dropEngine();
    setStatus("The model failed: " + msg + " (the rules' layout stays)");
  }
}

let hasGpu = false;

function group(label, kind, names) {
  const g = document.createElement("optgroup");
  g.label = label;
  for (const n of names) g.appendChild(new Option(n, `${kind}:${n}`));
  $("dataset").appendChild(g);
}

async function start() {
  hasGpu = !!(navigator.gpu && (await navigator.gpu.requestAdapter()));
  $("load").disabled = !hasGpu;

  group("Samples", "sample", Object.keys(SAMPLES));
  group("Public APIs (fetched live)", "api", Object.keys(SOURCES));
  group("Broken data", "broken", Object.keys(BROKEN));
  group("Your data", "paste", ["Paste JSON, JSON lines or CSV…"]);

  for (const c of Object.values(STYLE_CONTRACTS)) {
    $("contract").appendChild(new Option(c.label, c.id));
  }
  $("layout-override").appendChild(new Option("Layout: auto", "auto"));
  for (const l of LAYOUTS) {
    $("layout-override").appendChild(new Option(`Preview: ${l.replace("_", " ")}`, l));
  }

  $("toggle-prompt").addEventListener("click", () => {
    const box = $("style-prompt");
    box.hidden = !box.hidden;
    $("toggle-prompt").textContent = box.hidden ? "System prompt rules ▾" : "System prompt rules ▴";
  });

  let promptTimer = null;
  $("style-prompt").addEventListener("input", () => {
    const p = activePolicy();
    renderPolicyLocks(p);
    clearTimeout(promptTimer);
    promptTimer = setTimeout(() => {
      if (current) show(heuristic(current.desc, current.rows, p), current.desc, current.rows, "rules (live contract)", p);
    }, 180);
  });

  $("contract").addEventListener("change", () => {
    renderPolicyLocks(activePolicy());
    run();
  });

  $("layout-override").addEventListener("change", () => {
    if (current) show(current.spec, current.desc, current.rows, current.label, activePolicy());
  });

  $("dataset").addEventListener("change", () => {
    $("paste").hidden = !$("dataset").value.startsWith("paste:");
    run();
  });
  $("run").addEventListener("click", run);
  $("hint").addEventListener("keydown", (e) => { if (e.key === "Enter") run(); });
  $("load").addEventListener("click", async () => {
    $("load").disabled = true;
    try { await loadModel($("model").value); await run(); }
    catch (e) { setStatus("Could not load the model: " + (e && e.message ? e.message : e)); }
    finally { $("load").disabled = false; }
  });

  renderPolicyLocks(activePolicy());
  run();
}

start();
