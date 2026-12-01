// Backend JSON in, a layout out: a small model in the browser (WebLLM on
// WebGPU) reads a description of the data and fills a layout spec whose
// schema only allows this page's own components, styles and the data's own
// keys. data.js cleans the data first; render.js draws the spec.
import { CreateWebWorkerMLCEngine, prebuiltAppConfig } from "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm";
import { prepare } from "./data.js";
import { STYLES, renderSpec } from "./render.js";
import { heuristic, layoutSchema, prompt, tidy } from "./spec.js";
import { BROKEN, SAMPLES, SOURCES } from "./samples.js";

const $ = (id) => document.getElementById(id);

// ---- the model ---------------------------------------------------------------

let engine = null;
let engineModel = null;

// The fine-tuned models (train/): our weights, served from this page's models/
// folder (train/convert.sh), with WebLLM's own prebuilt library for the same base
// and quantization, since a LoRA merged into the base changes only the weights.
const FINE_TUNED = ["Qwen3-1.7B", "Qwen3-0.6B"].map((base) => {
  const lib = prebuiltAppConfig.model_list.find((m) => m.model_id === `${base}-q4f16_1-MLC`);
  return { ...lib, model: new URL(`models/${base}-genui-q4f16_1-MLC/`, location.href).href,
           model_id: `${base}-genui-q4f16_1-MLC` };
});
const appConfig = { ...prebuiltAppConfig, model_list: [...prebuiltAppConfig.model_list, ...FINE_TUNED] };

async function loadModel(modelId) {
  if (engine && engineModel === modelId) return engine;
  if (engine) { await engine.unload(); engine = null; }
  const t0 = performance.now();
  setStatus(`Loading ${modelId}…`);
  engine = await CreateWebWorkerMLCEngine(
    new Worker(new URL("./worker.js", import.meta.url), { type: "module" }),
    modelId,
    { appConfig, initProgressCallback: (p) => setStatus(p.text) },
  );
  engineModel = modelId;
  setStatus(`${modelId} ready in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  return engine;
}

async function askModel(desc, rows, hint) {
  const t0 = performance.now();
  const reply = await engine.chat.completions.create({
    messages: prompt(desc, rows, hint),
    response_format: { type: "json_object", schema: JSON.stringify(layoutSchema(desc)) },
    temperature: 0.2,
    max_tokens: 400,
    extra_body: { enable_thinking: false },
  });
  const ms = performance.now() - t0;
  // Qwen3 with thinking off still emits an empty <think></think> before the
  // grammar-constrained JSON (WebLLM 0.2.88); drop it.
  const raw = reply.choices[0].message.content;
  const spec = JSON.parse(raw.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, ""));
  const u = reply.usage || {};
  return { spec, ms, tokens: u.completion_tokens, prompt: u.prompt_tokens, tps: u.extra && u.extra.decode_tokens_per_s };
}

// ---- page --------------------------------------------------------------------

function setStatus(text) { $("status").textContent = text; }

const fetched = new Map();   // url → parsed JSON, so re-runs do not refetch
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

let current = null;   // { spec, rows, label } last shown, for the style override
function show(spec, rows, label) {
  current = { spec, rows, label };
  const override = $("style").value;
  const style = override === "auto" ? spec.style : override;
  $("spec").textContent = JSON.stringify(spec, null, 2);
  $("decided-by").textContent = label + (override === "auto" ? "" : ` · style set to ${override}`);
  renderSpec(spec, rows.slice(0, 60), $("view"), style);
}

async function run() {
  $("source").textContent = "";
  let prepared;
  try { prepared = prepare(await currentInput()); }
  catch (e) { setStatus("Could not read that data: " + e.message); $("fixes").textContent = ""; return; }
  const { rows, desc, fixes } = prepared;
  if (!rows.length || !desc.length) { setStatus("No rows found in that data."); return; }
  $("fixes").textContent = fixes.length ? "Repaired: " + fixes.join(" · ") : "";
  show(heuristic(desc, rows.length), rows, "rules (instant)");
  if (!engine) { setStatus(hasGpu ? "Rules only. Load a model to let it choose." : "No WebGPU here: rules only. Use Chrome or Edge with WebGPU."); return; }
  setStatus("The model is choosing…");
  try {
    const r = await askModel(desc, rows, $("hint").value.trim());
    show(tidy(r.spec, desc, rows), rows, engineModel);
    setStatus(`Chosen in ${(r.ms / 1000).toFixed(2)} s · ${r.prompt ?? "?"} prompt + ${r.tokens ?? "?"} output tokens` +
              (r.tps ? ` · ${r.tps.toFixed(0)} tok/s` : ""));
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    // A lost GPU device (driver reset, timeout, another app taking the GPU)
    // leaves the engine unusable: drop it so the next Load starts clean.
    if (/mapAsync|device (was )?lost|ModelNotLoaded|GPUDevice/i.test(msg)) {
      engine = null; engineModel = null;
      setStatus("The GPU device was lost (driver reset or timeout). The rules' layout stays; load the model again to retry.");
      return;
    }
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
  $("style").appendChild(new Option("Style: model's choice", "auto"));
  for (const s of STYLES) $("style").appendChild(new Option(`Style: ${s}`, s));
  $("dataset").addEventListener("change", () => { $("paste").hidden = !$("dataset").value.startsWith("paste:"); run(); });
  $("style").addEventListener("change", () => current && show(current.spec, current.rows, current.label));
  $("run").addEventListener("click", run);
  $("hint").addEventListener("keydown", (e) => { if (e.key === "Enter") run(); });
  $("load").addEventListener("click", async () => {
    $("load").disabled = true;
    try { await loadModel($("model").value); await run(); }
    catch (e) { setStatus("Could not load the model: " + (e && e.message ? e.message : e)); }
    finally { $("load").disabled = false; }
  });
  run();
}

start();
