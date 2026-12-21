// miniui-gen/charts: static checks, Node unit tests and a headless Chrome suite.
//
//   node --test test/charts.test.mjs
//
// The browser suite serves the repo over HTTP, renders bar_chart, line_chart
// and distribution through renderSpec() and <gen-ui> on Open-Meteo-shaped,
// Amiga and Sprint data, and reports back through Chrome's --dump-dom. It is
// skipped when no Chrome is found (set CHROME_BIN); REQUIRE_CHROME=1 fails it.
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

import { createRegistry, prepare, layoutSchema, prompt } from "../src/core/index.js";
import * as charts from "../src/charts/index.js";
import { SAMPLES } from "../demo/samples.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHARTS = join(ROOT, "src", "charts", "index.js");
const DEMO_FILES = ["app.js", "index.html", "demo.css", "samples.js"].map((f) => join(ROOT, "demo", f));
const TYPES = join(ROOT, "types", "charts.d.ts");

// 48 hourly readings shaped like Open-Meteo's /v1/forecast answer.
function openMeteo(hours = 48) {
  const time = [], temperature_2m = [], precipitation_probability = [], wind_speed_10m = [];
  for (let h = 0; h < hours; h++) {
    const d = new Date(Date.UTC(2026, 11, 21, h));
    time.push(d.toISOString().slice(0, 16));
    temperature_2m.push(Number((2 + 4 * Math.sin(((h - 8) / 24) * 2 * Math.PI)).toFixed(1)));
    precipitation_probability.push((h * 7) % 60);
    wind_speed_10m.push(Number((10 + 3 * Math.cos(h / 5)).toFixed(1)));
  }
  return {
    latitude: 52.52, longitude: 13.41, generationtime_ms: 0.05, utc_offset_seconds: 0, timezone: "GMT",
    hourly_units: { time: "iso8601", temperature_2m: "°C", precipitation_probability: "%", wind_speed_10m: "km/h" },
    hourly: { time, temperature_2m, precipitation_probability, wind_speed_10m },
  };
}

// ---- static checks ----------------------------------------------------------------

test("src/charts/index.js and demo/app.js pass node --check", () => {
  for (const f of [CHARTS, join(ROOT, "demo", "app.js")]) {
    const r = spawnSync(process.execPath, ["--check", f], { encoding: "utf8" });
    assert.equal(r.status, 0, `${f}\n${r.stderr}`);
  }
});

test("no HTML string sinks in src/charts or demo/", () => {
  const sinks = /\b(innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser|document\.write|setHTMLUnsafe|parseHTMLUnsafe)\b/;
  for (const f of [CHARTS, ...DEMO_FILES]) {
    const lines = readFileSync(f, "utf8").split("\n");
    lines.forEach((line, i) => assert.doesNotMatch(line, sinks, `${f}:${i + 1}: ${line.trim()}`));
  }
  for (const f of [CHARTS, join(ROOT, "demo", "app.js")]) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /\beval\(|new Function\(/, f);
  }
});

test("charts pack: zero imports, SVG via createElementNS, no <style> elements", () => {
  const src = readFileSync(CHARTS, "utf8");
  assert.doesNotMatch(src, /^\s*import\s/m, "the charts pack imports nothing");
  assert.doesNotMatch(src, /\brequire\(/);
  assert.match(src, /createElementNS\(SVG_NS/);
  assert.match(src, /"http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.doesNotMatch(src, /createElement\(["']style["']\)|["']style["']\s*\)/, "styles go through the CSSOM, not <style>");
  for (const token of ["--ds-accent", "--ds-accent-2", "--ds-surface", "--ds-surface-2", "--ds-text", "--ds-muted", "--ds-line", "--ds-radius", "--ds-font", "--ds-mono"]) {
    assert.ok(src.includes(`var(${token},`), `uses ${token}`);
  }
});

test("types/charts.d.ts declares every runtime export", () => {
  const dts = readFileSync(TYPES, "utf8");
  for (const name of Object.keys(charts)) {
    if (name === "default") { assert.match(dts, /export default registerCharts/); continue; }
    assert.match(dts, new RegExp(`export (const|function) ${name}\\b`), `types for ${name}`);
  }
});

// ---- Node unit tests ------------------------------------------------------------------

test("exports: three ComponentDefs, CHART_COMPONENTS, CHART_NAMES", () => {
  assert.deepEqual(Object.keys(charts.CHART_COMPONENTS), ["bar_chart", "line_chart", "distribution"]);
  assert.deepEqual([...charts.CHART_NAMES], ["bar_chart", "line_chart", "distribution"]);
  assert.equal(charts.CHART_COMPONENTS.bar_chart, charts.barChart);
  assert.equal(charts.CHART_COMPONENTS.line_chart, charts.lineChart);
  assert.equal(charts.CHART_COMPONENTS.distribution, charts.distributionChart);
  for (const def of Object.values(charts.CHART_COMPONENTS)) {
    assert.equal(typeof def.description, "string");
    assert.ok(def.description.length > 20 && def.description.length <= 200, def.description);
    assert.equal(typeof def.when, "function");
    assert.equal(typeof def.render, "function");
    assert.ok(Object.isFrozen(def));
  }
  assert.equal(charts.distributionChart.selfGrouping, true);
  assert.equal(charts.default, charts.registerCharts);
});

test("registerCharts() adds bar_chart, line_chart and distribution to a registry", () => {
  const reg = createRegistry();
  assert.equal(charts.registerCharts(reg), reg, "returns the registry");
  assert.deepEqual(reg.list(), ["bar_chart", "line_chart", "distribution"]);
  for (const name of reg.list()) {
    const def = reg.get(name);
    assert.equal(def.builtin, false);
    assert.equal(typeof def.render, "function");
  }
  assert.equal(reg.get("distribution").selfGrouping, true);
  assert.equal(reg.get("bar_chart").selfGrouping, false);

  // Next to a host component, in any order; registering twice is harmless.
  const reg2 = createRegistry({ stat_cards: { description: "KPI cards", render: () => null } });
  charts.registerCharts(reg2);
  charts.registerCharts(reg2);
  assert.deepEqual(reg2.list(), ["stat_cards", "bar_chart", "line_chart", "distribution"]);

  // only / override
  const reg3 = charts.registerCharts(createRegistry(), { only: ["line_chart"] });
  assert.deepEqual(reg3.list(), ["line_chart"]);
  const mine = { description: "my own bar chart", render: () => null };
  const reg4 = createRegistry({ bar_chart: mine });
  charts.registerCharts(reg4);
  assert.equal(reg4.get("bar_chart").description, "my own bar chart", "a host's component is kept");
  charts.registerCharts(reg4, { override: true });
  assert.equal(reg4.get("bar_chart").description, charts.barChart.description, "override replaces it");

  // Per-chart options wrap render() but keep description / when.
  const reg5 = charts.registerCharts(createRegistry(), { bar: { maxBars: 3 } });
  assert.notEqual(reg5.get("bar_chart").render, charts.barChart.render);
  assert.equal(reg5.get("bar_chart").when, charts.barChart.when);

  assert.throws(() => charts.registerCharts(null), TypeError);
  assert.throws(() => charts.registerCharts({}), TypeError);
});

test("when(): Open-Meteo hourly data is eligible for line + bar, not distribution", () => {
  const { rows, desc } = prepare(openMeteo());
  assert.equal(rows.length, 48);
  assert.ok(charts.lineChart.when(desc, rows));
  assert.ok(charts.barChart.when(desc, rows));
  assert.ok(!charts.distributionChart.when(desc, rows));
  const reg = charts.registerCharts(createRegistry());
  assert.deepEqual(reg.availableFor(desc, rows), ["bar_chart", "line_chart"]);
  // Positional mode calls when(desc) without rows: still answered from desc.
  assert.ok(charts.lineChart.when(desc));
  assert.ok(charts.barChart.when(desc));
});

test("when(): Amiga matrix and Sprint board are eligible for bar + distribution, not line", () => {
  for (const name of ["Amiga test matrix", "Sprint issue board"]) {
    const { rows, desc } = prepare(structuredClone(SAMPLES[name]));
    assert.ok(charts.barChart.when(desc, rows), `${name}: bar`);
    assert.ok(charts.distributionChart.when(desc, rows), `${name}: distribution`);
    assert.ok(!charts.lineChart.when(desc, rows), `${name}: no date field, no line`);
  }
});

test("when(): edge cases", () => {
  const d = (key, kind, distinct, filled) => ({ key, kind, distinct, filled, sample: "" });
  // one row, no numbers, no categories
  assert.ok(!charts.barChart.when([d("n", "number", 1, 1)], [{ n: 1 }]));
  assert.ok(!charts.barChart.when([d("t", "short text", 2, 2)], [{ t: "a" }, { t: "b" }]));
  assert.ok(charts.barChart.when([d("n", "number", 2, 2)], [{ n: 1 }, { n: 2 }]));
  // line needs 3 rows, a date and a number
  assert.ok(!charts.lineChart.when([d("t", "date", 2, 2), d("n", "number", 2, 2)], [{}, {}]));
  assert.ok(!charts.lineChart.when([d("n", "number", 3, 3)], [{}, {}, {}]));
  assert.ok(charts.lineChart.when([d("t", "date", 3, 3), d("n", "number", 3, 3)], [{}, {}, {}]));
  // distribution: 2..12 distinct, not unique per row, short text or boolean
  assert.ok(!charts.distributionChart.when([d("c", "short text", 1, 5)]));
  assert.ok(!charts.distributionChart.when([d("c", "short text", 13, 40)]));
  assert.ok(!charts.distributionChart.when([d("c", "short text", 5, 5)]));
  assert.ok(!charts.distributionChart.when([d("c", "long text", 3, 9)]));
  assert.ok(charts.distributionChart.when([d("c", "short text", 2, 9)]));
  assert.ok(charts.distributionChart.when([d("c", "boolean", 2, 9)]));
  assert.ok(charts.distributionChart.when([d("c", "short text", 12, 40)]));
  // Never throw on junk.
  for (const def of Object.values(charts.CHART_COMPONENTS)) {
    assert.doesNotThrow(() => def.when(undefined, undefined));
    assert.doesNotThrow(() => def.when([null, {}], null));
  }
});

test("registered charts join the layout enum and the prompt (exact mode)", () => {
  const { rows, desc } = prepare(openMeteo());
  const reg = charts.registerCharts(createRegistry());
  const schema = JSON.stringify(layoutSchema(desc, null, { schemaMode: "exact", registry: reg, rows }));
  assert.ok(schema.includes('"line_chart"') && schema.includes('"bar_chart"'), "layout enum has the charts");
  assert.ok(!schema.includes('"distribution"'), "ineligible chart stays out of the enum");
  const msgs = prompt(desc, rows, "temperature over time", null, { schemaMode: "exact", registry: reg });
  const text = JSON.stringify(msgs);
  assert.ok(text.includes("line_chart") && text.includes("(custom)"), "prompt lists the chart");
});

test("field helpers", () => {
  const { rows } = prepare(openMeteo(6));
  assert.deepEqual(charts.dateFields(rows), ["time"]);
  assert.deepEqual(charts.numericFields(rows), ["temperature_2m", "precipitation_probability", "wind_speed_10m"]);
  assert.deepEqual(charts.numericFields([{ id: 1, v: 2 }, { id: 2, v: 3 }]), ["v", "id"], "id-like keys last");
  const sprint = prepare(structuredClone(SAMPLES["Sprint issue board"])).rows;
  const cats = charts.categoryFields(sprint);
  for (const k of ["status", "priority", "owner", "area"]) assert.ok(cats.includes(k), k);
  assert.ok(!cats.includes("id") && !cats.includes("title"), "unique columns are not categories");
  assert.deepEqual(charts.numericFields(null), []);
  assert.deepEqual(charts.categoryFields(undefined), []);
});

test("niceTicks() and monotonePath()", () => {
  assert.deepEqual(charts.niceTicks(0, 10, 5), [0, 2, 4, 6, 8, 10]);
  assert.deepEqual(charts.niceTicks(0, 6412, 5), [0, 2000, 4000, 6000, 8000]);
  assert.deepEqual(charts.niceTicks(-3.2, 6.1, 5), [-4, -2, 0, 2, 4, 6, 8]);
  const flat = charts.niceTicks(5, 5);
  assert.ok(flat[0] < 5 && flat[flat.length - 1] > 5, "flat data gets a padded domain");
  assert.deepEqual(charts.niceTicks(NaN, 1), [0, 1]);
  const t = charts.niceTicks(0.01, 0.07, 4);
  assert.ok(t.every((v) => String(v).length < 8), `no float noise: ${t}`);

  assert.equal(charts.monotonePath([]), "");
  assert.equal(charts.monotonePath([{ x: 1, y: 2 }]), "M1,2");
  assert.equal(charts.monotonePath([{ x: 0, y: 0 }, { x: 10, y: 5 }]), "M0,0L10,5");
  const d = charts.monotonePath([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 10 }, { x: 30, y: 0 }]);
  assert.match(d, /^M0,0C/);
  assert.equal((d.match(/C/g) || []).length, 3);
  // Monotone: no control point leaves the data's y range.
  const ys = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => Number(m[2]));
  assert.ok(Math.min(...ys) >= 0 && Math.max(...ys) <= 10, `no overshoot: ${ys}`);
});

// ---- the browser suite ------------------------------------------------------------------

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

const MIME = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".html": "text/html" };

function startServer(dir, page) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/__charts_test__.html") {
      res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
      return res.end(page);
    }
    if (url.pathname === "/__open_meteo.json") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(openMeteo()));
    }
    const file = normalize(join(dir, decodeURIComponent(url.pathname)));
    if (!file.startsWith(dir + sep) || !existsSync(file)) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(readFileSync(file));
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(server)));
}

function runChrome(chrome, url, profile) {
  const args = [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--disable-dev-shm-usage",
    `--user-data-dir=${profile}`, "--window-size=1280,900",
    "--virtual-time-budget=60000", "--run-all-compositor-stages-before-draw", "--dump-dom", url,
  ];
  if (process.getuid?.() === 0) args.unshift("--no-sandbox");
  return new Promise((resolveRun, reject) => {
    execFile(chrome, args, { timeout: 90_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && !stdout) reject(new Error(`${err.message}\n${stderr}`));
      else resolveRun(stdout);
    });
  });
}

test("SVG charts in headless Chrome", async (t) => {
  const chrome = findChrome();
  if (!chrome) {
    if (process.env.REQUIRE_CHROME === "1") assert.fail("REQUIRE_CHROME=1 but no Chrome/Chromium was found (set CHROME_BIN)");
    return t.skip("no Chrome/Chromium found (set CHROME_BIN)");
  }
  const server = await startServer(ROOT, PAGE);
  const profile = mkdtempSync(join(tmpdir(), "miniui-charts-chrome-"));
  try {
    const { port } = server.address();
    const html = await runChrome(chrome, `http://127.0.0.1:${port}/__charts_test__.html`, profile);
    const m = html.match(/<pre id="result">([A-Za-z0-9+/=]*)<\/pre>/);
    assert.ok(m && m[1], `the page did not report results; dump starts:\n${html.slice(0, 1500)}`);
    const report = JSON.parse(Buffer.from(m[1], "base64").toString("utf8"));
    assert.ok(!report.fatal, `page crashed: ${report.fatal}`);
    assert.ok(report.results.length >= 50, `only ${report.results.length} checks ran`);
    for (const r of report.results) {
      await t.test(r.name, () => assert.ok(r.ok, r.detail || r.name));
    }
  } finally {
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

// ---- the page under test ------------------------------------------------------------------

const PAGE = String.raw`<!doctype html>
<html><head><meta charset="utf-8"><title>miniui charts test</title>
<link rel="stylesheet" href="/src/components/styles.css">
<style>#stage > div { width: 760px; }</style>
</head><body>
<div id="stage"></div>
<pre id="result"></pre>
<script type="module">
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const end = performance.now() + ms; while (performance.now() < end) { try { if (fn()) return true; } catch {} await sleep(20); } return false; };
const report = (extra = {}) => {
  const json = JSON.stringify({ results, ...extra });
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(json)));
};
const key = (node, k) => node.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const pageErrors = [];
window.addEventListener("error", (e) => pageErrors.push(String(e.message)));

try {
  const core = await import("/src/core/index.js");
  const charts = await import("/src/charts/index.js");
  const C = await import("/src/components/index.js");
  const { SAMPLES } = await import("/demo/samples.js");
  const { renderSpec, registerGenUIElement } = C;

  const registry = charts.registerCharts(core.createRegistry());
  check("registerCharts in the browser", registry.list().join() === "bar_chart,line_chart,distribution", registry.list());

  const XSS = '<img src=x onerror="window.__xss=1"><script>window.__xss=2<\/script>';
  const design = { aesthetic: "tactile_soft", surface: "elevated", density: "comfortable", corners: "rounded", typography: "grotesk", accent_mode: "subtle_tint" };
  const spec = (over) => ({
    layout: "cards", design, summary_strip: false, filter_bar: false, title: "Charts",
    primary: "none", secondary: "none", badge: "none", image: "none", date: "none", metric_field: "none",
    columns: [], sort_by: "none", sort_desc: false, group_by: "none", reason: "test", ...over,
  });
  const stage = document.getElementById("stage");
  const box = () => { const d = document.createElement("div"); stage.appendChild(d); return d; };
  const marksOf = (fig) => [...fig.querySelectorAll(".mui-mark")];
  const tabStops = (fig) => marksOf(fig).filter((m) => m.getAttribute("tabindex") === "0").length;

  function a11y(L, fig, minMarks) {
    check(L + "figure with role=figure", fig && fig.tagName === "FIGURE" && fig.getAttribute("role") === "figure");
    check(L + "aria-label", (fig?.getAttribute("aria-label") || "").length > 10, fig?.getAttribute("aria-label"));
    const svgEl = fig?.querySelector("svg");
    check(L + "svg built in the SVG namespace", svgEl && svgEl.namespaceURI === "http://www.w3.org/2000/svg" && svgEl.querySelector("rect, path")?.namespaceURI === "http://www.w3.org/2000/svg");
    const t = svgEl?.querySelector(":scope > title"), d = svgEl?.querySelector(":scope > desc");
    check(L + "svg <title> + <desc> referenced by aria", t && d && t.textContent && d.textContent.length > 10 && svgEl.getAttribute("aria-labelledby") === t.id && svgEl.getAttribute("aria-describedby") === d.id, d?.textContent);
    const marks = marksOf(fig);
    check(L + "interactive marks", marks.length >= minMarks, marks.length);
    check(L + "every mark has an aria-label and a <title> tooltip", marks.every((m) => m.getAttribute("aria-label") && m.querySelector("title")?.textContent));
    check(L + "roving tabindex: exactly one Tab stop", tabStops(fig) === 1 && marks.every((m) => m.hasAttribute("tabindex")), tabStops(fig));
    const det = fig?.querySelector("details.mui-chart-data");
    check(L + "collapsible data table fallback", det && !det.open && det.querySelector("summary")?.textContent === "View data table" && det.querySelectorAll("tbody tr").length >= 1);
    check(L + "data table headers are scoped", det && det.querySelectorAll('thead th[scope="col"]').length >= 2 && det.querySelector('tbody th[scope="row"]'));
    check(L + "uses design tokens", (fig?.style.background || "").includes("--ds-surface") && (fig?.style.borderRadius || "").includes("--ds-radius"));
  }

  // ---- bar_chart: Amiga matrix ------------------------------------------------------
  {
    const { rows } = core.prepare(structuredClone(SAMPLES["Amiga test matrix"]));
    const into = box();
    const picked = [];
    renderSpec(spec({ layout: "bar_chart", primary: "script", metric_field: "worst_lines" }), rows, into, {
      registry, onSelect: (row, i) => picked.push([row, i]),
    });
    const slot = into.querySelector('.mini-custom-slot[data-component="bar_chart"]');
    const fig = slot?.querySelector("figure.mui-chart");
    check("[bar] renders inside the custom slot", !!fig && fig.dataset.chart === "bar_chart");
    a11y("[bar] ", fig, rows.length);
    const marks = marksOf(fig);
    check("[bar] one bar per row", marks.length === rows.length && fig.querySelectorAll("rect.mui-bar").length === rows.length, marks.length);
    check("[bar] value labels use the metric", marks[0].textContent.includes("557"), marks[0].textContent);
    check("[bar] axis ticks are drawn", fig.querySelectorAll(".mui-chart-axis text").length >= 3);
    const bars = [...fig.querySelectorAll("rect.mui-bar")];
    const longest = bars[rows.findIndex((r) => r.worst_lines === 1004)];
    check("[bar] largest value has the longest bar", bars.every((b) => (fig.dataset.orientation === "horizontal" ? +b.getAttribute("width") <= +longest.getAttribute("width") : +b.getAttribute("height") <= +longest.getAttribute("height"))));
    check("[bar] bars are filled with var(--ds-accent)", bars[0].style.fill.includes("--ds-accent"), bars[0].style.fill);

    marks[2].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    check("[bar] click calls onSelect(row, index)", picked.length === 1 && picked[0][0] === rows[2] && picked[0][1] === 2, JSON.stringify(picked.map((p) => p[1])));
    check("[bar] clicked bar is marked selected", marks[2].classList.contains("is-selected") && marks[2].getAttribute("aria-current") === "true");
    check("[bar] selected bar switches to --ds-accent-2", bars[2].style.fill.includes("--ds-accent-2"), bars[2].style.fill);

    marks[0].focus();
    check("[bar] marks are focusable", document.activeElement === marks[0] || into.contains(document.activeElement));
    check("[bar] focus shows a readout", fig.querySelector(".mui-chart-readout").textContent.includes("worst_lines"));
    key(marks[0], "ArrowRight");
    check("[bar] ArrowRight moves focus to the next bar", document.activeElement === marks[1] && tabStops(fig) === 1);
    key(marks[1], "End");
    check("[bar] End jumps to the last bar", document.activeElement === marks[marks.length - 1]);
    key(document.activeElement, "Enter");
    check("[bar] Enter selects", picked.length === 2 && picked[1][0] === rows[rows.length - 1]);
    key(document.activeElement, "Home");
    key(document.activeElement, " ");
    check("[bar] Space selects", picked.length === 3 && picked[2][0] === rows[0]);

    marks[1].dispatchEvent(new PointerEvent("pointerenter"));
    check("[bar] hover dims the other bars (not the selected one)", bars[3].style.opacity === "0.5" && bars[1].style.opacity === "1" && bars[0].style.opacity === "1", bars.map((b) => b.style.opacity).join("/"));
    marks[1].dispatchEvent(new PointerEvent("pointerleave"));
    check("[bar] pointerleave restores", bars[3].style.opacity !== "0.5");

    // Tokens flow from the render root.
    into.style.setProperty("--ds-accent", "rgb(255, 0, 0)");
    check("[bar] --ds-accent on the root recolours bars", getComputedStyle(bars[3]).fill === "rgb(255, 0, 0)", getComputedStyle(bars[3]).fill);
    into.style.setProperty("--ds-accent-2", "rgb(0, 0, 255)");
    check("[bar] --ds-accent-2 recolours the selected bar", getComputedStyle(bars[0]).fill === "rgb(0, 0, 255)", getComputedStyle(bars[0]).fill);
    into.style.setProperty("--ds-text", "rgb(0, 128, 0)");
    check("[bar] --ds-text reaches the labels", getComputedStyle(fig.querySelector(".mui-mark text")).fill === "rgb(0, 128, 0)", getComputedStyle(fig.querySelector(".mui-mark text")).fill);

    // ResizeObserver redraws at the real pixel width (1:1 text).
    const svgEl = fig.querySelector("svg");
    const settled = await until(() => Math.abs(+svgEl.getAttribute("width") - svgEl.getBoundingClientRect().width) < 10);
    check("[bar] redraws at the container's pixel width", settled, svgEl.getAttribute("width") + " vs " + svgEl.getBoundingClientRect().width);
    check("[bar] redraw keeps the selection", marksOf(fig)[0].getAttribute("aria-current") === "true");

    // Vertical bars for a few short labels.
    const v = box();
    renderSpec(spec({ layout: "bar_chart", primary: "id", metric_field: "points" }), core.prepare(structuredClone(SAMPLES["Sprint issue board"])).rows, v, { registry });
    check("[bar] few short labels draw vertical bars", v.querySelector("figure")?.dataset.orientation === "vertical");

    // No metric: falls back to the first non-id numeric field.
    const fb = box();
    renderSpec(spec({ layout: "bar_chart", primary: "script" }), rows, fb, { registry });
    check("[bar] without metric_field picks the first numeric field", fb.querySelector("svg title")?.textContent.includes("passes"), fb.querySelector("svg title")?.textContent);

    // Nothing numeric: a calm empty state, not a crash.
    const none = box();
    renderSpec(spec({ layout: "bar_chart" }), [{ a: "x" }, { a: "y" }], none, { registry });
    check("[bar] no numeric field: empty state", none.querySelector(".mui-chart-empty")?.textContent.includes("No numeric"));
  }

  // ---- line_chart: Open-Meteo hourly ---------------------------------------------------
  {
    const raw = await (await fetch("/__open_meteo.json")).json();
    const { rows, desc } = core.prepare(raw);
    check("[line] Open-Meteo zips into 48 rows", rows.length === 48 && desc.find((d) => d.key === "time")?.kind === "date");
    check("[line] eligible for this data", registry.availableFor(desc, rows).includes("line_chart"));
    const into = box();
    const picked = [];
    renderSpec(spec({ layout: "line_chart", date: "time", metric_field: "temperature_2m", sort_by: "time", sort_desc: true }), rows, into, {
      registry, onSelect: (row, i) => picked.push([row, i]),
    });
    const fig = into.querySelector('figure.mui-chart[data-chart="line_chart"]');
    a11y("[line] ", fig, 48);
    check("[line] one series: the metric_field", fig?.dataset.series === "temperature_2m", fig?.dataset.series);
    const line = fig.querySelector("path.mui-line");
    check("[line] smooth path (cubic segments)", /^M[\d.]+,[\d.]+C/.test(line?.getAttribute("d") || "") && (line.getAttribute("d").match(/C/g) || []).length === 47);
    check("[line] stroked with var(--ds-accent)", line.style.stroke.includes("--ds-accent"));
    const area = fig.querySelector("path.mui-area");
    const grad = fig.querySelector("linearGradient");
    check("[line] tinted area under the line, filled with a gradient", area && grad && area.getAttribute("fill") === "url(#" + grad.id + ")" && /Z$/.test(area.getAttribute("d")));
    check("[line] gradient stops use --ds-accent", [...grad.querySelectorAll("stop")].every((s) => s.style.stopColor.includes("--ds-accent")));
    const marks = marksOf(fig);
    check("[line] one point per hour", marks.length === 48 && fig.querySelectorAll("circle.mui-dot").length === 48);
    // Sorted by time even though the spec sorted rows newest first.
    const xs = marks.map((m) => +m.querySelector("circle").getAttribute("cx"));
    check("[line] points run left to right in time order", xs.every((x, i) => i === 0 || x > xs[i - 1]));
    check("[line] point tooltip names time and value", marks[0].querySelector("title").textContent.includes("2026-12-21T00:00") && marks[0].querySelector("title").textContent.includes("temperature 2m"), marks[0].querySelector("title").textContent);
    const hottest = rows.reduce((a, r) => (r.temperature_2m > a.temperature_2m ? r : a));
    const hotIdx = [...rows].sort((a, b) => Date.parse(a.time) - Date.parse(b.time)).indexOf(hottest);
    const ys = marks.map((m) => +m.querySelector("circle").getAttribute("cy"));
    check("[line] highest temperature is the highest point", ys[hotIdx] === Math.min(...ys), hotIdx);
    marks[5].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const want = [...rows].sort((a, b) => Date.parse(a.time) - Date.parse(b.time))[5];
    check("[line] clicking a point calls onSelect with its row", picked.length === 1 && picked[0][0] === want && picked[0][1] === rows.indexOf(want), picked[0]?.[1]);
    check("[line] clicked point grows", marks[5].querySelector("circle").getAttribute("r") === "5");
    marks[9].dispatchEvent(new PointerEvent("pointerenter"));
    const cursor = fig.querySelector("line[style*='opacity']") || [...fig.querySelectorAll("line")].find((l) => l.style.opacity === "1");
    check("[line] hover shows a crosshair at the point", cursor && cursor.style.opacity === "1" && Math.abs(+cursor.getAttribute("x1") - xs[9]) < 0.2);
    check("[line] hover readout", fig.querySelector(".mui-chart-readout").textContent.includes("temperature 2m"));
    marks[9].dispatchEvent(new PointerEvent("pointerleave"));
    check("[line] crosshair hides on leave", cursor.style.opacity === "0");
    check("[line] date axis labels", fig.querySelectorAll(".mui-chart-axis text").length >= 6);

    // Two series with a legend when no metric_field is set.
    const two = box();
    renderSpec(spec({ layout: "line_chart", date: "time" }), rows, two, { registry });
    const f2 = two.querySelector("figure");
    check("[line] no metric: two series + legend", f2?.querySelectorAll("path.mui-line").length === 2 && f2.querySelectorAll(".mui-chart-legend li").length === 2, f2?.dataset.series);
    check("[line] second series uses --ds-accent-2", f2.querySelectorAll("path.mui-line")[1].style.stroke.includes("--ds-accent-2"));
  }

  // ---- distribution: Sprint board --------------------------------------------------------
  {
    const { rows } = core.prepare(structuredClone(SAMPLES["Sprint issue board"]));
    const into = box();
    const picked = [];
    const chartEvents = [];
    into.addEventListener("genui:chart-select", (e) => chartEvents.push(e.detail));
    renderSpec(spec({ layout: "distribution", primary: "title", group_by: "status", metric_field: "points" }), rows, into, {
      registry, onSelect: (row, i) => picked.push([row, i]),
    });
    check("[dist] selfGrouping: one chart, no group sections", into.querySelectorAll("figure.mui-chart").length === 1 && !into.querySelector(".mini-group-section"));
    const fig = into.querySelector('figure[data-chart="distribution"]');
    a11y("[dist] ", fig, 3);
    check("[dist] grouped by spec.group_by", fig.dataset.groupBy === "status");
    const marks = marksOf(fig);
    const statuses = new Set(rows.map((r) => r.status));
    check("[dist] one bar per category", marks.length === statuses.size, marks.length);
    check("[dist] most common first", marks[0].getAttribute("aria-label").startsWith("Done: 2 of 6"), marks[0].getAttribute("aria-label"));
    check("[dist] average metric per category", marks[0].getAttribute("aria-label").includes("average points 6.5"), marks[0].getAttribute("aria-label"));
    const counts = [...fig.querySelectorAll("tbody tr")].map((tr) => +tr.children[1].textContent);
    check("[dist] table counts add up to the rows", counts.reduce((a, b) => a + b, 0) === rows.length, counts);
    marks[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    check("[dist] click dispatches genui:chart-select with the group's rows", chartEvents.length === 1 && chartEvents[0].value === "Done" && chartEvents[0].rows.length === 2 && chartEvents[0].field === "status");
    check("[dist] a category is not a record: no onSelect by default", picked.length === 0);

    // Fallbacks: badge, then an auto-detected low-cardinality field.
    const b = box();
    renderSpec(spec({ layout: "distribution", badge: "priority" }), rows, b, { registry });
    check("[dist] falls back to spec.badge", b.querySelector("figure")?.dataset.groupBy === "priority");
    const amiga = core.prepare(structuredClone(SAMPLES["Amiga test matrix"])).rows;
    const a = box();
    renderSpec(spec({ layout: "distribution" }), amiga, a, { registry });
    check("[dist] auto-detects a categorical field", ["script", "machine", "variant", "start"].includes(a.querySelector("figure")?.dataset.groupBy), a.querySelector("figure")?.dataset.groupBy);

    // > 12 categories on a requested group_by: top 11 + Other.
    const many = Array.from({ length: 40 }, (_, i) => ({ name: "n" + i, cat: "c" + (i % 20) }));
    const m = box();
    renderSpec(spec({ layout: "distribution", group_by: "cat" }), many, m, { registry });
    const mm = marksOf(m.querySelector("figure"));
    check("[dist] caps categories with an Other bucket", mm.length === 12 && mm[11].getAttribute("aria-label").startsWith("Other (9)"), mm.length + " " + mm[11]?.getAttribute("aria-label"));
  }

  // ---- XSS: labels, keys and titles are text ---------------------------------------------
  {
    const evil = [
      { [XSS]: 3, name: XSS, kind: "a", when: "2026-12-01" },
      { [XSS]: 7, name: "safe", kind: XSS, when: "2026-12-02" },
      { [XSS]: 5, name: "<svg onload=window.__xss=3>", kind: "a", when: "2026-12-03" },
      { [XSS]: 1, name: "</text><script>window.__xss=4<\/script>", kind: XSS, when: "2026-12-04" },
    ];
    for (const layout of ["bar_chart", "line_chart", "distribution"]) {
      const into = box();
      renderSpec(spec({ layout, primary: "name", metric_field: XSS, date: "when", group_by: "kind", title: XSS }), evil, into, { registry, onSelect: () => {} });
      const fig = into.querySelector("figure.mui-chart");
      const L = "[xss " + layout + "] ";
      check(L + "rendered", !!fig, into.textContent.slice(0, 300));
      if (!fig) continue;
      check(L + "no element parsed from record data", !into.querySelector("img, script, svg svg, b, i, foreignObject, iframe") && !fig.querySelector("[onload], [onerror]"));
      check(L + "payload survives as text", fig.textContent.includes("<img src=x") || fig.querySelector("details").textContent.includes("<img src=x"));
      check(L + "only SVG nodes inside the svg", [...fig.querySelector("svg").querySelectorAll("*")].every((n) => n.namespaceURI === "http://www.w3.org/2000/svg"));
      fig.querySelector("details").open = true;
    }
  }

  // ---- direct ComponentDef use (no renderSpec) -------------------------------------------
  {
    const node = charts.barChart.render({ spec: { primary: "k", metric_field: "v" }, rows: [{ k: "a", v: 1 }, { k: "b", v: 2 }] });
    check("[direct] render(ctx) works with a minimal ctx", node.tagName === "FIGURE" && node.querySelectorAll(".mui-mark").length === 2);
    node.querySelector(".mui-mark").dispatchEvent(new MouseEvent("click"));
    check("[direct] click without ctx.onSelect does not throw", true);
    const neg = charts.barChart.render({ spec: { primary: "k", metric_field: "v" }, rows: [{ k: "a", v: -4 }, { k: "b", v: 6 }] });
    const nb = [...neg.querySelectorAll("rect.mui-bar")];
    check("[direct] negative values grow from the zero line", nb.length === 2 && +nb[0].getAttribute("width") > 0 && +nb[0].getAttribute("x") < +nb[1].getAttribute("x"));
  }

  // ---- <gen-ui> integration: pinned layout + registry --------------------------------------
  {
    registerGenUIElement();
    const g = document.createElement("gen-ui");
    g.setAttribute("layout", "line_chart");
    g.registry = registry;
    g.onSelect = () => {};
    const sel = [];
    g.addEventListener("genui:select", (e) => sel.push(e.detail));
    g.data = await (await fetch("/__open_meteo.json")).json();
    stage.appendChild(g);
    const ok = await until(() => g.shadowRoot?.querySelector('figure.mui-chart[data-chart="line_chart"] path.mui-line'), 5000);
    check("[gen-ui] layout=line_chart draws the chart in the shadow root", ok);
    const fig = g.shadowRoot?.querySelector("figure.mui-chart");
    const accent = fig ? getComputedStyle(fig.querySelector("path.mui-line")).stroke : "";
    check("[gen-ui] --ds-accent resolves inside the shadow root", /^rgb/.test(accent), accent);
    await until(() => g.shadowRoot?.querySelector(".mui-mark"), 3000);
    g.shadowRoot.querySelectorAll(".mui-mark")[3]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    check("[gen-ui] clicking a point emits genui:select", sel.length === 1 && sel[0].row && typeof sel[0].row.temperature_2m === "number", JSON.stringify(sel[0] || null));
    g.remove();
  }

  await sleep(150);
  check("no page errors (incl. ResizeObserver loop warnings)", pageErrors.length === 0, pageErrors.join(" | "));
  check("no script ever ran from record data", window.__xss === undefined, window.__xss);
  report();
} catch (e) {
  report({ fatal: (e && e.stack) || String(e) });
}
</script>
</body></html>`;
