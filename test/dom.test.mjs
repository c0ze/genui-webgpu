// MiniUI components: static checks + real-DOM behaviour in headless Chrome.
//
//   node --test test/dom.test.mjs
//
// Static checks always run: `node --check` on src/components/*.js, no HTML
// sinks (innerHTML & co.) anywhere in src/components, and a stylesheet that
// only styles inside a render root. The DOM suite serves the repo over HTTP,
// loads a page that drives renderSpec() and <gen-ui> and reports back through
// Chrome's --dump-dom. It is skipped (not failed) when no Chrome is found;
// set CHROME_BIN to point at one. With REQUIRE_CHROME=1 (CI) a missing Chrome
// fails the suite instead.
//
// Until src/core/ lands, the suite builds a temporary tree in which
// src/core/index.js re-exports the root data.js, design-systems.js and spec.js.
import { execFile, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMPONENTS = join(ROOT, "src", "components");
const JS_FILES = readdirSync(COMPONENTS).filter((f) => f.endsWith(".js")).map((f) => join(COMPONENTS, f));
const CSS = readFileSync(join(COMPONENTS, "styles.css"), "utf8");

// ---- static checks -------------------------------------------------------------

test("src/components/*.js pass node --check", () => {
  assert.ok(JS_FILES.length >= 3, "expected render.js, gen-ui-element.js and index.js");
  for (const f of JS_FILES) {
    const r = spawnSync(process.execPath, ["--check", f], { encoding: "utf8" });
    assert.equal(r.status, 0, `${f}\n${r.stderr}`);
  }
});

test("no HTML string sinks in src/components", () => {
  const sinks = /\b(innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser|document\.write|setHTMLUnsafe|parseHTMLUnsafe)\b/;
  for (const f of [...JS_FILES, join(COMPONENTS, "styles.css")]) {
    const lines = readFileSync(f, "utf8").split("\n");
    lines.forEach((line, i) => assert.doesNotMatch(line, sinks, `${f}:${i + 1}: ${line.trim()}`));
  }
  // eval-like constructs are just as bad.
  for (const f of JS_FILES) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /\beval\(|new Function\(/, f);
  }
});

test("components import shared code from ../core/index.js only", () => {
  for (const f of JS_FILES) {
    for (const [, spec] of readFileSync(f, "utf8").matchAll(/^\s*(?:import|export)[^"']*?from\s+["']([^"']+)["']/gm)) {
      assert.ok(spec === "../core/index.js" || spec.startsWith("./"), `${f} imports ${spec}`);
    }
  }
});

// Split a selector list on top-level commas (not the ones inside :is()/:where()).
function splitSelectors(list) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of list) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out.filter((x) => x.trim());
}

test("styles.css stays inside the render root", () => {
  const noComments = CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(noComments, /#view\b/, "no #view selectors");
  assert.doesNotMatch(noComments, /(^|[\s,}])(:root|html|body|main|header\.shell-bar)\b[^{]*\{/m, "no host-page selectors");
  // Every style rule's selectors mention the root, :host, or the element tag.
  const keyframeSteps = /^(from|to|\d+(\.\d+)?%)(\s*,\s*(from|to|\d+(\.\d+)?%))*$/;
  let rules = 0;
  for (const [, prelude] of noComments.matchAll(/(?:^|[{};])\s*([^{};@]+?)\s*\{/g)) {
    if (keyframeSteps.test(prelude.trim())) continue;
    for (const sel of splitSelectors(prelude)) {
      rules++;
      assert.match(sel, /miniui-root|:host|^\s*gen-ui\b/, `unscoped selector: ${sel.trim()}`);
    }
  }
  assert.ok(rules > 150, `parsed ${rules} selectors`);
  for (const axis of ["aesthetic", "surface", "density", "corners", "typography", "accent-mode"]) {
    assert.match(noComments, new RegExp(`\\[data-${axis}=`), `axis ${axis}`);
  }
  for (const cls of [".mini-actions", ".mini-action-btn", '[data-variant="primary"]', '[data-variant="danger"]',
    ".mini-selectable:hover", ".mini-panel.is-selected", ".mini-status-pill", ".mini-empty", ".mini-error",
    ".mini-xref", ".mini-xref-strip", ".mini-xref-title"]) {
    assert.ok(noComments.includes(cls), `styles for ${cls}`);
  }
});

// ---- the browser suite --------------------------------------------------------------

function findChrome() {
  const candidates = [process.env.CHROME_BIN, "google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "chrome"];
  for (const c of candidates.filter(Boolean)) {
    if (c.includes(sep) ? existsSync(c) : spawnSync("which", [c], { encoding: "utf8" }).status === 0) return c;
  }
  const pw = join(homedir(), ".cache", "ms-playwright");
  if (existsSync(pw)) {
    for (const d of readdirSync(pw).filter((n) => /^chromium-\d+$/.test(n)).sort().reverse()) {
      for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const p = join(pw, d, sub);
        if (existsSync(p)) return p;
      }
    }
  }
  return null;
}

// The tree to serve: the repo itself once src/core exists, else a shim copy.
function serveRoot() {
  if (existsSync(join(ROOT, "src", "core", "index.js"))) return { dir: ROOT, cleanup: () => {} };
  const needed = ["data.js", "design-systems.js", "spec.js"];
  if (!needed.every((f) => existsSync(join(ROOT, f)))) return null;
  const dir = mkdtempSync(join(tmpdir(), "miniui-dom-"));
  mkdirSync(join(dir, "src", "core"), { recursive: true });
  cpSync(COMPONENTS, join(dir, "src", "components"), { recursive: true });
  for (const f of needed) cpSync(join(ROOT, f), join(dir, "src", "core", f));
  writeFileSync(join(dir, "src", "core", "index.js"), [
    'export { prepare, isImage } from "./data.js";',
    'export { LAYOUTS, AESTHETICS, DEFAULT_DESIGN, STYLE_CONTRACTS, compilePolicy } from "./design-systems.js";',
    'export { NONE, layoutSchema, prompt, tidy, heuristic } from "./spec.js";',
    "",
  ].join("\n"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".html": "text/html" };

const FIXTURE = [
  { name: "Kara Toprak", year: 1997, label: "self-released", tracks: 9 },
  { name: "Demo II", year: 1996, label: "Hammer", tracks: 4 },
  { name: "Live in Kadikoy", year: 2001, label: "Hammer", tracks: 12 },
];

function startServer(dir) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/__dom_test__.html") {
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      return res.end(PAGE);
    }
    if (url.pathname === "/__fake_react.js") {
      res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
      return res.end(FAKE_REACT);
    }
    if (url.pathname === "/__fixture.json") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(FIXTURE));
    }
    const file = normalize(join(dir, decodeURIComponent(url.pathname)));
    if (!file.startsWith(dir + sep) || !existsSync(file)) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(readFileSync(file));
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(server)));
}

function runChrome(chrome, url, profile) {
  const args = [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--disable-dev-shm-usage",
    `--user-data-dir=${profile}`, "--window-size=1280,900",
    "--virtual-time-budget=90000", "--run-all-compositor-stages-before-draw", "--dump-dom", url,
  ];
  if (process.getuid?.() === 0) args.unshift("--no-sandbox");
  return new Promise((resolveRun, reject) => {
    execFile(chrome, args, { timeout: 90_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && !stdout) reject(new Error(`${err.message}\n${stderr}`));
      else resolveRun(stdout);
    });
  });
}

test("renderSpec and <gen-ui> in headless Chrome", async (t) => {
  const chrome = findChrome();
  if (!chrome) {
    if (process.env.REQUIRE_CHROME === "1") assert.fail("REQUIRE_CHROME=1 but no Chrome/Chromium was found (set CHROME_BIN)");
    return t.skip("no Chrome/Chromium found (set CHROME_BIN)");
  }
  const tree = serveRoot();
  if (!tree) return t.skip("neither src/core/index.js nor the root core files exist");
  const server = await startServer(tree.dir);
  const profile = mkdtempSync(join(tmpdir(), "miniui-chrome-"));
  try {
    const { port } = server.address();
    const html = await runChrome(chrome, `http://127.0.0.1:${port}/__dom_test__.html`, profile);
    const m = html.match(/<pre id="result">([A-Za-z0-9+/=]*)<\/pre>/);
    assert.ok(m && m[1], `the page did not report results; dump starts:\n${html.slice(0, 1500)}`);
    const report = JSON.parse(Buffer.from(m[1], "base64").toString("utf8"));
    assert.ok(!report.fatal, `page crashed: ${report.fatal}`);
    assert.ok(report.results.length > 60, `only ${report.results.length} checks ran`);
    for (const r of report.results) {
      await t.test(r.name, () => assert.ok(r.ok, r.detail || r.name));
    }
  } finally {
    server.close();
    tree.cleanup();
    rmSync(profile, { recursive: true, force: true });
  }
});

// A React stand-in with just the hooks src/react uses: one component instance
// per mount(), hooks by call order, effects after each render, setState
// re-renders on a microtask. Enough to drive useGenUI() and <GenUI />.
const FAKE_REACT = String.raw`
let current = null;
const same = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
export function mount(fn, props) {
  const inst = { hooks: [], effects: [], props, result: null, scheduled: false, renders: 0 };
  inst.render = (next) => {
    if (next !== undefined) inst.props = next;
    inst.i = 0; current = inst; inst.renders++;
    try { inst.result = fn(inst.props); } finally { current = null; }
    const fx = inst.effects; inst.effects = [];
    for (const f of fx) f();
    return inst.result;
  };
  inst.schedule = () => {
    if (inst.scheduled) return;
    inst.scheduled = true;
    queueMicrotask(() => { inst.scheduled = false; inst.render(); });
  };
  inst.render();
  return inst;
}
const slot = () => { const inst = current; return [inst, inst.i++]; };
export function useState(init) {
  const [inst, i] = slot();
  if (!(i in inst.hooks)) inst.hooks[i] = { v: typeof init === "function" ? init() : init };
  const h = inst.hooks[i];
  return [h.v, (nv) => { const v = typeof nv === "function" ? nv(h.v) : nv; if (Object.is(v, h.v)) return; h.v = v; inst.schedule(); }];
}
export function useRef(init) { const [inst, i] = slot(); if (!(i in inst.hooks)) inst.hooks[i] = { current: init }; return inst.hooks[i]; }
export function useCallback(fn, deps) {
  const [inst, i] = slot(); const h = inst.hooks[i];
  if (h && same(h.deps, deps)) return h.fn;
  inst.hooks[i] = { fn, deps }; return fn;
}
export function useEffect(fn, deps) {
  const [inst, i] = slot(); const h = inst.hooks[i];
  if (h && deps && same(h.deps, deps)) return;
  const s = { deps, cleanup: h && h.cleanup };
  inst.hooks[i] = s;
  inst.effects.push(() => { if (typeof s.cleanup === "function") s.cleanup(); s.cleanup = fn(); });
}
export function useImperativeHandle() { const [inst, i] = slot(); inst.hooks[i] = {}; }
export function forwardRef(fn) { return fn; }
export function createElement(type, props, ...children) { return { type, props: props || {}, children }; }
export default { useState, useRef, useCallback, useEffect, useImperativeHandle, forwardRef, createElement };
`;

// ---- the page under test ------------------------------------------------------------
// Runs in Chrome; every check is recorded, nothing throws past the top level.

const PAGE = String.raw`<!doctype html>
<html><head><meta charset="utf-8"><title>miniui dom test</title>
<link rel="stylesheet" href="/src/components/styles.css">
</head><body>
<div class="mini-panel" id="outside">outside any root</div>
<div id="stage"></div>
<pre id="result"></pre>
<script type="importmap">{ "imports": { "react": "/__fake_react.js" } }</script>
<script type="module">
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const end = performance.now() + ms; while (performance.now() < end) { try { if (fn()) return true; } catch {} await sleep(20); } return false; };
const report = (extra = {}) => {
  const json = JSON.stringify({ results, ...extra });
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(json)));
};

try {
  const C = await import("/src/components/index.js");
  const core = await import("/src/core/index.js");
  const { renderSpec, registerGenUIElement, GenUIElement, LAYOUTS, STYLES, NONE } = C;

  check("exports: LAYOUTS has the 10 MiniUI layouts", LAYOUTS.length === 10 && ["carousel","accordion","tabs","split_panel","kanban","bento","data_grid","timeline","cards","gallery"].every((l) => LAYOUTS.includes(l)), LAYOUTS);
  check("exports: STYLES and NONE", Array.isArray(STYLES) && STYLES.length >= 7 && NONE === "none");

  const XSS = '<img src=x onerror="window.__xss=1"><script>window.__xss=2<\/script>';
  const okImg = "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='4'/%3E";
  const rows = [
    { title: XSS, status: "open", game: "Alpha", points: 5, submitted: "2026-11-28", shot: okImg, notes: "First row notes. ".repeat(8) },
    { title: "Second", status: "fixed", game: "Beta", points: 9, submitted: "2026-11-29", shot: "javascript:alert(1)", notes: "Second notes" },
    { title: "Third", status: "open", game: "Alpha", points: 2, submitted: "2026-11-30", shot: "https://example.com/x.png\" onerror=\"alert(1)", notes: "Third notes" },
    { title: "Fourth", status: "wontfix", game: "Gamma", points: 7, submitted: "2026-12-01", shot: okImg, notes: "Fourth notes" },
    { title: "Fifth", status: "open", game: "Beta", points: 1, submitted: "2026-12-02", shot: okImg, notes: "Fifth notes" },
    { title: "Sixth", status: "fixed", game: "Gamma", points: 4, submitted: "2026-12-03", shot: okImg, notes: "Sixth notes" },
  ];
  const baseSpec = {
    layout: "cards",
    design: { aesthetic: "tactile_soft", surface: "elevated", density: "comfortable", corners: "rounded", typography: "grotesk", accent_mode: "subtle_tint" },
    summary_strip: true, filter_bar: true, title: XSS,
    primary: "title", secondary: "notes", badge: "status", image: "shot", date: "submitted", metric_field: "points",
    columns: ["title", "status", "game", "points"], sort_by: "none", sort_desc: false, group_by: "none", reason: "test",
  };
  const stage = document.getElementById("stage");
  const box = () => { const d = document.createElement("div"); stage.appendChild(d); return d; };

  // ---- every layout: safety, structure, actions, selection ----------------------
  for (const layout of LAYOUTS) {
    const spec = { ...baseSpec, layout, group_by: layout === "tabs" || layout === "kanban" ? "status" : "none" };
    const into = box();
    const log = { action: [], select: [], click: [] };
    const actions = [
      { id: "open", label: "Open <b>it</b>", variant: "primary", onClick: (row, i) => log.click.push([row, i]) },
      { id: "del", label: "Delete", variant: "danger", when: (row) => row.status === "open" },
    ];
    const handle = renderSpec(spec, rows, into, {
      actions,
      onSelect: (row, i) => log.select.push([row, i]),
      onAction: (d) => log.action.push(d),
    });
    const L = "[" + layout + "] ";
    check(L + "root marked .miniui-root + data-miniui-root", into.classList.contains("miniui-root") && into.hasAttribute("data-miniui-root"));
    check(L + "6 design attributes", ["aesthetic","surface","density","corners","typography","accentMode"].every((k) => into.dataset[k]), JSON.stringify(into.dataset));
    check(L + "returns a handle", handle && typeof handle.setStatus === "function" && handle.root === into);
    check(L + "record HTML stays text", into.textContent.includes('<img src=x onerror="window.__xss=1">') && !into.querySelector('img[src="x"], script, b'));
    check(L + "only safe image URLs", [...into.querySelectorAll("img")].every((i) => /^(data:image\/|https?:)/.test(i.getAttribute("src")) && !i.getAttribute("src").includes('"')));
    check(L + "title is text", into.querySelector(".mini-view-title")?.textContent === XSS);
    const btns = into.querySelectorAll(".mini-action-btn");
    check(L + "renders action buttons", btns.length > 0, btns.length);
    check(L + "action label is text", [...btns].some((b) => b.textContent === "Open <b>it</b>"));
    check(L + "variant attribute", into.querySelector('.mini-action-btn[data-variant="danger"]') && into.querySelector('.mini-action-btn[data-variant="primary"]'));
    const delRows = [...into.querySelectorAll('.mini-action-btn[data-action="del"]')];
    check(L + "when() hides actions", btns.length > 0 && delRows.length < into.querySelectorAll('.mini-action-btn[data-action="open"]').length + 1);
    if (btns.length) {
      const openBtn = into.querySelector('.mini-action-btn[data-action="open"]');
      openBtn.click();
      const d = log.action[0];
      check(L + "action click -> onClick(row, index)", log.click.length === 1 && rows.indexOf(log.click[0][0]) === log.click[0][1], JSON.stringify(log.click.map((x) => x[1])));
      check(L + "action click -> onAction({action,row,index})", d && d.action === "open" && rows[d.index] === d.row, JSON.stringify(d && { a: d.action, i: d.index }));
      check(L + "action click does not select", log.select.length === 0, log.select.length);
    }
    // Selection
    let target = null;
    if (layout === "data_grid") target = into.querySelectorAll("tbody tr")[1];
    else if (layout === "split_panel") target = into.querySelectorAll(".mini-master-row")[1];
    else if (layout === "accordion") target = into.querySelectorAll(".mini-acc-trigger")[1];
    else target = [...into.querySelectorAll(".mini-selectable")].find((n) => !n.closest("[inert]"));
    check(L + "has a selectable target", !!target);
    if (target) {
      target.click();
      const s = log.select.at(-1);
      check(L + "click -> onSelect(row, index)", s && rows[s[1]] === s[0], JSON.stringify(log.select.map((x) => x[1])));
      check(L + "selection highlighted", into.querySelectorAll(".is-selected").length === 1);
    }
    if (layout !== "data_grid" && layout !== "split_panel" && layout !== "accordion") {
      const panel = into.querySelector(".mini-panel.mini-selectable");
      panel?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      check(L + "Enter on a panel selects", panel && panel.classList.contains("is-selected"));
    }
    check(L + "KPI strip", into.querySelectorAll(".mini-kpi").length >= 2);
    check(L + "metric bars", layout === "tabs" || into.querySelector(".mini-meter-fill"));
    // Filter bar
    const search = into.querySelector(".mini-search");
    check(L + "filter bar", !!search);
    if (search) {
      search.value = "zzzz-no-match";
      search.dispatchEvent(new Event("input"));
      check(L + "empty state", into.querySelector(".mini-empty")?.textContent.includes("No records match"));
      search.value = "";
      search.dispatchEvent(new Event("input"));
      check(L + "filter cleared", !into.querySelector(".mini-empty"));
    }
  }

  // ---- layout-specific behaviour --------------------------------------------------
  {
    const into = box();
    renderSpec({ ...baseSpec, layout: "carousel" }, rows, into);
    into.querySelectorAll(".mini-carousel-nav .mini-btn")[1].click();
    check("[carousel] next advances the counter", into.querySelector(".mini-carousel-bar .mini-eyebrow").textContent === "2 / 6");
    check("[carousel] off-screen slides are inert", into.querySelectorAll(".mini-carousel-slide[inert]").length === 5);
    check("[carousel] no selection without onSelect", !into.querySelector(".mini-selectable"));
  }
  {
    const into = box();
    renderSpec({ ...baseSpec, layout: "tabs", group_by: "status" }, rows, into);
    const tabs = into.querySelectorAll(".mini-tab");
    check("[tabs] one tab per status", tabs.length === 3, tabs.length);
    tabs[1].click();
    check("[tabs] switching tabs swaps cards", into.querySelectorAll(".mini-tabpanel .mini-panel").length === 2 && tabs[1].getAttribute("aria-selected") === "true");
  }
  {
    const into = box();
    renderSpec({ ...baseSpec, layout: "kanban", group_by: "status" }, rows, into);
    check("[kanban] one column per status", into.querySelectorAll(".mini-kanban-col").length === 3);
  }
  {
    const into = box();
    renderSpec({ ...baseSpec, layout: "accordion" }, rows, into);
    into.querySelector(".mini-toolbar-inline .mini-btn").click();
    check("[accordion] expand all", [...into.querySelectorAll("details")].every((d) => d.open));
  }
  {
    const into = box();
    renderSpec({ ...baseSpec, layout: "split_panel" }, rows, into, { actions: [{ id: "x", label: "X" }] });
    into.querySelectorAll(".mini-master-row")[2].click();
    check("[split_panel] master row opens detail", into.querySelector(".mini-inspector-title").textContent === "Third");
    check("[split_panel] detail pane has actions", !!into.querySelector(".mini-split-detail .mini-action-btn"));
  }
  {
    const into = box();
    renderSpec({ ...baseSpec, layout: "data_grid", filter_bar: false }, rows, into, { actions: [{ id: "x", label: "X" }] });
    check("[data_grid] actions column", into.querySelector("thead th.mini-actions-col") && into.querySelectorAll("tbody td.mini-actions-col .mini-action-btn").length === 6);
    const sortBtn = [...into.querySelectorAll(".mini-th-btn")].find((b) => b.textContent.startsWith("points"));
    sortBtn.click();
    const first = () => into.querySelector("tbody tr td").textContent;
    check("[data_grid] sort ascending", first() === "Fifth", first());
    sortBtn.click();
    check("[data_grid] sort descending", first() === "Second", first());
    into.querySelector("tbody tr").click();
    const drawer = into.querySelector(".mini-row-drawer");
    check("[data_grid] row opens inspector with actions", !drawer.hidden && drawer.querySelector(".mini-action-btn"));
  }
  {
    const into = box();
    renderSpec({ ...baseSpec, layout: "cards" }, rows, into);
    const pills = into.querySelectorAll(".mini-pill");
    check("[filter] facet pills (All + 3)", pills.length === 4, pills.length);
    pills[2].click();
    check("[filter] facet narrows", into.querySelectorAll(".mini-cards .mini-panel").length === 2);
    check("[filter] KPI shows matching count", into.querySelector(".mini-kpi .mini-kpi-val").textContent === "2 / 6");
  }
  {
    const into = box();
    renderSpec({ ...baseSpec, layout: "cards", group_by: "game", filter_bar: false }, rows, into);
    check("[groups] non-self-grouping layouts get sections", into.querySelectorAll(".mini-group-section").length === 3);
  }
  {
    const into = box();
    renderSpec({ ...baseSpec, layout: "timeline", sort_by: "none" }, rows.slice().reverse(), into);
    const dates = [...into.querySelectorAll(".mini-timeline-date")].map((t) => t.textContent);
    check("[timeline] sorted by date", dates.join() === dates.slice().sort().join(), dates);
  }
  {
    const into = box();
    renderSpec({ ...baseSpec }, [], into);
    check("[empty] no rows -> empty panel", into.querySelector(".mini-empty")?.textContent.includes("No records"));
  }

  // ---- status pill ------------------------------------------------------------------
  {
    const into = box();
    const h = renderSpec(baseSpec, rows, into, { statusBadge: { text: "rules · upgrading…", state: "upgrading" } });
    const pill = into.querySelector(".mini-view-head .mini-status-pill");
    check("[status] pill in header", pill && pill.textContent === "rules · upgrading…" && pill.dataset.state === "upgrading");
    h.setStatus("WebGPU 72 tok/s");
    check("[status] setStatus updates text", pill.textContent === "WebGPU 72 tok/s" && !pill.dataset.state);
  }

  // ---- backwards-compatible 4th argument + token hygiene ------------------------------
  {
    const into = box();
    renderSpec(baseSpec, rows, into, { locks: {}, tokens: { "--ds-accent": "#ff0000", "--evil": "1", "--ds-bg": "red;} body{display:none", "--ds-zebra": "1" } });
    check("[compat] bare policy applies --ds tokens", into.style.getPropertyValue("--ds-accent") === "#ff0000");
    check("[compat] non --ds and unsafe token values dropped", !into.style.getPropertyValue("--evil") && !into.style.getPropertyValue("--ds-bg"));
    check("[compat] zebra flag", into.dataset.zebra === "true");
    renderSpec(baseSpec, rows, into, { policy: { locks: {}, tokens: {} } });
    check("[compat] re-render resets old tokens", !into.style.getPropertyValue("--ds-accent") && into.dataset.zebra === "false");
  }

  // ---- independent roots, no leaks into the host page --------------------------------
  {
    const a = box(), b = box();
    renderSpec({ ...baseSpec, design: { ...baseSpec.design, aesthetic: "cyber_terminal", corners: "sharp" } }, rows, a);
    renderSpec({ ...baseSpec, design: { ...baseSpec.design, aesthetic: "swiss_grid", corners: "pill" } }, rows, b);
    const bgA = getComputedStyle(a).getPropertyValue("--ds-bg").trim(), bgB = getComputedStyle(b).getPropertyValue("--ds-bg").trim();
    check("[scope] two roots keep their own tokens", bgA === "#070c08" && bgB === "#f4f4f0", bgA + " / " + bgB);
    const rA = getComputedStyle(a.querySelector(".mini-panel")).borderTopLeftRadius, rB = getComputedStyle(b.querySelector(".mini-panel")).borderTopLeftRadius;
    check("[scope] corner axis per root", rA === "0px" && rB === "22px", rA + " / " + rB);
    const out = getComputedStyle(document.getElementById("outside"));
    check("[scope] .mini-panel outside a root is unstyled", out.boxShadow === "none" && out.borderTopStyle === "none", out.boxShadow + " " + out.borderTopStyle);
    check("[scope] host body untouched", getComputedStyle(document.body).marginTop === "8px");
  }

  // ---- custom components ------------------------------------------------------------
  {
    const errors = [];
    const registry = {
      get(name) {
        if (name === "spark") return { selfGrouping: true, render: ({ rows: r, el, fmt, allRows, extent, actions, spec }) => {
          const d = el("div", "spark", r.length + " of " + allRows.length + " max " + fmt(extent?.max));
          d.dataset.actions = String(actions.length);
          d.dataset.layout = spec.layout;
          return d;
        } };
        if (name === "grouped") return { render: ({ rows: r, el }) => el("div", "grouped", String(r.length)) };
        if (name === "boom") return { render() { throw new Error("kaboom <b>x</b>"); } };
        if (name === "nada") return { render() { return "<b>not a node</b>"; } };
      },
    };
    let into = box();
    renderSpec({ ...baseSpec, layout: "spark", group_by: "game" }, rows, into, { registry, actions: [{ id: "a", label: "A" }], onError: (e) => errors.push(e) });
    const spark = into.querySelector(".mini-custom-slot .spark");
    check("[custom] registry component mounted", spark && spark.textContent === "6 of 6 max 9", spark?.textContent);
    check("[custom] gets actions + spec", spark?.dataset.actions === "1" && spark?.dataset.layout === "spark");
    check("[custom] selfGrouping respected", !into.querySelector(".mini-groups"));
    into = box();
    renderSpec({ ...baseSpec, layout: "grouped", group_by: "game", filter_bar: false }, rows, into, { registry });
    check("[custom] non-self-grouping custom is grouped", into.querySelectorAll(".mini-group-section .grouped").length === 3);
    into = box();
    renderSpec({ ...baseSpec, layout: "boom" }, rows, into, { registry, onError: (e) => errors.push(e) });
    check("[custom] throwing render -> error panel", into.querySelector(".mini-error")?.textContent.includes("kaboom <b>x</b>") && !into.querySelector(".mini-error b"));
    into = box();
    renderSpec({ ...baseSpec, layout: "nada" }, rows, into, { registry, onError: (e) => errors.push(e) });
    check("[custom] non-node result -> error panel, not parsed", into.querySelector(".mini-error") && !into.querySelector("b"));
    check("[custom] onError reported", errors.length === 2, errors.length);
    into = box();
    renderSpec({ ...baseSpec, layout: "cards" }, rows, into, { registry });
    check("[custom] built-ins still render with a registry", into.querySelectorAll(".mini-cards .mini-panel").length === 6);
  }

  // ---- <gen-ui> ---------------------------------------------------------------------
  const cls = registerGenUIElement();
  check("[gen-ui] registerGenUIElement defines gen-ui", cls === GenUIElement && customElements.get("gen-ui") === GenUIElement);
  check("[gen-ui] register is idempotent", registerGenUIElement() === GenUIElement);
  const other = registerGenUIElement("my-gen-ui");
  check("[gen-ui] custom tag gets a subclass", other && other !== GenUIElement && Object.getPrototypeOf(other) === GenUIElement && customElements.get("my-gen-ui") === other);
  check("[gen-ui] observedAttributes", ["src","contract","custom-prompt","hint","model","layout","schema-mode","auto-load","no-shadow"].every((a) => GenUIElement.observedAttributes.includes(a)));

  const cleanRows = rows.map((r, i) => ({ ...r, title: i === 0 ? XSS : i === 1 ? '5 < 6 & "7" > 2' : r.title }));
  const docEvents = { select: [], action: [] };
  document.addEventListener("genui:select", (e) => docEvents.select.push(e));
  document.addEventListener("genui:action", (e) => docEvents.action.push(e));

  // Shadow DOM + contract + rules frame + events
  {
    const g = document.createElement("gen-ui");
    g.setAttribute("contract", "swiss_brutalist");
    const specs = [], statuses = [];
    g.addEventListener("genui:spec", (e) => specs.push(e.detail));
    g.addEventListener("genui:status", (e) => statuses.push(e.detail));
    let propAction = null;
    g.data = cleanRows;
    g.actions = [{ id: "open", label: "Open" }];
    g.onAction = (d) => { propAction = d; };
    stage.appendChild(g);
    await until(() => specs.length);
    const sr = g.shadowRoot;
    const root = sr?.querySelector(".miniui-root");
    check("[gen-ui] uses shadow DOM", !!sr && !!root && !g.querySelector(".miniui-root"));
    check("[gen-ui] rules frame first", specs[0]?.source === "rules" && g.specSource === "rules", JSON.stringify(specs.map((s) => s.source)));
    check("[gen-ui] contract applied", root?.dataset.corners === "sharp" && ["neo_brutalist","swiss_grid"].includes(root?.dataset.aesthetic), JSON.stringify(root?.dataset));
    check("[gen-ui] status pill says rules", sr.querySelector(".mini-status-pill")?.textContent === "rules" && statuses.length > 0);
    // prepare() strips tags from values before rendering; what is left is still text.
    check("[gen-ui] record markup never becomes elements", !sr.querySelector('img[src="x"], script') && sr.textContent.includes('5 < 6 & "7" > 2'));
    await until(() => getComputedStyle(sr.querySelector(".mini-panel")).borderTopLeftRadius === "0px");
    check("[gen-ui] shadow stylesheet loaded", getComputedStyle(sr.querySelector(".mini-panel")).borderTopLeftRadius === "0px");
    sr.querySelector('.mini-action-btn[data-action="open"]').click();
    const ae = docEvents.action.at(-1);
    check("[gen-ui] genui:action bubbles out of shadow", ae && ae.composed && ae.bubbles && ae.detail.action === "open" && ae.target === g);
    check("[gen-ui] onAction property called", propAction && propAction.action === "open");
    const sel = [...sr.querySelectorAll(".mini-selectable, tbody tr, .mini-master-row, .mini-acc-trigger")].find((n) => !n.closest("[inert]"));
    sel?.click();
    const se = docEvents.select.at(-1);
    const ring = sr.querySelector(".is-selected");
    check("[gen-ui] selection ring is painted", ring && getComputedStyle(ring).boxShadow.includes("0px 0px 0px 2px"), ring && getComputedStyle(ring).boxShadow);
    check("[gen-ui] genui:select bubbles out of shadow", se && se.composed && se.target === g && g.rows[se.detail.index] === se.detail.row, g.spec?.layout + " clicked " + sel?.className + " index " + se?.detail?.index);
    const before = specs.length;
    g.actions = [{ id: "two", label: "Two" }];
    await sleep(30);
    check("[gen-ui] actions change re-renders without a new spec", specs.length === before && sr.querySelector('.mini-action-btn[data-action="two"]'));
    g.setAttribute("layout", "data_grid");
    await until(() => specs.length > before);
    check("[gen-ui] layout attribute pins the layout", g.spec?.layout === "data_grid" && sr.querySelector(".mini-table"));
    g.remove();
  }

  // Engine upgrade, stale guard, generate arguments
  {
    const mk = (delays, extra = {}) => {
      let n = 0;
      return { status: "ready", calls: [], ...extra, async generate(args) {
        const i = n++; this.calls.push(args);
        await sleep(delays[i] ?? 5);
        return { spec: { ...core.heuristic(args.desc, args.rows, args.policy), layout: "accordion", title: "run" + i }, source: "{}", cached: false, ms: 40, tokens: 30, tps: 72.4 };
      } };
    };
    const engine = mk([250, 20]);
    const g = document.createElement("gen-ui");
    g.setAttribute("hint", "worst first");
    g.setAttribute("schema-mode", "strict");
    const specs = [];
    g.addEventListener("genui:spec", (e) => specs.push(e.detail));
    const registry = { get: () => undefined };
    g.engine = engine;
    g.registry = registry;
    g.data = cleanRows;
    stage.appendChild(g);
    await until(() => engine.calls.length === 1);
    const pill = () => g.shadowRoot.querySelector(".mini-status-pill");
    check("[engine] rules shown while upgrading", specs[0]?.source === "rules" && pill()?.textContent === "rules · upgrading…" && pill()?.dataset.state === "upgrading", pill()?.textContent);
    g.data = cleanRows.slice(0, 4);
    await until(() => specs.some((s) => s.source === "model"), 2000);
    await sleep(400);
    const model = specs.filter((s) => s.source === "model");
    check("[engine] stale reply dropped", model.length === 1 && model[0].spec.title === "run1", JSON.stringify(model.map((s) => s.spec.title)));
    check("[engine] final view is the newer run", g.spec?.title === "run1" && g.rows.length === 4 && g.shadowRoot.querySelector(".mini-view-title").textContent === "run1");
    check("[engine] status shows tok/s", pill()?.textContent === "WebGPU 72 tok/s" && pill()?.dataset.state === "model", pill()?.textContent);
    const a = engine.calls[1];
    check("[engine] generate({desc, rows, hint, policy, registry, schemaMode})", a && Array.isArray(a.desc) && a.rows.length === 4 && a.hint === "worst first" && a.policy && a.policy.locks && a.registry === registry && a.schemaMode === "strict", JSON.stringify(a && Object.keys(a)));
    check("[engine] model spec event carries timings", model[0]?.ms === 40 && model[0]?.tps === 72.4 && model[0]?.cached === false);
    g.remove();
  }
  {
    const engine = { status: "ready", async generate(args) { return { spec: core.heuristic(args.desc, args.rows, args.policy), cached: true, ms: 0, tokens: 0, tps: 0 }; } };
    const g = document.createElement("gen-ui");
    g.engine = engine; g.data = cleanRows; stage.appendChild(g);
    await until(() => g.specSource === "cache");
    check("[engine] cached reply -> 'cached 0ms'", g.shadowRoot.querySelector(".mini-status-pill")?.textContent === "cached 0ms");
    g.remove();
  }
  {
    let gen = 0;
    const engine = { status: { state: "idle" }, load() { throw new Error("must not load"); }, async generate() { gen++; return null; } };
    const g = document.createElement("gen-ui");
    g.engine = engine; g.data = cleanRows; stage.appendChild(g);
    await sleep(60);
    check("[engine] not ready + no auto-load: rules only", gen === 0 && g.shadowRoot.querySelector(".mini-status-pill")?.textContent === "rules · model idle");
    g.remove();
  }
  {
    const loads = [];
    let ready = false;
    const engine = {
      get status() { return ready ? "ready" : "idle"; },
      async load(m) { loads.push(m); await sleep(30); ready = true; },
      async generate(args) { return { spec: { ...core.heuristic(args.desc, args.rows, args.policy), title: "loaded" }, cached: false, ms: 12, tps: 50 }; },
    };
    const g = document.createElement("gen-ui");
    g.setAttribute("auto-load", "");
    g.setAttribute("model", "Qwen3-1.7B-test");
    g.engine = engine; g.data = cleanRows; stage.appendChild(g);
    await until(() => g.spec?.title === "loaded");
    check("[engine] auto-load loads the model once, then generates", loads.length === 1 && loads[0] === "Qwen3-1.7B-test" && g.spec?.title === "loaded", JSON.stringify(loads));
    g.remove();
  }
  {
    const errs = [];
    const engine = { status: "ready", async generate() { throw new Error("GPU lost"); } };
    const g = document.createElement("gen-ui");
    g.addEventListener("genui:error", (e) => errs.push(e.detail));
    g.engine = engine; g.data = cleanRows; stage.appendChild(g);
    await until(() => errs.length);
    check("[engine] failure -> genui:error, rules view kept", errs[0]?.error?.message === "GPU lost" && g.specSource === "rules" && g.shadowRoot.querySelector(".mini-panel, .mini-table") && g.shadowRoot.querySelector(".mini-status-pill").dataset.state === "error");
    g.remove();
  }

  // Light DOM, src fetching, two elements side by side
  {
    const g = document.createElement("gen-ui");
    g.setAttribute("no-shadow", "");
    g.setAttribute("contract", "mission_control");
    g.setAttribute("src", "/__fixture.json");
    const g2 = document.createElement("gen-ui");
    g2.setAttribute("contract", "spatial_glass");
    g2.data = cleanRows;
    stage.append(g, g2);
    await until(() => g.spec && g2.spec);
    const root = g.querySelector(".miniui-root");
    check("[light] no-shadow renders in light DOM", !g.shadowRoot && root);
    check("[light] stylesheet linked once in the document", document.querySelectorAll("[data-miniui-styles]").length === 1);
    check("[src] fetched and prepared", g.rows.length === 3 && root.textContent.includes("Kara Toprak"), g.rows.length);
    const root2 = g2.shadowRoot.querySelector(".miniui-root");
    check("[multi] two elements keep separate design systems", root.dataset.aesthetic === "cyber_terminal" && root2.dataset.aesthetic === "frosted_glass", root.dataset.aesthetic + " / " + root2.dataset.aesthetic);
    const bg1 = getComputedStyle(root).getPropertyValue("--ds-bg").trim();
    await until(() => getComputedStyle(root2).getPropertyValue("--ds-bg").includes("gradient"));
    const bg2 = getComputedStyle(root2).getPropertyValue("--ds-bg").trim();
    check("[multi] computed tokens differ", bg1 === "#070c08" && bg2.includes("gradient"), bg1 + " / " + bg2);
    g.remove(); g2.remove();
  }
  {
    const errs = [];
    const g = document.createElement("gen-ui");
    g.addEventListener("genui:error", (e) => errs.push(e.detail));
    g.setAttribute("src", "/__missing.json");
    stage.appendChild(g);
    await until(() => errs.length);
    check("[src] fetch failure -> error panel + genui:error", errs.length === 1 && g.shadowRoot.querySelector(".mini-error")?.textContent.includes("404"));
    g.remove();
  }
  {
    const g = document.createElement("gen-ui");
    stage.appendChild(g);
    await sleep(30);
    check("[empty] no data -> empty panel", g.shadowRoot.querySelector(".mini-empty")?.textContent.includes("No data"));
    g.remove();
  }
  {
    // Property set before upgrade is not lost.
    const g = document.createElement("gen-ui-late");
    g.data = cleanRows;
    stage.appendChild(g);
    registerGenUIElement("gen-ui-late");
    await until(() => g.spec);
    check("[gen-ui] data set before definition survives upgrade", g.rows?.length === 6);
    g.remove();
  }

  // ---- review regressions ------------------------------------------------------------
  // Tokens: sanitized per property, and every --ds-* property of an earlier render removed.
  {
    const into = box();
    renderSpec(baseSpec, rows, into, { policy: { locks: {}, tokens: {
      "--ds-accent": "url(https://evil.test/x)", "--ds-bg": "expression(alert(1))", "--ds-border-w": "3px",
      "--ds-blur": "4px; color: red", "--ds-gap": "14px", "--ds-zebra": "yes",
    } } });
    check("[tokens] url()/expression() colors dropped", !into.style.getPropertyValue("--ds-accent") && !into.style.getPropertyValue("--ds-bg"));
    check("[tokens] invalid length dropped, valid kept", into.style.getPropertyValue("--ds-border-w") === "3px" && !into.style.getPropertyValue("--ds-blur"));
    check("[tokens] other --ds-* token applied", into.style.getPropertyValue("--ds-gap") === "14px");
    check("[tokens] zebra needs \"1\"", into.dataset.zebra === "false");
    renderSpec(baseSpec, rows, into, { policy: { locks: {}, tokens: { "--ds-accent": "#00ff00" } } });
    check("[tokens] re-render removes every earlier --ds-* property", !into.style.getPropertyValue("--ds-gap") && !into.style.getPropertyValue("--ds-border-w") && into.style.getPropertyValue("--ds-accent") === "#00ff00", into.getAttribute("style"));
    renderSpec(baseSpec, rows, into);
    check("[tokens] render without a policy clears all tokens", !into.style.getPropertyValue("--ds-accent") && !into.style.cssText.includes("--ds-"), into.getAttribute("style"));
  }

  // Tabs: ids, aria-controls, aria-labelledby follows the active tab.
  {
    const a = box(), b = box();
    renderSpec({ ...baseSpec, layout: "tabs", group_by: "status" }, rows, a);
    renderSpec({ ...baseSpec, layout: "tabs", group_by: "status" }, rows, b);
    const tabs = [...a.querySelectorAll('[role="tab"]')];
    const panel = a.querySelector('[role="tabpanel"]');
    check("[tabs aria] tabs and panel have ids", tabs.length === 3 && tabs.every((t) => t.id) && !!panel.id);
    check("[tabs aria] ids unique across roots", new Set([...document.querySelectorAll('[role="tab"], [role="tabpanel"]')].map((n) => n.id)).size === document.querySelectorAll('[role="tab"], [role="tabpanel"]').length);
    check("[tabs aria] aria-controls points at the panel", tabs.every((t) => t.getAttribute("aria-controls") === panel.id));
    check("[tabs aria] panel labelled by the active tab", panel.getAttribute("aria-labelledby") === tabs[0].id);
    tabs[2].click();
    check("[tabs aria] switching updates aria-labelledby", panel.getAttribute("aria-labelledby") === tabs[2].id && tabs[2].getAttribute("aria-selected") === "true");
    tabs[2].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    check("[tabs aria] arrow keys update it too", panel.getAttribute("aria-labelledby") === tabs[0].id);
  }

  const plainRows = [
    { name: "Kara Toprak", year: 1997, label: "self-released", tracks: 9 },
    { name: "Demo II", year: 1996, label: "Hammer", tracks: 4 },
    { name: "Live in Kadikoy", year: 2001, label: "Hammer", tracks: 12 },
  ];

  // A contract the data cannot meet: accessible error state + genui:error, no silent fallback.
  {
    const errs = [], specs = [];
    const g = document.createElement("gen-ui");
    g.addEventListener("genui:error", (e) => errs.push(e.detail));
    g.addEventListener("genui:spec", (e) => specs.push(e.detail));
    g.policy = core.defineContract({ id: "gallery_only", locks: { allowedLayouts: ["gallery"] } });
    g.data = plainRows;
    stage.appendChild(g);
    await until(() => errs.length);
    const err = g.shadowRoot.querySelector(".mini-error");
    check("[contract] empty layout set -> .mini-error alert", err && err.getAttribute("role") === "alert" && err.textContent.includes("no eligible layouts"), err?.textContent);
    check("[contract] genui:error with phase contract", errs[0]?.phase === "contract" && errs[0]?.error?.name === "ContractError" && errs[0].error instanceof RangeError, JSON.stringify(errs.map((e) => e.phase)));
    check("[contract] no spec rendered", specs.length === 0 && g.spec === null && !g.shadowRoot.querySelector(".mini-panel:not(.mini-error)"));
    g.policy = core.defineContract({ id: "grid_only", locks: { allowedLayouts: ["data_grid"] } });
    await until(() => g.spec);
    check("[contract] a satisfiable contract recovers", g.spec?.layout === "data_grid" && !g.shadowRoot.querySelector(".mini-error"));
    g.remove();
  }

  // A layout pin the contract forbids is rejected, not forced.
  {
    const errs = [];
    const g = document.createElement("gen-ui");
    g.addEventListener("genui:error", (e) => errs.push(e.detail));
    g.setAttribute("contract", "swiss_brutalist");
    g.setAttribute("layout", "carousel");
    g.data = cleanRows;
    stage.appendChild(g);
    await until(() => errs.length);
    check("[contract] forbidden layout pin -> error state", g.spec === null && g.shadowRoot.querySelector(".mini-error")?.textContent.includes("carousel") && errs[0]?.phase === "contract");
    check("[contract] forbidden pin never rendered", !g.shadowRoot.querySelector(".mini-carousel, [aria-roledescription=carousel]"));
    g.setAttribute("layout", "data_grid");
    await until(() => g.spec);
    check("[contract] allowed pin renders", g.spec?.layout === "data_grid" && g.activePolicy.locks.forbiddenLayouts.includes("carousel"));
    g.remove();
  }
  {
    // A pin outside the contract's allowed layouts is rejected too.
    const errs = [];
    const g = document.createElement("gen-ui");
    g.addEventListener("genui:error", (e) => errs.push(e.detail));
    g.policy = core.defineContract({ id: "grid_cards", locks: { allowedLayouts: ["data_grid", "cards"] } });
    g.setAttribute("layout", "timeline");
    g.data = cleanRows;
    stage.appendChild(g);
    await until(() => errs.length);
    check("[contract] pin outside allowedLayouts -> error", g.spec === null && errs[0]?.phase === "contract");
    g.remove();
  }

  // Remote fallback without WebGPU: no auto-load, and auto-load whose load() fails.
  {
    const calls = [];
    const engine = {
      status: { state: "idle" },
      options: { remoteFallback: async () => ({}) },
      load() { throw new Error("must not load without auto-load"); },
      async generate(args) { calls.push(args); return { spec: { ...core.heuristic(args.desc, args.rows, args.policy), title: "remote" }, source: "remote", cached: false, ms: 9 }; },
    };
    const g = document.createElement("gen-ui");
    g.engine = engine; g.data = cleanRows; stage.appendChild(g);
    await until(() => g.spec?.title === "remote");
    check("[remote] remote fallback answers without WebGPU or auto-load", calls.length === 1 && g.spec?.title === "remote" && g.specSource === "model", JSON.stringify({ calls: calls.length, src: g.specSource }));
    check("[remote] status names the remote", g.shadowRoot.querySelector(".mini-status-pill")?.textContent === "remote 9ms");
    g.remove();
  }
  {
    const calls = [], errs = [];
    let loads = 0;
    const engine = {
      status: { state: "idle" },
      hasRemoteFallback: true,
      async load() { loads++; throw new Error("WebGPU is not available in this browser"); },
      async generate(args) { calls.push(args); return { spec: { ...core.heuristic(args.desc, args.rows, args.policy), title: "remote2" }, source: "remote", cached: false, ms: 3 }; },
    };
    const g = document.createElement("gen-ui");
    g.setAttribute("auto-load", "");
    g.addEventListener("genui:error", (e) => errs.push(e.detail));
    g.engine = engine; g.data = cleanRows; stage.appendChild(g);
    await until(() => g.spec?.title === "remote2");
    check("[remote] failed auto-load still routes through generate()", loads === 1 && calls.length === 1 && g.spec?.title === "remote2", JSON.stringify({ loads, calls: calls.length, title: g.spec?.title }));
    check("[remote] the load failure is reported, view is the remote one", errs.some((e) => e.phase === "load") && !g.shadowRoot.querySelector(".mini-error"));
    g.remove();
  }

  // A disposed engine loads again on the next run (the load memo is dropped).
  {
    let state = "idle";
    const loads = [];
    const engine = {
      get status() { return state; },
      async load(m) { loads.push(m); state = "loading"; await sleep(10); state = "ready"; },
      async generate(args) { return { spec: { ...core.heuristic(args.desc, args.rows, args.policy), title: "gen" + loads.length }, source: "m", cached: false, ms: 1 }; },
      dispose() { state = "idle"; },
    };
    const g = document.createElement("gen-ui");
    g.setAttribute("auto-load", "");
    g.engine = engine; g.data = cleanRows; stage.appendChild(g);
    await until(() => g.spec?.title === "gen1");
    g.refresh();
    await sleep(40);
    check("[engine] a ready engine is not loaded twice", loads.length === 1, loads.length);
    engine.dispose();
    g.refresh();
    await until(() => g.spec?.title === "gen2");
    check("[engine] a disposed engine is loaded again", loads.length === 2 && g.spec?.title === "gen2", JSON.stringify({ loads: loads.length, title: g.spec?.title }));
    g.remove();
  }

  // ---- React wrapper (with a hooks stand-in for React) ----------------------------------
  {
    const R = await import("/src/react/index.js");
    const FR = await import("react");
    const acme = core.defineContract({ id: "acme_react", locks: { corners: ["pill"] } });
    const g = document.createElement("gen-ui");
    stage.appendChild(g);
    const inst = FR.mount((p) => R.useGenUI(p), { data: cleanRows, hint: "first", layout: "data_grid", contract: acme });
    inst.result.ref(g);
    await until(() => g.policy);
    check("[react] object contract -> element.policy, no [object Object] attribute", g.policy === acme && !g.hasAttribute("contract"), g.getAttribute("contract"));
    check("[react] props set as properties", g.getAttribute("hint") === "first" && g.getAttribute("layout") === "data_grid");
    await until(() => g.spec);
    check("[react] contract object reaches the view", g.shadowRoot.querySelector(".miniui-root")?.dataset.corners === "pill");
    inst.render({ data: cleanRows, contract: "swiss_brutalist" });
    await until(() => g.getAttribute("contract") === "swiss_brutalist");
    check("[react] removed props are cleared", !g.hasAttribute("hint") && !g.hasAttribute("layout") && g.policy === null && g.getAttribute("contract") === "swiss_brutalist", JSON.stringify({ hint: g.getAttribute("hint"), layout: g.getAttribute("layout"), policy: !!g.policy }));
    inst.render({ data: cleanRows, actions: [{ id: "a", label: "A" }] });
    await sleep(20);
    check("[react] contract removed -> attribute removed", !g.hasAttribute("contract"));
    inst.render({ data: cleanRows });
    await sleep(20);
    check("[react] actions removed -> []", Array.isArray(g.actions) && g.actions.length === 0);
    g.remove();

    // Readiness is per tag: a new tagName gets defined.
    const t = FR.mount((p) => R.useGenUI(p), { tagName: "react-gen-a" });
    await until(() => t.result.ready);
    check("[react] first tag defined", t.result.ready && !!customElements.get("react-gen-a"));
    t.render({ tagName: "react-gen-b" });
    check("[react] switching tagName is not ready yet", t.result.ready === false);
    await until(() => t.result.ready);
    check("[react] switching tagName defines the new tag", t.result.ready && !!customElements.get("react-gen-b"));

    // <GenUI>: object contract never becomes a DOM attribute.
    const c = FR.mount((p) => R.GenUI(p, null), { contract: acme, className: "x", hint: "h", id: "gx" });
    const out = c.result;
    check("[react] <GenUI> keeps element props off the DOM", out.type === "gen-ui" && !("contract" in out.props) && !("hint" in out.props) && out.props.class === "x" && out.props.id === "gx", JSON.stringify(Object.keys(out.props)));
    check("[react] default export is GenUI", R.default === R.GenUI);
  }

  // ---- Re-check regressions: contract clamp on custom engine + primary field named "none" ---
  {
    const cardsOnly = core.defineContract({ id: "cards_only", locks: { allowedLayouts: ["cards"] } });
    const badEngine = {
      status: "ready",
      async generate(args) {
        return { spec: { ...core.heuristic(args.desc, args.rows, args.policy), layout: "carousel", title: "Rogue Carousel" }, cached: false, ms: 5 };
      },
    };
    const g = document.createElement("gen-ui");
    g.policy = cardsOnly;
    g.engine = badEngine;
    g.data = cleanRows;
    stage.appendChild(g);
    await until(() => g.specSource === "model");
    check("[recheck] custom engine forbidden layout is clamped to cards-only contract", g.spec?.layout === "cards" && !g.shadowRoot.querySelector(".mini-carousel"), g.spec?.layout);
    g.remove();

    const noneRows = [{ none: "Alpha Value", score: 10 }, { none: "Beta Value", score: 20 }];
    const noneBox = document.createElement("div");
    stage.appendChild(noneBox);
    renderSpec({
      layout: "cards",
      design: core.DEFAULT_DESIGN,
      summary_strip: false,
      filter_bar: false,
      title: "Literal None Field",
      primary: "none",
      secondary: "none",
      badge: "none",
      image: "none",
      date: "none",
      metric_field: "score",
      columns: ["none", "score"],
      sort_by: "none",
      sort_desc: false,
      group_by: "none",
      reason: "test",
    }, noneRows, noneBox);
    const titles = [...noneBox.querySelectorAll(".mini-panel-title")].map((n) => n.textContent);
    check("[recheck] primary field literally named 'none' renders its real value", titles[0] === "Alpha Value" && titles[1] === "Beta Value", JSON.stringify(titles));
    noneBox.remove();
  }

  // ---- Hypermedia crosslinks (cards, data_grid, split_panel, <gen-ui>, React, XSS) ----
  {
    const filmsRaw = {
      result: [
        {
          uid: "1",
          properties: {
            title: "A New Hope",
            director: "George Lucas",
            episode_id: 4,
            release_date: "1977-05-25",
            characters: [
              "https://www.swapi.tech/api/people/1",
              "https://www.swapi.tech/api/people/2",
            ],
            planets: ["https://www.swapi.tech/api/planets/1"],
            url: "https://www.swapi.tech/api/films/1",
          },
        },
      ],
    };
    const { rows: filmRows } = core.prepare(filmsRaw);
    const navEvents = [];
    const selEvents = [];
    const g = document.createElement("gen-ui");
    g.setAttribute("layout", "cards");
    g.addEventListener("genui:navigate", (e) => navEvents.push(e.detail));
    g.addEventListener("genui:select", (e) => selEvents.push(e.detail));
    g.data = filmsRaw;
    stage.appendChild(g);
    await until(() => g.shadowRoot?.querySelector(".mini-xref"));
    const charBtn = g.shadowRoot.querySelector('.mini-xref[data-xref-field="properties.characters"]');
    check("[xref] Star Wars film card renders characters crosslink button", !!charBtn && /2 characters/.test(charBtn.textContent), charBtn?.textContent);
    check("[xref] self url is not spammed into card xref strip", !g.shadowRoot.querySelector('.mini-xref-strip [data-xref-field="properties.url"]'));
    charBtn.click();
    check("[xref] clicking crosslink fires genui:navigate with urls and does not select row", navEvents.length === 1 && navEvents[0].type === "list" && navEvents[0].urls.length === 2 && navEvents[0].rowLabel === "A New Hope" && selEvents.length === 0, JSON.stringify({ nav: navEvents.length, sel: selEvents.length }));
    g.remove();

    // Paired { name, url } + XSS payload in label + data_grid cell click.
    const rmNav = [];
    const rmSel = [];
    const rmBox = document.createElement("div");
    stage.appendChild(rmBox);
    const { rows: rmRows } = core.prepare([
      {
        id: 1,
        name: "Rick Sanchez",
        status: "Alive",
        origin: { name: 'Earth <img src=x onerror="window.__xss=1">', url: "https://rickandmortyapi.com/api/location/1" },
      },
    ]);
    renderSpec({
      layout: "data_grid",
      design: core.DEFAULT_DESIGN,
      summary_strip: false,
      filter_bar: false,
      title: "Characters",
      primary: "name",
      secondary: "status",
      badge: "status",
      image: "none",
      date: "none",
      metric_field: "none",
      columns: ["name", "origin.name"],
      sort_by: "none",
      sort_desc: false,
      group_by: "none",
      reason: "test",
    }, rmRows, rmBox, {
      onSelect: (r) => rmSel.push(r),
      onNavigate: (d) => rmNav.push(d),
    });
    const origBtn = rmBox.querySelector('.mini-xref[data-xref-field="origin.name"]');
    check("[xref] data_grid renders paired {name, url} as clickable cell button without HTML parsing", !!origBtn && !origBtn.querySelector("img"), origBtn?.textContent);
    origBtn.click();
    check("[xref] clicking paired cell link fires onNavigate without selecting row", rmNav.length === 1 && rmNav[0].url === "https://rickandmortyapi.com/api/location/1" && rmSel.length === 0, JSON.stringify({ nav: rmNav.length, sel: rmSel.length }));
    rmBox.remove();

    // PokeAPI summary row makes primary title clickable.
    const pkNav = [];
    const pkBox = document.createElement("div");
    stage.appendChild(pkBox);
    const { rows: pkRows } = core.prepare({ results: [{ name: "bulbasaur", url: "https://pokeapi.co/api/v2/pokemon/1/" }] });
    renderSpec({
      layout: "cards",
      design: core.DEFAULT_DESIGN,
      summary_strip: false,
      filter_bar: false,
      title: "Pokemon",
      primary: "name",
      secondary: "none",
      badge: "none",
      image: "none",
      date: "none",
      metric_field: "none",
      columns: ["name"],
      sort_by: "none",
      sort_desc: false,
      group_by: "none",
      reason: "test",
    }, pkRows, pkBox, { onNavigate: (d) => pkNav.push(d) });
    const titleBtn = pkBox.querySelector(".mini-xref-title");
    check("[xref] summary row {name, url} makes card title clickable", !!titleBtn && /bulbasaur/.test(titleBtn.textContent), titleBtn?.textContent);
    titleBtn.click();
    check("[xref] clicking summary title fires onNavigate to detail url", pkNav.length === 1 && pkNav[0].url === "https://pokeapi.co/api/v2/pokemon/1/");
    pkBox.remove();

    // React useGenUI receives onNavigate.
    const R = await import("/src/react/index.js");
    const FR = await import("react");
    const reactNav = [];
    const rg = document.createElement("gen-ui");
    stage.appendChild(rg);
    const inst = FR.mount((p) => R.useGenUI(p), { data: filmsRaw, layout: "cards", onNavigate: (d) => reactNav.push(d) });
    inst.result.ref(rg);
    await until(() => rg.shadowRoot?.querySelector('.mini-xref[data-xref-field="properties.characters"]'));
    rg.shadowRoot.querySelector('.mini-xref[data-xref-field="properties.characters"]').click();
    check("[xref] React useGenUI delivers genui:navigate to onNavigate prop", reactNav.length === 1 && reactNav[0].urls.length === 2, JSON.stringify(reactNav.length));
    rg.remove();
    void filmRows;
  }

  await sleep(50);
  check("no script ever ran from record data", window.__xss === undefined, window.__xss);
  report();
} catch (e) {
  report({ fatal: (e && e.stack) || String(e) });
}
</script>
</body></html>`;
