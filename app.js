// Backend JSON in, a layout out: a small model in the browser (WebLLM on
// WebGPU) reads a description of the data and fills a layout spec whose
// schema only allows this page's own components and the data's own keys.
// The page renders the spec; record text is only ever set with textContent.
import { CreateWebWorkerMLCEngine } from "https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.88/+esm";
import { SAMPLES } from "./samples.js";

const LAYOUTS = ["cards", "list", "table", "gallery", "timeline"];
const NONE = "none";
const $ = (id) => document.getElementById(id);

// ---- data → rows → description ---------------------------------------------

function toRows(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object") {
    for (const k of ["results", "items", "data", "rows"]) if (Array.isArray(data[k])) return data[k];
    return [data];
  }
  return [];
}

function flatten(row) {
  const out = {};
  for (const [k, v] of Object.entries(row || {})) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(v)) if (typeof v2 !== "object" || v2 === null) out[`${k}.${k2}`] = v2;
    } else if (!Array.isArray(v)) out[k] = v;
  }
  return out;
}

const isImage = (v) => typeof v === "string" && (/^data:image\//.test(v) || /^https?:\/\/\S+\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(v));
const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v));

function describe(rows) {
  const keys = new Map();
  for (const row of rows) for (const [k, v] of Object.entries(row)) {
    if (!keys.has(k)) keys.set(k, []);
    keys.get(k).push(v);
  }
  return [...keys].map(([key, vals]) => {
    const present = vals.filter((v) => v !== null && v !== undefined && v !== "");
    const kind = present.every((v) => typeof v === "number") ? "number"
      : present.every((v) => typeof v === "boolean") ? "boolean"
      : present.every(isImage) ? "image"
      : present.every(isDate) ? "date"
      : present.some((v) => String(v).length > 80) ? "long text" : "short text";
    const distinct = new Set(present.map(String)).size;
    const sample = kind === "image" ? "(image url)" : String(present[0] ?? "").slice(0, 48);
    return { key, kind, distinct, sample };
  });
}

// ---- the spec's schema: only our layouts, only the data's keys -------------

// Each slot offers only the fields of a fitting kind, and a layout is offered
// only when the data has what it needs, so the grammar itself rules out a
// gallery without images or a badge that is a paragraph.
function layoutSchema(desc) {
  const keysOf = (pred) => desc.filter(pred).map((d) => d.key);
  const keys = keysOf(() => true);
  const key = { type: "string", enum: keys };
  const opt = (pred) => ({ type: "string", enum: [...keysOf(pred), NONE] });
  const images = keysOf((d) => d.kind === "image"), dates = keysOf((d) => d.kind === "date");
  const layouts = LAYOUTS.filter((l) => (l !== "gallery" || images.length) && (l !== "timeline" || dates.length));
  return {
    type: "object",
    properties: {
      layout: { type: "string", enum: layouts },
      title: { type: "string", maxLength: 60 },
      primary: { type: "string", enum: keysOf((d) => d.kind !== "image") },
      secondary: opt((d) => d.kind !== "image"),
      badge: opt((d) => d.kind === "short text" || d.kind === "boolean"),
      image: opt((d) => d.kind === "image"),
      date: opt((d) => d.kind === "date"),
      columns: { type: "array", items: key, minItems: 1, maxItems: 6 },
      sort_by: opt((d) => d.kind !== "image" && d.kind !== "long text"),
      sort_desc: { type: "boolean" },
      group_by: opt((d) => d.kind === "short text" || d.kind === "boolean"),
      reason: { type: "string", maxLength: 90 },
    },
    required: ["layout", "title", "primary", "secondary", "badge", "image", "date",
               "columns", "sort_by", "sort_desc", "group_by", "reason"],
    additionalProperties: false,
  };
}

function prompt(desc, rows, hint) {
  const role = (d) => d.distinct === rows.length ? "unique per row" : d.distinct <= 4 ? "category" : "varies";
  const fields = desc.map((d) => `- ${d.key}: ${d.kind}, ${role(d)}, e.g. "${d.sample}"`).join("\n");
  const has = (k) => desc.some((d) => d.kind === k);
  const facts = [
    has("image") && "There is an image field: use gallery.",
    has("long text") && "There is a long text field: use cards, with it as secondary.",
    has("date") && !has("image") && "Rows are dated events: timeline fits if order in time matters.",
  ].filter(Boolean).join(" ");
  return [
    { role: "system", content:
      "You decide how a screen shows a dataset. Answer with the layout spec only.\n" +
      "Layouts: gallery = items with an image; cards = items with a long text body; " +
      "timeline = dated events; table = only numeric or yes/no measurements compared row by row; " +
      "list = short items with one main line.\n" +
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
  const primary = shortText.find((d) => /title|name|summary/i.test(d.key))?.key ?? shortText[0]?.key ?? desc[0].key;
  const nums = desc.filter((d) => d.kind === "number" || d.kind === "boolean").length;
  const layout = by("image") !== NONE ? "gallery" : by("long text") !== NONE ? "cards"
    : nums >= 3 ? "table" : by("date") !== NONE ? "timeline" : "list";
  const badge = desc.find((d) => d.kind === "short text" && d.key !== primary && d.distinct < rows && !/(^|\.)id$/i.test(d.key))?.key ?? NONE;
  return {
    reason: "rules: image → gallery, long text → cards, 3+ numbers → table, date → timeline, else list",
    layout, title: "Data", primary, secondary: by("long text"), badge, image: by("image"), date: by("date"),
    columns: desc.filter((d) => d.kind !== "image" && d.kind !== "long text").slice(0, 6).map((d) => d.key),
    sort_by: NONE, sort_desc: false, group_by: NONE,
  };
}

// ---- renderers ---------------------------------------------------------------

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}
const val = (row, k) => (k && k !== NONE ? row[k] : undefined);
const fmt = (v) => (typeof v === "boolean" ? (v ? "yes" : "no") : v ?? "");

function img(src, alt) {
  if (!isImage(src)) return null;
  const i = el("img");
  i.src = src; i.alt = alt || ""; i.loading = "lazy"; i.referrerPolicy = "no-referrer";
  return i;
}

function item(spec, row, cls) {
  const box = el("article", cls);
  const im = spec.layout === "gallery" ? img(val(row, spec.image), val(row, spec.primary)) : null;
  if (im) box.appendChild(im);
  const head = el("div", "head");
  head.appendChild(el("strong", null, fmt(val(row, spec.primary))));
  if (val(row, spec.badge) !== undefined) head.appendChild(el("span", "badge", fmt(val(row, spec.badge))));
  box.appendChild(head);
  if (spec.layout !== "list" && val(row, spec.secondary) !== undefined && spec.secondary !== spec.primary) {
    box.appendChild(el("p", "body", fmt(val(row, spec.secondary))));
  }
  const meta = spec.columns.filter((k) => ![spec.primary, spec.secondary, spec.badge, spec.image, spec.date].includes(k));
  if (meta.length) {
    const dl = el("dl", "meta");
    for (const k of meta) { dl.appendChild(el("dt", null, k)); dl.appendChild(el("dd", null, fmt(row[k]))); }
    box.appendChild(dl);
  }
  return box;
}

function table(spec, rows) {
  const t = el("table");
  const tr = el("tr");
  for (const k of spec.columns) tr.appendChild(el("th", null, k));
  t.appendChild(el("thead")).appendChild(tr);
  const body = t.appendChild(el("tbody"));
  for (const row of rows) {
    const r = el("tr");
    for (const k of spec.columns) {
      const v = row[k];
      r.appendChild(el("td", typeof v === "number" ? "num" : null, fmt(v)));
    }
    body.appendChild(r);
  }
  return t;
}

function timeline(spec, rows) {
  const ol = el("ol", "timeline");
  for (const row of rows) {
    const li = el("li");
    li.appendChild(el("time", null, fmt(val(row, spec.date))));
    li.appendChild(item({ ...spec, layout: "list" }, row, "entry"));
    ol.appendChild(li);
  }
  return ol;
}

function renderSpec(spec, rows, into) {
  into.replaceChildren();
  into.appendChild(el("h2", null, spec.title));
  let list = rows.slice();
  if (spec.layout === "timeline" && spec.date !== NONE && spec.sort_by === NONE) spec = { ...spec, sort_by: spec.date };
  if (spec.sort_by !== NONE) {
    const k = spec.sort_by, d = spec.sort_desc ? -1 : 1;
    list.sort((a, b) => (a[k] > b[k] ? d : a[k] < b[k] ? -d : 0));
  }
  const groups = spec.group_by !== NONE
    ? [...Map.groupBy(list, (r) => String(fmt(r[spec.group_by])))] : [[null, list]];
  for (const [name, members] of groups) {
    const section = into.appendChild(el("section"));
    if (name !== null) section.appendChild(el("h3", null, `${spec.group_by}: ${name}`));
    if (spec.layout === "table") section.appendChild(table(spec, members));
    else if (spec.layout === "timeline") section.appendChild(timeline(spec, members));
    else {
      const wrap = section.appendChild(el("div", spec.layout));
      for (const row of members) wrap.appendChild(item(spec, row, "item"));
    }
  }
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
  const schema = layoutSchema(desc);
  const t0 = performance.now();
  const reply = await engine.chat.completions.create({
    messages: prompt(desc, rows, hint),
    response_format: { type: "json_object", schema: JSON.stringify(schema) },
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
  const tps = u.extra && u.extra.decode_tokens_per_s;
  return { spec, ms, tokens: u.completion_tokens, prompt: u.prompt_tokens, tps };
}

// ---- page --------------------------------------------------------------------

function setStatus(text) { $("status").textContent = text; }

function currentData() {
  const name = $("dataset").value;
  if (name !== "paste") return SAMPLES[name];
  return JSON.parse($("paste").value);
}

function show(spec, rows, label) {
  $("spec").textContent = JSON.stringify(spec, null, 2);
  $("decided-by").textContent = label;
  renderSpec(spec, rows, $("view"));
}

async function run() {
  let data;
  try { data = currentData(); } catch (e) { setStatus("That JSON does not parse: " + e.message); return; }
  const rows = toRows(data).map(flatten).filter((r) => Object.keys(r).length);
  if (!rows.length) { setStatus("No rows found in that data."); return; }
  const desc = describe(rows);
  show(heuristic(desc, rows.length), rows, "rules (instant)");
  if (!engine) { setStatus(hasGpu ? "Rules only. Load a model to let it choose." : "No WebGPU here: rules only. Use Chrome or Edge with WebGPU."); return; }
  setStatus("The model is choosing…");
  try {
    const r = await askModel(desc, rows, $("hint").value.trim());
    show(tidy(r.spec, desc, rows), rows, `${engineModel}`);
    setStatus(`Chosen in ${(r.ms / 1000).toFixed(2)} s · ${r.prompt ?? "?"} prompt + ${r.tokens ?? "?"} output tokens` +
              (r.tps ? ` · ${r.tps.toFixed(0)} tok/s` : ""));
  } catch (e) {
    setStatus("The model failed: " + (e && e.message ? e.message : e) + " (the rules' layout stays)");
  }
}

let hasGpu = false;

async function start() {
  hasGpu = !!(navigator.gpu && (await navigator.gpu.requestAdapter()));
  $("load").disabled = !hasGpu;
  for (const name of Object.keys(SAMPLES)) $("dataset").appendChild(new Option(name, name));
  $("dataset").appendChild(new Option("Paste JSON…", "paste"));
  $("dataset").addEventListener("change", () => { $("paste").hidden = $("dataset").value !== "paste"; run(); });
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
