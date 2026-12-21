// miniui-gen playground. No build step: everything is native ESM loaded from
// ../src, so this page runs as-is on GitHub Pages or `python3 -m http.server`.
import { registerGenUIElement } from "../src/components/index.js";
import { createEngine } from "../src/webgpu/index.js";
import { LAYOUTS, STYLE_CONTRACTS, compilePolicy, createRegistry, resolveCrosslink } from "../src/core/index.js";
import { CHART_NAMES, registerCharts } from "../src/charts/index.js";
import { BROKEN, SAMPLES, SOURCES } from "./samples.js";

registerGenUIElement();

const $ = (id) => document.getElementById(id);
const view = $("view");

// ---- engine --------------------------------------------------------------------

const engine = createEngine({
  preferSharedWorker: true,
  // c0ze.github.io hosts several projects on one origin (one IndexedDB):
  // keep this playground's cached specs apart from theirs.
  namespace: "genui-webgpu-demo",
  onProgress: (report) => {
    const bar = $("progress-bar");
    bar.parentElement.hidden = false;
    if (typeof report.progress === "number") bar.style.width = `${Math.round(report.progress * 100)}%`;
    $("model-status").textContent = report.text || "";
  },
});
view.engine = engine;

// ---- custom component: stat_cards ---------------------------------------------------
// Bring-your-own-components: registered components join the layout enum in
// the grammar and the prompt, so the model can pick them like built-ins.

const registry = createRegistry();
const numberFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function statCards(ctx) {
  const rows = ctx.rows || [];
  const keys = rows.length ? Object.keys(rows[0]).filter((k) => rows.some((r) => typeof r[k] === "number")) : [];
  const grid = document.createElement("div");
  grid.setAttribute("role", "list");
  Object.assign(grid.style, {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
    gap: "var(--ds-gap, 12px)",
  });
  for (const key of keys.slice(0, 8)) {
    const vals = rows.map((r) => r[key]).filter((v) => typeof v === "number" && Number.isFinite(v));
    if (!vals.length) continue;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const card = document.createElement("div");
    card.setAttribute("role", "listitem");
    Object.assign(card.style, {
      background: "var(--ds-surface, #fff)",
      color: "var(--ds-text, inherit)",
      border: "var(--ds-border-w, 1px) var(--ds-border-style, solid) var(--ds-line, #ddd)",
      borderRadius: "var(--ds-radius, 10px)",
      boxShadow: "var(--ds-shadow, none)",
      padding: "var(--ds-pad, 14px)",
    });
    const label = document.createElement("div");
    label.textContent = key;
    Object.assign(label.style, { fontSize: "12px", color: "var(--ds-muted, #666)", textTransform: "var(--ds-eyebrow-transform, uppercase)", letterSpacing: ".04em" });
    const big = document.createElement("div");
    big.textContent = numberFmt.format(mean);
    Object.assign(big.style, { fontSize: "28px", fontWeight: "700", fontFamily: "var(--ds-hfont, inherit)", margin: "4px 0" });
    const range = document.createElement("div");
    range.textContent = `mean · ${numberFmt.format(min)} – ${numberFmt.format(max)} · ${vals.length} rows`;
    Object.assign(range.style, { fontSize: "12px", color: "var(--ds-muted, #666)" });
    const track = document.createElement("div");
    Object.assign(track.style, { height: "6px", marginTop: "10px", borderRadius: "999px", background: "var(--ds-surface-2, #eee)", overflow: "hidden" });
    const fill = document.createElement("div");
    const pct = max === min ? 100 : ((mean - min) / (max - min)) * 100;
    Object.assign(fill.style, { width: `${Math.max(4, pct)}%`, height: "100%", background: "var(--ds-accent, #4f46e5)" });
    track.appendChild(fill);
    card.append(label, big, range, track);
    grid.appendChild(card);
  }
  if (!grid.children.length) {
    const empty = document.createElement("p");
    empty.textContent = "No numeric fields to summarize.";
    grid.appendChild(empty);
  }
  return grid;
}

registry.register("stat_cards", {
  description: "KPI stat cards: one card per numeric field with mean, min and max, for quick numeric summaries",
  when: (desc) => desc.filter((d) => d.kind === "number").length >= 2,
  render: statCards,
});

// The optional SVG charts pack (miniui-gen/charts): bar_chart, line_chart and
// distribution, each eligible only for data it can draw (try Open-Meteo).
registerCharts(registry);
const CUSTOM_LAYOUTS = ["stat_cards", ...CHART_NAMES];

// ---- row actions ------------------------------------------------------------------------

const flagged = new Set();
const ACTIONS = [
  {
    id: "inspect",
    label: "Inspect JSON",
    onClick: (row, index) => {
      $("inspect-title").textContent = `Row ${index + 1}`;
      $("inspect-json").textContent = JSON.stringify(row, null, 2);
      $("inspect").showModal();
    },
  },
  {
    id: "flag",
    label: "Flag item",
    variant: "danger",
    onClick: (row, index) => {
      if (flagged.has(index)) flagged.delete(index); else flagged.add(index);
    },
  },
];

// ---- event log ------------------------------------------------------------------------------

const MAX_LOG = 80;
let logCount = 0;

function brief(value, max = 140) {
  let text;
  try { text = JSON.stringify(value); } catch { text = String(value); }
  return text && text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function log(type, detail) {
  const li = document.createElement("li");
  li.dataset.type = type;
  const time = document.createElement("time");
  time.textContent = new Date().toLocaleTimeString(undefined, { hour12: false });
  const name = document.createElement("strong");
  name.textContent = type;
  const body = document.createElement("code");
  body.textContent = brief(detail);
  li.append(time, name, body);
  const list = $("log");
  list.prepend(li);
  while (list.children.length > MAX_LOG) list.lastChild.remove();
  logCount++;
  $("log-count").textContent = `(${logCount})`;
}

view.addEventListener("genui:select", (e) => log("genui:select", { index: e.detail.index, row: e.detail.row }));
view.addEventListener("genui:action", (e) => {
  const { action, index, row } = e.detail;
  log("genui:action", { action, index, row, ...(action === "flag" ? { flagged: flagged.has(index) } : {}) });
});
view.addEventListener("genui:error", (e) => {
  const err = e.detail.error;
  log("genui:error", { phase: e.detail.phase, error: err && err.message ? err.message : String(err) });
});
view.addEventListener("genui:status", (e) => {
  const { state, text } = e.detail;
  $("decided").textContent = text || state || "";
  $("decided").dataset.state = state || "";
});
view.addEventListener("genui:spec", (e) => {
  const d = e.detail;
  syncEditor(d.spec, d);
  const parts = [d.cached ? "spec cache" : d.source === "rules" ? "rules" : d.raw || d.source];
  if (d.source === "rules") parts.push("instant");
  else if (Number.isFinite(d.ms)) parts.push(d.cached ? "0 ms" : `${(d.ms / 1000).toFixed(2)} s`);
  if (d.tokens) parts.push(`${d.tokens} tokens`);
  if (Number.isFinite(d.tps)) parts.push(`${Math.round(d.tps)} tok/s`);
  if (d.spec && d.spec.layout) parts.push(`layout ${d.spec.layout}`);
  $("timing").textContent = parts.join(" · ");
  log("genui:spec", { source: d.raw || d.source, cached: d.cached, ms: d.ms, layout: d.spec && d.spec.layout });
  if (Array.isArray(view.fixes)) $("fixes").textContent = view.fixes.length ? `Repaired: ${view.fixes.join(" · ")}` : "";
  updateCacheBadge();
});

engine.addEventListener("status", (e) => {
  const s = e.detail;
  if (s.state === "ready") {
    $("model-status").textContent = `${s.modelId} ready (${s.backend}${s.loadMs ? `, ${(s.loadMs / 1000).toFixed(1)} s` : ""})`;
    $("progress-bar").parentElement.hidden = true;
    hideWebGpuWarning();
  } else if (s.state === "error") {
    $("model-status").textContent = `Model error: ${s.error}`;
    $("progress-bar").parentElement.hidden = true;
    if (isWebGpuFailure(s.error)) showWebGpuWarning(`WebGPU failed (${s.error}). Make sure WebGPU and hardware acceleration are enabled, then retry.`);
  }
});

// ---- WebGPU warning banner ------------------------------------------------------------------

const isWebGpuFailure = (err) => {
  const msg = err && err.message ? err.message : String(err || "");
  return /webgpu|gpuadapter|gpudevice|adapter|device (was )?lost|mapasync|shader-f16|vulkan|requestadapter|not available in this browser/i.test(msg);
};

function showWebGpuWarning(reason) {
  $("webgpu-banner-reason").textContent = reason ||
    "The interactive playground still works using deterministic rules, but loading the local AI model in your browser requires WebGPU.";
  $("webgpu-banner").hidden = false;
}

function hideWebGpuWarning() {
  $("webgpu-banner").hidden = true;
}

$("webgpu-dismiss").addEventListener("click", hideWebGpuWarning);
$("webgpu-retry").addEventListener("click", async () => {
  $("model-status").textContent = "Re-checking WebGPU…";
  try {
    // { fresh: true } skips the engine's cached answer, so enabling WebGPU
    // (or plugging in a GPU) is noticed without a reload.
    await engine.hasWebGPU({ fresh: true });
    await initModels();
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    $("model-status").textContent = `Model check failed: ${msg}`;
    showWebGpuWarning(`WebGPU check failed (${msg}). Enable WebGPU in your browser settings and reload.`);
  }
});

// ---- cache ------------------------------------------------------------------------------------

async function updateCacheBadge() {
  if (!engine.cache) return;
  try {
    const s = await engine.cache.stats();
    const where = s.backend === "indexeddb" ? "IndexedDB" : "memory";
    $("cache-badge").textContent = `${where} · ${s.entries} spec${s.entries === 1 ? "" : "s"} · ${s.hits} hit${s.hits === 1 ? "" : "s"}`;
    $("cache-badge").title = s.fallbackReason ? `Fell back to memory: ${s.fallbackReason}` : `${s.dbName} / ${s.storeName}, max ${s.maxEntries}`;
  } catch {
    $("cache-badge").textContent = "cache unavailable";
  }
}

$("clear-cache").addEventListener("click", async () => {
  await engine.cache.clear();
  log("cache", { cleared: true });
  updateCacheBadge();
});

// ---- data ---------------------------------------------------------------------------------------

function group(label, kind, names) {
  const g = document.createElement("optgroup");
  g.label = label;
  for (const n of names) g.appendChild(new Option(n, `${kind}:${n}`));
  $("dataset").appendChild(g);
}

const fetched = new Map();
const linkCache = new Map();
let navStack = [];
let navAbort = null;
let dataSeq = 0;

// Every data change goes through here: a pinned spec belongs to the data it
// was written for, so switching data hands control back to rules / model.
function setViewData(data) {
  clearOverride({ quiet: true });
  view.data = data;
}

function renderBreadcrumbs(statusNodeOrText = "") {
  const host = $("breadcrumbs");
  const list = $("crumb-list");
  const statusEl = $("nav-status");
  const top = navStack[navStack.length - 1];
  list.replaceChildren();
  statusEl.replaceChildren();
  statusEl.classList.remove("crumb-note");
  host.querySelector(".crumb-more")?.remove();
  if (typeof statusNodeOrText === "string" && statusNodeOrText) {
    statusEl.textContent = statusNodeOrText;
  } else if (statusNodeOrText instanceof Node) {
    statusEl.appendChild(statusNodeOrText);
  } else if (top?.note) {
    // Partial failures of the current entry stay visible until it changes.
    statusEl.textContent = top.note;
    statusEl.classList.add("crumb-note");
  }
  const busy = typeof statusNodeOrText !== "string" || statusNodeOrText.length > 0;
  const more = !busy && top?.truncated && top.detail ? top : null;
  const hasStatus = statusEl.textContent.length > 0 || statusEl.childElementCount > 0;
  if (navStack.length <= 1 && !hasStatus && !more) {
    host.hidden = true;
    return;
  }
  host.hidden = false;
  $("nav-back").disabled = navStack.length <= 1;
  navStack.forEach((entry, idx) => {
    const li = document.createElement("li");
    if (idx < navStack.length - 1) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "crumb-btn";
      b.textContent = entry.label;
      b.addEventListener("click", () => jumpTo(idx));
      li.appendChild(b);
    } else {
      const span = document.createElement("span");
      span.className = "crumb-current";
      span.setAttribute("aria-current", "page");
      span.textContent = entry.label;
      li.appendChild(span);
    }
    list.appendChild(li);
  });
  if (more) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "crumb-more";
    b.textContent = `Load all ${more.total}`;
    b.title = `Fetch the remaining ${more.total - (more.fetchedUrls ?? more.fetched)} linked URLs`;
    b.addEventListener("click", () => loadAll(more));
    host.insertBefore(b, statusEl);
  }
}

function jumpTo(index) {
  if (index < 0 || index >= navStack.length) return;
  navAbort?.abort();
  navAbort = null;
  navStack = navStack.slice(0, index + 1);
  const top = navStack[navStack.length - 1];
  $("source").textContent = top.sourceText || "";
  $("fixes").textContent = "";
  setViewData(top.data);
  renderBreadcrumbs();
}

// A breadcrumb entry for a resolved crosslink: what was fetched, how much of
// it, and enough of the request to fetch the rest later ("Load all N").
function crosslinkEntry(detail, res, targetLabel) {
  const failed = Array.isArray(res.errors) ? res.errors.length : 0;
  const host = (() => { try { return new URL(res.urls[0]).host; } catch { return "the API"; } })();
  const doneUrls = Number.isFinite(res.fetchedUrls) ? res.fetchedUrls : res.fetched;
  return {
    label: res.truncated ? `${targetLabel} (${doneUrls} of ${res.total})` : targetLabel,
    data: res.data,
    sourceText: res.urls.length === 1
      ? res.urls[0]
      : `${res.fetched} linked record${res.fetched === 1 ? "" : "s"} (${doneUrls} of ${res.total} URLs) from ${host}`,
    detail,
    targetLabel,
    truncated: !!res.truncated,
    fetched: res.fetched,
    fetchedUrls: doneUrls,
    total: res.total,
    note: failed ? `${failed} link${failed === 1 ? "" : "s"} failed to load` : "",
  };
}

function logLinkErrors(res) {
  if (Array.isArray(res.errors) && res.errors.length) {
    log("genui:error", { phase: "navigate", failed: res.errors.length, first: res.errors[0] });
  }
}

const LINK_CAP = 16;

async function handleNavigate(detail) {
  if (!detail) return;
  const count = Array.isArray(detail.urls) && detail.urls.length ? detail.urls.length : 1;
  log("genui:navigate", {
    field: detail.field,
    label: detail.label,
    type: detail.type,
    count,
    ...(detail.rowLabel ? { from: detail.rowLabel } : {}),
  });

  navAbort?.abort();
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  navAbort = ctl;

  const rowPart = detail.rowLabel ? String(detail.rowLabel).trim() : "";
  const labelPart = detail.label ? String(detail.label).trim() : String(detail.field || "linked");
  const targetLabel = rowPart && rowPart.toLowerCase() !== labelPart.toLowerCase()
    ? `${rowPart} · ${labelPart}`
    : labelPart;

  renderBreadcrumbs(
    count > 1
      ? `Fetching ${Math.min(count, LINK_CAP)} of ${count} ${labelPart}…`
      : `Fetching ${targetLabel}…`,
  );

  try {
    const res = await resolveCrosslink(detail, {
      limit: LINK_CAP,
      concurrency: 6,
      signal: ctl?.signal,
      cache: linkCache,
    });
    if (ctl?.signal.aborted) return;
    if (navAbort === ctl) navAbort = null;

    if (res.kind === "external") {
      const frag = document.createDocumentFragment();
      frag.append("Webpage (not a JSON API): ");
      const a = document.createElement("a");
      a.href = res.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = `Open ${new URL(res.url).host} ↗`;
      frag.append(a);
      renderBreadcrumbs(frag);
      return;
    }

    logLinkErrors(res);
    const entry = crosslinkEntry(detail, res, targetLabel);
    navStack.push(entry);
    $("source").textContent = entry.sourceText;
    $("fixes").textContent = "";
    setViewData(res.data);
    renderBreadcrumbs();
  } catch (err) {
    if (err?.name === "AbortError" || ctl?.signal.aborted) return;
    if (navAbort === ctl) navAbort = null;
    const msg = err && err.message ? err.message : String(err);
    log("genui:error", { phase: "navigate", error: msg });
    renderBreadcrumbs(`Could not follow link: ${msg}`);
  }
}

// "Load all N": fetch every URL of a truncated list crosslink and replace the
// current breadcrumb entry with the complete result.
async function loadAll(entry) {
  if (!entry?.detail || navStack[navStack.length - 1] !== entry) return;
  const urls = Array.isArray(entry.detail.urls) ? entry.detail.urls : [];
  if (!urls.length) return;
  navAbort?.abort();
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  navAbort = ctl;
  renderBreadcrumbs(`Fetching all ${urls.length} ${entry.detail.label || "linked records"}…`);
  log("crosslink:load-all", { field: entry.detail.field, total: urls.length, had: entry.fetched });
  try {
    const res = await resolveCrosslink(entry.detail, {
      limit: urls.length,
      concurrency: 6,
      signal: ctl?.signal,
      cache: linkCache,
    });
    if (ctl?.signal.aborted) return;
    if (navAbort === ctl) navAbort = null;
    // The user navigated elsewhere meanwhile: drop the answer.
    if (navStack[navStack.length - 1] !== entry) return;
    if (res.kind !== "data") {
      renderBreadcrumbs("Could not load all: the links did not return JSON");
      return;
    }
    logLinkErrors(res);
    const next = crosslinkEntry(entry.detail, res, entry.targetLabel);
    navStack[navStack.length - 1] = next;
    $("source").textContent = next.sourceText;
    $("fixes").textContent = "";
    setViewData(res.data);
    renderBreadcrumbs();
  } catch (err) {
    if (err?.name === "AbortError" || ctl?.signal.aborted) return;
    if (navAbort === ctl) navAbort = null;
    const msg = err && err.message ? err.message : String(err);
    log("genui:error", { phase: "navigate", error: msg });
    renderBreadcrumbs(`Could not load all: ${msg}`);
  }
}

async function loadData() {
  const seq = ++dataSeq;
  navAbort?.abort();
  navAbort = null;
  const value = $("dataset").value;
  const at = value.indexOf(":");
  const kind = value.slice(0, at);
  const name = value.slice(at + 1);
  $("paste").hidden = kind !== "paste";
  $("use-paste").hidden = kind !== "paste";
  $("source").textContent = "";
  $("fixes").textContent = "";

  let input;
  let sourceText = "";
  if (kind === "sample") input = SAMPLES[name];
  else if (kind === "broken") input = BROKEN[name];
  else if (kind === "paste") {
    input = $("paste").value.trim();
    if (!input) {
      navStack = [];
      renderBreadcrumbs();
      $("source").textContent = "Paste JSON, JSON lines or CSV, then press “Use pasted data”.";
      return;
    }
    sourceText = "Pasted data";
  } else {
    const url = SOURCES[name];
    $("source").textContent = `Fetching ${new URL(url).host}…`;
    try {
      if (!fetched.has(url)) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
        fetched.set(url, await res.text());
      }
    } catch (err) {
      if (seq === dataSeq) $("source").textContent = `Could not fetch: ${err.message}`;
      return;
    }
    if (seq !== dataSeq) return;
    sourceText = url;
    $("source").textContent = url;
    input = fetched.get(url);
  }
  if (seq === dataSeq) {
    navStack = [{ label: kind === "paste" ? "Pasted data" : name, data: input, sourceText }];
    renderBreadcrumbs();
    setViewData(input);
  }
}

// ---- contract, layout, schema -------------------------------------------------------------------

function renderLocks() {
  const policy = compilePolicy($("contract").value, $("style-prompt").value);
  const host = $("locks");
  host.replaceChildren();
  const summary = policy.summary || [];
  if (!summary.length) {
    const span = document.createElement("span");
    span.className = "fine";
    span.textContent = "No hard locks: the model chooses all six design axes and the component.";
    host.appendChild(span);
    return;
  }
  for (const text of summary) {
    const pill = document.createElement("span");
    pill.className = "lock";
    pill.textContent = text;
    host.appendChild(pill);
  }
}

function setAttr(name, value) {
  if (value === null || value === undefined || value === "" || value === "auto") view.removeAttribute(name);
  else view.setAttribute(name, value);
}

function applyLayoutOptions() {
  const sel = $("layout");
  const current = sel.value;
  sel.replaceChildren(new Option("Auto (model or rules decide)", "auto"));
  for (const l of LAYOUTS) sel.appendChild(new Option(`Pin: ${l.replace("_", " ")}`, l));
  if ($("custom").checked) {
    for (const name of CUSTOM_LAYOUTS) sel.appendChild(new Option(`Pin: ${name.replace("_", " ")} (custom)`, name));
  }
  sel.value = [...sel.options].some((o) => o.value === current) ? current : "auto";
  setAttr("layout", sel.value);
}

// ---- models ---------------------------------------------------------------------------------------

async function initModels() {
  const hasGpu = await engine.hasWebGPU();
  const models = await engine.availableModels();
  const sel = $("model");
  sel.replaceChildren();
  for (const m of models) {
    const label = `${m.label} · ${m.sizeGB} GB${m.local && !m.available ? " (not hosted here)" : ""}`;
    const opt = new Option(label, m.id);
    opt.disabled = m.local && !m.available;
    sel.appendChild(opt);
  }
  sel.value = await engine.defaultModel();
  // peekCache() looks up specs for engine.options.model before anything is
  // loaded, so keep it on the selected model from the start and re-check the
  // warm IndexedDB cache immediately on first paint.
  engine.options.model = sel.value || null;
  if (!engine.ready && engine.options.model) view.refresh();
  $("load").disabled = !hasGpu;
  if (hasGpu) {
    hideWebGpuWarning();
    $("model-status").textContent =
      "WebGPU found. Rules draw instantly; load a model to let it choose. The first download is cached by the browser.";
  } else {
    showWebGpuWarning(
      "No WebGPU adapter was detected in this browser. Turn on WebGPU (or hardware acceleration) below to run local AI models — the playground will continue working in rules-only mode.",
    );
    $("model-status").textContent = "No WebGPU adapter here: rules only. Turn on WebGPU (see banner above) to load a local model.";
  }
}

$("model").addEventListener("change", () => {
  engine.options.model = $("model").value || null;
  // Not loaded yet: redraw so a spec cached for this model shows in 0 ms.
  if (!engine.ready) view.engine = engine;
});

$("load").addEventListener("click", async () => {
  $("load").disabled = true;
  try {
    const id = $("model").value;
    await engine.load(id);
    view.setAttribute("model", engine.modelId || id);
    view.engine = engine; // re-run generation now that the model is ready
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    $("model-status").textContent = `Could not load the model: ${msg}`;
    $("progress-bar").parentElement.hidden = true;
    showWebGpuWarning(
      isWebGpuFailure(err)
        ? `WebGPU failed while loading the model (${msg}). Enable WebGPU and hardware acceleration below, then retry.`
        : `Model failed to load (${msg}). If WebGPU is disabled or blocked by your browser/GPU driver, enable it using the steps below.`,
    );
  } finally {
    $("load").disabled = false;
  }
});

// ---- spec studio: edit, apply (controlled mode), export ---------------------------------------
// The editor follows each rendered spec until the user types in it. "Apply
// spec" pins the edited JSON with el.specOverride (controlled mode: no model
// call); "Reset override" sets it back to null. Copy buttons export the spec
// as JSON, as a drop-in HTML snippet and as a React snippet.

const editor = $("spec-editor");
let lastSpec = null;
let editorDirty = false;
let overrideActive = false;
let feedbackTimer = null;

const SPEC_STRINGS = ["title", "primary", "secondary", "badge", "image", "date", "metric_field", "sort_by", "group_by", "reason"];
const SPEC_BOOLEANS = ["summary_strip", "filter_bar", "sort_desc"];

function feedback(text, tone = "ok", ms = 1800) {
  const out = $("spec-feedback");
  out.textContent = text;
  out.dataset.tone = tone;
  clearTimeout(feedbackTimer);
  if (ms) feedbackTimer = setTimeout(() => { out.textContent = ""; delete out.dataset.tone; }, ms);
}

function showSpecError(message) {
  const box = $("spec-error");
  box.textContent = message;
  box.hidden = !message;
  if (message) editor.setAttribute("aria-invalid", "true");
  else editor.removeAttribute("aria-invalid");
}

function setOverrideBadge(on) {
  overrideActive = on;
  $("spec-override-badge").hidden = !on;
  $("spec-reset").disabled = !on;
}

function syncEditor(spec, detail = {}) {
  if (!spec || typeof spec !== "object") return;
  lastSpec = spec;
  if (detail.source === "override") setOverrideBadge(true);
  if (editorDirty) {
    feedback("A new spec rendered; your unsaved edits are kept.", "warn", 3200);
    return;
  }
  editor.value = JSON.stringify(spec, null, 2);
  showSpecError("");
}

const knownLayouts = () => [...LAYOUTS, ...(view.registry && typeof view.registry.list === "function" ? view.registry.list() : [])];

// Light checks before handing the JSON to <gen-ui>; the element tidies the rest.
function validateSpec(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return "The spec must be a JSON object.";
  if (typeof spec.layout !== "string" || !spec.layout) return "\"layout\" is required (a string).";
  const layouts = knownLayouts();
  if (!layouts.includes(spec.layout)) {
    return `Unknown layout "${spec.layout}". Use one of: ${layouts.join(", ")}.`;
  }
  if (spec.design !== undefined && (typeof spec.design !== "object" || spec.design === null || Array.isArray(spec.design))) {
    return "\"design\" must be an object.";
  }
  if (spec.columns !== undefined && (!Array.isArray(spec.columns) || spec.columns.some((c) => typeof c !== "string"))) {
    return "\"columns\" must be an array of field names.";
  }
  for (const k of SPEC_STRINGS) if (spec[k] !== undefined && typeof spec[k] !== "string") return `"${k}" must be a string (use "none" for no field).`;
  for (const k of SPEC_BOOLEANS) if (spec[k] !== undefined && typeof spec[k] !== "boolean") return `"${k}" must be true or false.`;
  return "";
}

// Parse the editor; on failure show the error inline and return null.
function readEditor() {
  const text = editor.value.trim();
  if (!text) { showSpecError("The editor is empty."); return null; }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    showSpecError(`Invalid JSON: ${err.message}`);
    return null;
  }
  const problem = validateSpec(parsed);
  showSpecError(problem);
  return problem ? null : parsed;
}

function applySpec() {
  const spec = readEditor();
  if (!spec) return;
  if (!("specOverride" in view)) {
    showSpecError("This <gen-ui> build has no specOverride property, so a spec cannot be pinned yet.");
    return;
  }
  view.specOverride = spec;
  editorDirty = false;
  editor.value = JSON.stringify(spec, null, 2);
  setOverrideBadge(true);
  log("spec:override", { layout: spec.layout });
  feedback("Spec applied");
}

function clearOverride({ quiet = false } = {}) {
  if (!overrideActive && !editorDirty) return;
  editorDirty = false;
  showSpecError("");
  if ("specOverride" in view && view.specOverride != null) view.specOverride = null;
  if (overrideActive && !quiet) log("spec:override", { cleared: true });
  setOverrideBadge(false);
  if (lastSpec) editor.value = JSON.stringify(lastSpec, null, 2);
  if (!quiet) feedback("Override cleared");
}

async function copyText(text, what) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Clipboard API blocked (insecure origin, permissions): the old way.
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    Object.assign(ta.style, { position: "fixed", top: "0", left: "0", opacity: "0" });
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    if (!ok) { feedback(`Could not copy ${what}: clipboard unavailable`, "warn", 3200); return; }
  }
  feedback(`Copied ${what}!`);
}

// The spec to export: the editor's JSON when valid, else the rendered spec.
function exportSpec() {
  const fromEditor = editor.value.trim() ? readEditor() : null;
  if (fromEditor) return fromEditor;
  if (editor.value.trim()) return null; // the inline error explains why
  return lastSpec;
}

const indent = (text, pad) => text.split("\n").map((l, i) => (i ? pad + l : l)).join("\n");

function snippetParts(spec) {
  const contract = $("contract").value;
  const top = navStack[0];
  const url = top && /^https?:\/\//.test(top.sourceText || "") ? top.sourceText : "/api/your-data";
  const chart = CHART_NAMES.includes(spec.layout);
  const custom = spec.layout === "stat_cards";
  return { contract: contract && contract !== "auto" ? contract : "", url, chart, custom, json: JSON.stringify(spec, null, 2) };
}

function htmlSnippet(spec) {
  const p = snippetParts(spec);
  const lines = [
    "<!-- Controlled mode: this spec is rendered as-is, no model call. -->",
    `<gen-ui id="view"${p.contract ? ` contract="${p.contract}"` : ""}></gen-ui>`,
    "<script type=\"module\">",
    "  import { registerGenUIElement } from \"miniui-gen/components\";",
  ];
  if (p.chart) {
    lines.push("  import { createRegistry } from \"miniui-gen/core\";");
    lines.push("  import { registerCharts } from \"miniui-gen/charts\";");
  }
  lines.push("", "  registerGenUIElement();", "  const el = document.getElementById(\"view\");");
  if (p.chart) lines.push("  el.registry = registerCharts(createRegistry());");
  if (p.custom) lines.push("  el.registry = myRegistry; // register your stat_cards component on it");
  lines.push(`  el.specOverride = ${indent(p.json, "  ")};`);
  lines.push(`  el.data = await (await fetch(${JSON.stringify(p.url)})).json();`);
  lines.push("</script>");
  return lines.join("\n");
}

function reactSnippet(spec) {
  const p = snippetParts(spec);
  const lines = [
    "import { GenUI } from \"miniui-gen/react\";",
  ];
  if (p.chart) {
    lines.push("import { createRegistry } from \"miniui-gen/core\";");
    lines.push("import { registerCharts } from \"miniui-gen/charts\";");
  }
  lines.push("", `const spec = ${p.json};`);
  if (p.chart) lines.push("const registry = registerCharts(createRegistry());");
  lines.push(
    "",
    "export function View({ rows }) {",
    "  // Controlled mode: pin the spec on the element (no model call).",
    "  return (",
    `    <GenUI data={rows} specOverride={spec}${p.contract ? ` contract="${p.contract}"` : ""}${p.chart ? " registry={registry}" : p.custom ? " registry={myRegistry}" : ""} />`,
    "  );",
    "}",
  );
  return lines.join("\n");
}

function wireStudio() {
  setOverrideBadge(false);
  editor.addEventListener("input", () => {
    editorDirty = true;
    if (!$("spec-error").hidden) showSpecError("");
  });
  editor.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); applySpec(); }
  });
  $("spec-apply").addEventListener("click", applySpec);
  $("spec-reset").addEventListener("click", () => clearOverride());
  $("copy-json").addEventListener("click", () => {
    const spec = exportSpec();
    if (spec) copyText(JSON.stringify(spec, null, 2), "JSON");
  });
  $("copy-html").addEventListener("click", () => {
    const spec = exportSpec();
    if (spec) copyText(htmlSnippet(spec), "HTML snippet");
  });
  $("copy-react").addEventListener("click", () => {
    const spec = exportSpec();
    if (spec) copyText(reactSnippet(spec), "React snippet");
  });
}

// ---- tabs & snippets --------------------------------------------------------------------------------

const SNIPPETS = {
  install: `# from GitHub
npm install github:c0ze/genui-webgpu
# or from the npm registry, once published there
npm install miniui-gen
# optional peers: react (the <GenUI /> wrapper) and @mlc-ai/web-llm (only to
# self-host WebLLM via webllmUrl; by default it is imported from jsDelivr)`,
  html: `<!-- No bundler: map the bare specifiers to files the browser can fetch.
     Self-host node_modules/miniui-gen/ (needed for the model's workers),
     or use a CDN such as jsDelivr for a rules/remote-only page. -->
<script type="importmap">
{ "imports": {
    "miniui-gen/components": "/node_modules/miniui-gen/src/components/index.js",
    "miniui-gen/webgpu": "/node_modules/miniui-gen/src/webgpu/index.js"
} }
</script>
<script type="module">
  import { registerGenUIElement } from "miniui-gen/components";
  import { createEngine } from "miniui-gen/webgpu";
  registerGenUIElement();                       // defines <gen-ui>
  document.querySelector("gen-ui").engine = createEngine();
</script>

<gen-ui src="/api/bugs" contract="swiss_brutalist"
        hint="open issues first" auto-load></gen-ui>`,
  js: `import { createGenUI, defineContract } from "miniui-gen";
import { registerCharts } from "miniui-gen/charts";  // optional SVG charts pack

const genui = createGenUI({
  contract: defineContract({
    id: "acme",
    directive: "Sharp corners, compact density, monospace labels. Never use carousel.",
    locks: { corners: ["sharp"], forbiddenLayouts: ["carousel"], summary_strip: true },
  }),
  // Bring your own components: they join the grammar's layout enum and the prompt.
  components: {
    stat_cards: {
      description: "KPI cards with mean/min/max per numeric field",
      when: (desc) => desc.filter((d) => d.kind === "number").length >= 2,
      render: ({ rows }) => buildCards(rows),        // return an HTMLElement
    },
  },
  engine: { preferSharedWorker: true },              // options for createEngine()
});
genui.defineElement();                               // defines <gen-ui>
registerCharts(genui.registry);                      // + bar_chart, line_chart, distribution

const el = document.querySelector("gen-ui");
Object.assign(el, { engine: genui.engine, registry: genui.registry, policy: genui.contract });
el.actions = [{ id: "approve", label: "Approve", onClick: (row) => api.approve(row.id) }];
el.data = await (await fetch("/api/runs")).json();
el.addEventListener("genui:select", (e) => console.log(e.detail.row));
el.addEventListener("genui:action", (e) => console.log(e.detail.action, e.detail.row));
genui.engine.load();   // best model this origin can serve; <gen-ui> swaps in
                       // the model's spec by itself once it is ready
// Controlled mode: el.specOverride = spec · el.regenerate() · el.exportSpec()`,
  react: `import { GenUI } from "miniui-gen/react";

<GenUI data={rows} contract="editorial_broadsheet" hint="newest first"
       engine={engine} registry={registry}
       actions={[{ id: "open", label: "Open" }]}
       onSelect={({ row }) => navigate(\`/items/\${row.id}\`)} />`,
  remote: `import { createEngine } from "miniui-gen/webgpu";

// Phones and browsers without WebGPU: ask your server, else deterministic rules.
const engine = createEngine({
  remoteFallback: async ({ desc, rows, hint, policy, schema }) =>
    (await fetch("/api/genui-spec", { method: "POST",
      body: JSON.stringify({ desc, hint, schema }) })).json(),
});`,
};

for (const pre of document.querySelectorAll("pre[data-snippet]")) {
  const code = document.createElement("code");
  code.textContent = SNIPPETS[pre.dataset.snippet] || "";
  pre.replaceChildren(code);
}

const TABS = ["play", "install", "bench"];
function selectTab(name) {
  for (const t of TABS) {
    const on = t === name;
    $(`tab-${t}`).setAttribute("aria-selected", String(on));
    $(`tab-${t}`).tabIndex = on ? 0 : -1;
    $(`panel-${t}`).hidden = !on;
  }
  try { localStorage.setItem("miniui-gen-demo-tab", name); } catch { /* storage blocked */ }
}
for (const t of TABS) $(`tab-${t}`).addEventListener("click", () => selectTab(t));
$("tab-play").parentElement.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
  const i = TABS.findIndex((t) => $(`tab-${t}`).getAttribute("aria-selected") === "true");
  const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
  selectTab(next);
  $(`tab-${next}`).focus();
});

// ---- wiring ---------------------------------------------------------------------------------------------

function start() {
  group("Samples", "sample", Object.keys(SAMPLES));
  group("Public APIs (fetched live)", "api", Object.keys(SOURCES));
  group("Broken data", "broken", Object.keys(BROKEN));
  group("Your data", "paste", ["Paste JSON, JSON lines or CSV…"]);

  for (const c of Object.values(STYLE_CONTRACTS)) $("contract").appendChild(new Option(c.label, c.id));
  $("contract").value = "auto";

  view.registry = registry;
  view.actions = ACTIONS;
  // Selection is logged from the bubbling genui:select event; the callback
  // only opts the element into selectable rows.
  view.onSelect = () => {};
  view.addEventListener("genui:navigate", (e) => { handleNavigate(e.detail); });
  $("nav-back").addEventListener("click", () => { if (navStack.length > 1) jumpTo(navStack.length - 2); });
  applyLayoutOptions();
  wireStudio();

  $("dataset").addEventListener("change", loadData);
  $("use-paste").addEventListener("click", loadData);

  $("run").addEventListener("click", () => {
    const hint = $("hint").value.trim();
    if ((view.getAttribute("hint") || "") !== hint) setAttr("hint", hint);
    // Same hint: ask for a fresh spec (skips the spec cache), not a cached redraw.
    else if (typeof view.regenerate === "function") view.regenerate();
    else view.engine = engine;
  });
  $("hint").addEventListener("keydown", (e) => { if (e.key === "Enter") $("run").click(); });

  $("contract").addEventListener("change", () => { setAttr("contract", $("contract").value); renderLocks(); });
  $("toggle-prompt").addEventListener("click", () => {
    const box = $("style-prompt");
    box.hidden = !box.hidden;
    $("toggle-prompt").setAttribute("aria-expanded", String(!box.hidden));
    $("toggle-prompt").textContent = box.hidden ? "System prompt rules ▾" : "System prompt rules ▴";
  });
  let promptTimer = null;
  $("style-prompt").addEventListener("input", () => {
    renderLocks();
    clearTimeout(promptTimer);
    promptTimer = setTimeout(() => setAttr("custom-prompt", $("style-prompt").value.trim()), 300);
  });

  $("layout").addEventListener("change", () => setAttr("layout", $("layout").value));
  $("schema-mode").addEventListener("change", () => setAttr("schema-mode", $("schema-mode").value));
  $("custom").addEventListener("change", () => {
    view.registry = $("custom").checked ? registry : null;
    applyLayoutOptions();
  });
  $("actions").addEventListener("change", () => { view.actions = $("actions").checked ? ACTIONS : []; });
  $("clear-log").addEventListener("click", () => { $("log").replaceChildren(); logCount = 0; $("log-count").textContent = ""; });

  let saved = "play";
  try { saved = localStorage.getItem("miniui-gen-demo-tab") || "play"; } catch { /* storage blocked */ }
  selectTab(TABS.includes(saved) ? saved : "play");

  renderLocks();
  updateCacheBadge();
  initModels().catch((err) => { $("model-status").textContent = `Model check failed: ${err.message}`; });
  loadData();
}

start();
