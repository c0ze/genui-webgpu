// Backend JSON in, a layout out: a small model in the browser (WebLLM on
// WebGPU) reads a description of the data and fills a layout spec whose
// schema only allows this page's own components, styles and the data's own
// keys. data.js cleans the data first; render.js draws the spec.
import { CreateWebWorkerMLCEngine } from "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm";
import { prepare } from "./data.js";
import { LAYOUTS, NONE, STYLES, renderSpec } from "./render.js";
import { BROKEN, SAMPLES, SOURCES } from "./samples.js";

const $ = (id) => document.getElementById(id);

// ---- the spec's schema: our layouts and styles, the data's keys by kind ------

// Each slot offers only the fields of a fitting kind, and a layout is offered
// only when the data has what it needs, so the grammar itself rules out a
// gallery without images or a badge that is a paragraph.
function layoutSchema(desc) {
  const keysOf = (pred) => desc.filter(pred).map((d) => d.key);
  const opt = (pred) => ({ type: "string", enum: [...keysOf(pred), NONE] });
  const images = keysOf((d) => d.kind === "image"), dates = keysOf((d) => d.kind === "date");
  const layouts = LAYOUTS.filter((l) => (l !== "gallery" || images.length) && (l !== "timeline" || dates.length));
  return {
    type: "object",
    properties: {
      layout: { type: "string", enum: layouts },
      style: { type: "string", enum: STYLES },
      title: { type: "string", maxLength: 60 },
      primary: { type: "string", enum: keysOf((d) => d.kind !== "image" && d.kind !== "link") },
      secondary: opt((d) => d.kind !== "image" && d.kind !== "link"),
      badge: opt((d) => d.kind === "short text" || d.kind === "boolean"),
      // (links fill columns only: they are no title, badge or body)
      image: opt((d) => d.kind === "image"),
      date: opt((d) => d.kind === "date"),
      columns: { type: "array", items: { type: "string", enum: keysOf(() => true) }, minItems: 1, maxItems: 6 },
      sort_by: opt((d) => d.kind !== "image" && d.kind !== "long text" && d.kind !== "link"),
      sort_desc: { type: "boolean" },
      group_by: opt((d) => d.kind === "short text" || d.kind === "boolean"),
      reason: { type: "string", maxLength: 90 },
    },
    required: ["layout", "style", "title", "primary", "secondary", "badge", "image", "date",
               "columns", "sort_by", "sort_desc", "group_by", "reason"],
    additionalProperties: false,
  };
}

function prompt(desc, rows, hint) {
  const role = (d) => d.distinct === rows.length ? "unique per row" : d.distinct <= 4 ? "category" : "varies";
  const gaps = (d) => (d.filled < rows.length ? `, ${rows.length - d.filled} empty` : "");
  const fields = desc.map((d) => `- ${d.key}: ${d.kind}, ${role(d)}${gaps(d)}, e.g. "${d.sample}"`).join("\n");
  const has = (k) => desc.some((d) => d.kind === k);
  const facts = [
    has("image") && "There is an image field: use gallery.",
    has("long text") && "There is a long text field: use cards, with it as secondary.",
    has("date") && !has("image") && "Rows are dated events: timeline fits if order in time matters.",
    desc.some((d) => /^(f|col|field)_?\d+$/i.test(d.key)) && "Field names are codes: judge each field by its example value.",
  ].filter(Boolean).join(" ");
  return [
    { role: "system", content:
      "You decide how a screen shows a dataset. Answer with the layout spec only.\n" +
      "Layouts: gallery = items with an image; cards = items with a long text body; " +
      "timeline = dated events; table = only numeric or yes/no measurements compared row by row; " +
      "list = short items with one main line.\n" +
      "Styles: paper = calm default; terminal = logs, metrics, technical data; " +
      "workbench = retro computing, games, old software; editorial = films, books, people, long reading.\n" +
      "primary: the field a person reads first (a title or name, not an id). " +
      "badge: a category field, or none. columns: fields worth showing, most important first. " +
      "group_by: a category field, or none; never a unique-per-row field. " +
      "sort_by: the field a person would rank by, or none. title: a short heading naming what the rows are. " +
      "reason: a few words." },
    { role: "user", content:
      `${rows.length} rows. Fields:\n${fields}` + (facts ? `\n${facts}` : "") + (hint ? `\nThe viewer asks: ${hint}` : "") },
  ];
}

// Slots the schema cannot police: a unique-per-row field is no group or badge.
function tidy(spec, desc, rows) {
  const unique = new Set(desc.filter((d) => d.distinct === rows.length).map((d) => d.key));
  if (unique.has(spec.group_by)) spec.group_by = NONE;
  if (unique.has(spec.badge)) spec.badge = NONE;
  return spec;
}

// ---- the same choice by rules, shown while the model loads -----------------

function heuristic(desc, rows) {
  const by = (k) => desc.find((d) => d.kind === k)?.key ?? NONE;
  const shortText = desc.filter((d) => d.kind === "short text");
  const primary = shortText.find((d) => /title|name|summary|msg/i.test(d.key))?.key ?? shortText[0]?.key ?? desc[0].key;
  const nums = desc.filter((d) => d.kind === "number" || d.kind === "boolean").length;
  const layout = by("image") !== NONE ? "gallery" : by("long text") !== NONE ? "cards"
    : nums >= 3 ? "table" : by("date") !== NONE ? "timeline" : "list";
  const badge = desc.find((d) => d.kind === "short text" && d.key !== primary && d.distinct < rows && !/(^|\.)id$/i.test(d.key))?.key ?? NONE;
  return {
    layout, style: "paper", title: "Data", primary, secondary: by("long text"), badge, image: by("image"), date: by("date"),
    columns: desc.filter((d) => d.kind !== "image" && d.kind !== "long text").slice(0, 6).map((d) => d.key),
    sort_by: NONE, sort_desc: false, group_by: NONE,
    reason: "rules: image → gallery, long text → cards, 3+ numbers → table, date → timeline, else list",
  };
}

// ---- the model ---------------------------------------------------------------

let engine = null;
let engineModel = null;

async function loadModel(modelId) {
  if (engine && engineModel === modelId) return engine;
  if (engine) { await engine.unload(); engine = null; }
  const t0 = performance.now();
  setStatus(`Loading ${modelId}…`);
  engine = await CreateWebWorkerMLCEngine(
    new Worker(new URL("./worker.js", import.meta.url), { type: "module" }),
    modelId,
    { initProgressCallback: (p) => setStatus(p.text) },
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
