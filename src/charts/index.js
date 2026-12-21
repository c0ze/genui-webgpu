// miniui-gen/charts: an optional, zero-dependency SVG charts pack.
//
//   import { createRegistry } from "miniui-gen/core";
//   import { registerCharts } from "miniui-gen/charts";
//   const registry = registerCharts(createRegistry());   // bar_chart, line_chart, distribution
//
// Three custom MiniUI components built on the registry's ComponentDef contract
// ({ description, when(desc, rows), render(ctx) }). Like every MiniUI component
// they never parse markup: SVG nodes come from document.createElementNS(), HTML
// nodes from ctx.el(), and every record value lands in the DOM through
// textContent or a plain attribute. Colours, fonts and corners are the render
// root's --ds-* design tokens, so a chart follows all six design axes and dark
// mode. Styles are applied through the CSSOM (no <style> element), which keeps
// the pack inside a strict style-src Content-Security-Policy and out of the
// host page's cascade.

const SVG_NS = "http://www.w3.org/2000/svg";
const NONE = "none";

const T = Object.freeze({
  accent: "var(--ds-accent, #4f46e5)",
  accent2: "var(--ds-accent-2, #0ea5e9)",
  text: "var(--ds-text, #111827)",
  muted: "var(--ds-muted, #6b7280)",
  line: "var(--ds-line, #e5e7eb)",
  surface: "var(--ds-surface, #ffffff)",
  surface2: "var(--ds-surface-2, #f3f4f6)",
  radius: "var(--ds-radius, 10px)",
  radiusSm: "var(--ds-radius-sm, 6px)",
  font: "var(--ds-font, system-ui, sans-serif)",
  mono: "var(--ds-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
  pad: "var(--ds-pad, 14px)",
});

const SERIES_COLORS = [T.accent, T.accent2];

// ---- small helpers -------------------------------------------------------------------

let uid = 0;
const nextId = (p) => `mui-chart-${p}-${++uid}`;

function svg(tag, attrs, style) {
  const n = document.createElementNS(SVG_NS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) n.setAttribute(k, String(v));
  if (style) Object.assign(n.style, style);
  return n;
}

function svgText(text, attrs, style) {
  const n = svg("text", attrs, style);
  n.textContent = String(text);
  return n;
}

function fallbackEl(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

const fallbackFmt = (v) =>
  typeof v === "boolean" ? (v ? "yes" : "no")
  : typeof v === "number" ? (Number.isInteger(v) ? v.toLocaleString("en") : Number(v.toFixed(2)).toLocaleString("en"))
  : v === null || v === undefined ? ""
  : typeof v === "object" ? JSON.stringify(v)
  : String(v);

const helpers = (ctx) => ({
  el: typeof ctx?.el === "function" ? ctx.el : fallbackEl,
  fmt: (v) => String((typeof ctx?.fmt === "function" ? ctx.fmt : fallbackFmt)(v) ?? ""),
});

const has = (k) => typeof k === "string" && k !== "" && k !== NONE;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isEmpty = (v) => v === null || v === undefined || v === "";
const DATE_RE = /^\d{4}-\d{2}-\d{2}/;
const isDateStr = (v) => typeof v === "string" && DATE_RE.test(v) && !Number.isNaN(Date.parse(v));
const HAS_TIME = /[T\s]\d{2}:\d{2}/;
// Identifier-like numeric columns make meaningless bars; prefer anything else.
const ID_KEY = /^(id|_id|uuid|key|idx|index|pk)$|(_id|Id|_ID|_key)$/;

const clip = (s, n) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s);
const round1 = (v) => Math.round(v * 10) / 10;
const humanize = (s) => String(s ?? "").replaceAll("_", " ");

let compactFmt = null;
function compact(v) {
  if (!isNum(v)) return "";
  try {
    compactFmt ||= new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
    return compactFmt.format(v);
  } catch {
    return String(round1(v));
  }
}

function keysOf(rows) {
  const keys = new Set();
  for (const r of rows.slice(0, 200)) if (r && typeof r === "object") for (const k of Object.keys(r)) keys.add(k);
  return [...keys];
}

function present(rows, k) {
  const out = [];
  for (const r of rows) { const v = r?.[k]; if (!isEmpty(v)) out.push(v); }
  return out;
}

function shareOf(rows, k, pred) {
  const vals = present(rows, k);
  return vals.length ? vals.filter(pred).length / vals.length : 0;
}

/** Numeric columns of the rows, identifier-like ones last. */
export function numericFields(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const keys = keysOf(list).filter((k) => shareOf(list, k, isNum) >= 0.9);
  return [...keys.filter((k) => !ID_KEY.test(k)), ...keys.filter((k) => ID_KEY.test(k))];
}

/** Columns whose values read as ISO-like dates. */
export function dateFields(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return keysOf(list).filter((k) => shareOf(list, k, isDateStr) >= 0.75);
}

/** Low-cardinality categorical columns: short text or booleans, 2–12 distinct values, not unique per row. */
export function categoryFields(rows, { min = 2, max = 12, maxLength = 48 } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  return keysOf(list).filter((k) => {
    const vals = present(list, k);
    if (vals.length < 2) return false;
    if (!vals.every((v) => typeof v === "boolean" || (typeof v === "string" && v.length <= maxLength && !isDateStr(v)))) return false;
    const distinct = new Set(vals.map(String)).size;
    return distinct >= min && distinct <= max && distinct < vals.length;
  });
}

function pickMetric(spec, rows) {
  const nums = numericFields(rows);
  if (has(spec?.metric_field) && nums.includes(spec.metric_field)) return spec.metric_field;
  return nums[0] || null;
}

function pickLabel(spec, rows, exclude = []) {
  const keys = keysOf(rows);
  if (has(spec?.primary) && keys.includes(spec.primary)) return spec.primary;
  const texty = keys.filter((k) => !exclude.includes(k) && shareOf(rows, k, (v) => typeof v === "string" && v.length <= 80) >= 0.9);
  // A column that names every row beats one that repeats.
  return texty.find((k) => new Set(present(rows, k).map(String)).size === present(rows, k).length) || texty[0] || null;
}

// ---- scales and ticks ---------------------------------------------------------------

function niceStep(span, count) {
  const raw = span / Math.max(1, count);
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

/** Round tick values covering [min, max]. */
export function niceTicks(min, max, count = 5) {
  if (!isNum(min) || !isNum(max)) return [0, 1];
  if (min > max) [min, max] = [max, min];
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad; max += pad;
  }
  const step = niceStep(max - min, count);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const out = [];
  for (let v = lo, i = 0; v <= hi + step / 2 && i < 50; v += step, i++) out.push(Number(v.toFixed(10)));
  return out;
}

const scale = (d0, d1, r0, r1) => (v) => (d1 === d0 ? (r0 + r1) / 2 : r0 + ((v - d0) / (d1 - d0)) * (r1 - r0));

// Monotone cubic interpolation (Fritsch–Carlson): smooth, never overshoots the data.
export function monotonePath(pts) {
  const n = pts.length;
  if (!n) return "";
  const P = (p) => `${round1(p.x)},${round1(p.y)}`;
  if (n === 1) return `M${P(pts[0])}`;
  if (n === 2) return `M${P(pts[0])}L${P(pts[1])}`;
  const dx = [], m = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1].x - pts[i].x;
    m[i] = dx[i] ? (pts[i + 1].y - pts[i].y) / dx[i] : 0;
  }
  const t = new Array(n);
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) t[i] = 0;
    else {
      const w1 = 2 * dx[i] + dx[i - 1], w2 = dx[i] + 2 * dx[i - 1];
      t[i] = (w1 + w2) / (w1 / m[i - 1] + w2 / m[i]);
    }
  }
  let d = `M${P(pts[0])}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${P({ x: pts[i].x + h, y: pts[i].y + t[i] * h })} ${P({ x: pts[i + 1].x - h, y: pts[i + 1].y - t[i + 1] * h })} ${P(pts[i + 1])}`;
  }
  return d;
}

// ---- the shared shell: figure, header, svg, readout, data table, resize ---------------

function shell(ctx, { kind, title, label, description, legend = [], columns, tableRows }) {
  const { el } = helpers(ctx);
  const root = el("figure", "mui-chart");
  root.setAttribute("role", "figure");
  root.setAttribute("aria-label", label);
  root.dataset.chart = kind;
  Object.assign(root.style, {
    margin: "0",
    display: "grid",
    gap: "8px",
    minWidth: "0",
    padding: T.pad,
    background: T.surface,
    color: T.text,
    fontFamily: T.font,
    border: `var(--ds-border-w, 1px) var(--ds-border-style, solid) ${T.line}`,
    borderRadius: T.radius,
    boxShadow: "var(--ds-shadow, none)",
  });

  const head = el("figcaption", "mui-chart-head");
  Object.assign(head.style, { display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "6px 14px", justifyContent: "space-between" });
  const titleEl = el("strong", "mui-chart-title", title);
  Object.assign(titleEl.style, { fontFamily: "var(--ds-hfont, inherit)", fontSize: "14px", fontWeight: "650" });
  head.appendChild(titleEl);
  if (legend.length) {
    const lg = el("ul", "mui-chart-legend");
    lg.setAttribute("aria-label", "Legend");
    Object.assign(lg.style, { display: "flex", gap: "12px", listStyle: "none", margin: "0", padding: "0", fontSize: "12px", color: T.muted });
    for (const item of legend) {
      const li = el("li", null);
      Object.assign(li.style, { display: "inline-flex", alignItems: "center", gap: "6px" });
      const sw = el("span", "mui-chart-swatch");
      sw.setAttribute("aria-hidden", "true");
      Object.assign(sw.style, { width: "10px", height: "10px", borderRadius: "3px", background: item.color, display: "inline-block" });
      li.append(sw, el("span", null, item.label));
      lg.appendChild(li);
    }
    head.appendChild(lg);
  }
  root.appendChild(head);

  const readout = el("p", "mui-chart-readout", " ");
  readout.setAttribute("aria-hidden", "true");
  Object.assign(readout.style, { margin: "0", minHeight: "1.3em", fontSize: "12px", color: T.muted, fontFamily: T.mono, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" });

  const titleId = nextId("t");
  const descId = nextId("d");
  const s = svg("svg", {
    class: "mui-chart-svg",
    role: "group",
    "aria-labelledby": titleId,
    "aria-describedby": descId,
    focusable: "false",
  }, { display: "block", width: "100%", height: "auto", overflow: "visible", fontFamily: T.font, color: T.text });
  root.appendChild(s);
  root.appendChild(readout);

  // Accessible fallback: the same numbers as a plain table.
  const details = el("details", "mui-chart-data");
  Object.assign(details.style, { fontSize: "12px", color: T.muted });
  const summary = el("summary", null, "View data table");
  Object.assign(summary.style, { cursor: "pointer", width: "fit-content" });
  details.appendChild(summary);
  const wrap = el("div", null);
  Object.assign(wrap.style, { overflowX: "auto", marginTop: "8px", maxHeight: "320px", overflowY: "auto" });
  const table = el("table", "mui-chart-table");
  Object.assign(table.style, { borderCollapse: "collapse", width: "100%", fontSize: "12px", color: T.text });
  const caption = el("caption", null, label);
  Object.assign(caption.style, { textAlign: "left", padding: "0 0 6px", color: "inherit" });
  table.appendChild(caption);
  const thead = el("thead", null);
  const htr = el("tr", null);
  for (const c of columns) {
    const th = el("th", null, c);
    th.setAttribute("scope", "col");
    Object.assign(th.style, { textAlign: "left", padding: "4px 8px", borderBottom: `1px solid ${T.line}`, color: T.muted, fontWeight: "600" });
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  table.appendChild(thead);
  const tbody = el("tbody", null);
  for (const cells of tableRows) {
    const tr = el("tr", null);
    cells.forEach((cell, i) => {
      const td = el(i === 0 ? "th" : "td", null, cell);
      if (i === 0) td.setAttribute("scope", "row");
      Object.assign(td.style, { textAlign: i === 0 ? "left" : "right", padding: "3px 8px", borderBottom: `1px solid ${T.line}`, fontWeight: "400", fontFamily: i === 0 ? "inherit" : T.mono });
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  details.appendChild(wrap);
  root.appendChild(details);

  // draw(width) fills the svg; re-run at the real pixel width so text stays 1:1.
  let width = 0;
  let drawFn = null;
  const redraw = (w) => {
    width = Math.max(280, Math.round(w));
    s.replaceChildren();
    const t = svg("title", { id: titleId }); t.textContent = label;
    const d = svg("desc", { id: descId }); d.textContent = description;
    s.append(t, d);
    drawFn(s, width);
  };
  const mount = (fn) => {
    drawFn = fn;
    redraw(640);
    if (typeof ResizeObserver === "function") {
      let seen = false;
      let pending = 0;
      const ro = new ResizeObserver((entries) => {
        if (!root.isConnected) { if (seen) ro.disconnect(); return; }
        seen = true;
        const w = entries[entries.length - 1]?.contentRect?.width || 0;
        if (!(w > 0 && Math.abs(w - width) >= 8)) return;
        // Redraw on the next frame: changing the svg's size inside the
        // observer callback would trip "ResizeObserver loop" errors.
        const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (f) => setTimeout(f, 16);
        if (pending) return;
        pending = raf(() => {
          pending = 0;
          const marks = [...s.querySelectorAll(".mui-mark")];
          const focused = marks.indexOf(s.ownerDocument.activeElement) >= 0
            ? marks.indexOf(s.ownerDocument.activeElement)
            : marks.findIndex((m) => m.getRootNode()?.activeElement === m);
          redraw(s.getBoundingClientRect().width || w);
          if (focused >= 0) {
            const fresh = [...s.querySelectorAll(".mui-mark")];
            fresh.forEach((m, k) => m.setAttribute("tabindex", k === focused ? "0" : "-1"));
            fresh[focused]?.focus?.();
          }
        });
      });
      ro.observe(s);
    }
  };
  return { root, svg: s, readout, mount };
}

// Interactive marks: roving tabindex (one Tab stop, arrows move), hover/focus
// highlight, Enter/Space/click to activate. `paint(mark, state)` styles a mark.
function wireMarks(marks, { readout, paint, afterPaint, onActivate, selectedIndex = -1 }) {
  const state = { hot: -1, focus: -1, selected: selectedIndex };
  const repaint = () => {
    marks.forEach((m, i) => paint(m, {
      hot: state.hot === i,
      focus: state.focus === i,
      selected: state.selected === i,
      dim: state.hot !== -1 && state.hot !== i,
    }));
    afterPaint?.(state);
  };
  const show = (i) => { readout.textContent = i >= 0 ? marks[i].readout : " "; };
  const activate = (i) => {
    state.selected = i;
    repaint();
    onActivate?.(marks[i], i);
  };
  const focusMark = (i) => {
    const j = Math.max(0, Math.min(marks.length - 1, i));
    marks.forEach((m, k) => m.node.setAttribute("tabindex", k === j ? "0" : "-1"));
    marks[j].node.focus?.();
  };
  marks.forEach((m, i) => {
    const n = m.node;
    n.setAttribute("tabindex", i === (state.selected >= 0 ? state.selected : 0) ? "0" : "-1");
    n.style.outline = "none";
    n.style.cursor = onActivate ? "pointer" : "default";
    n.addEventListener("pointerenter", () => { state.hot = i; show(i); repaint(); });
    n.addEventListener("pointerleave", () => { if (state.hot === i) state.hot = -1; show(state.focus); repaint(); });
    n.addEventListener("focus", () => { state.focus = i; show(i); repaint(); });
    n.addEventListener("blur", () => { if (state.focus === i) state.focus = -1; show(state.hot); repaint(); });
    n.addEventListener("click", () => activate(i));
    n.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(i); }
      else if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); focusMark(i + 1); }
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); focusMark(i - 1); }
      else if (e.key === "Home") { e.preventDefault(); focusMark(0); }
      else if (e.key === "End") { e.preventDefault(); focusMark(marks.length - 1); }
    });
  });
  repaint();
  return state;
}

function emptyState(ctx, text) {
  const { el } = helpers(ctx);
  const p = el("p", "mui-chart-empty", text);
  Object.assign(p.style, { margin: "0", padding: T.pad, color: T.muted, fontFamily: T.font });
  return p;
}

function axisLabelStyle(anchor = "end") {
  return { fill: T.muted, fontSize: "11px", fontFamily: T.mono, textAnchor: anchor };
}

// ---- bar_chart ---------------------------------------------------------------------------

function renderBarChart(ctx, opts = {}) {
  const { fmt } = helpers(ctx);
  const spec = ctx.spec || {};
  const all = (ctx.rows || []).filter((r) => r && typeof r === "object");
  const metric = pickMetric(spec, all);
  if (!metric) return emptyState(ctx, "No numeric field to chart.");
  const labelKey = pickLabel(spec, all, [metric]);
  const maxBars = Math.max(2, opts.maxBars || 30);
  const rows = all.filter((r) => isNum(r[metric])).slice(0, maxBars);
  if (!rows.length) return emptyState(ctx, `No numeric values in “${metric}”.`);

  const labels = rows.map((r, i) => (labelKey ? fmt(r[labelKey]).trim() : "") || `#${i + 1}`);
  const values = rows.map((r) => r[metric]);
  const longest = Math.max(...labels.map((l) => l.length));
  const horizontal = opts.orientation === "horizontal" || (opts.orientation !== "vertical" && (rows.length > 10 || longest > 12));
  const shown = rows.length < all.length ? ` (first ${rows.length} of ${all.length})` : "";
  const title = `${humanize(metric)}${labelKey ? ` by ${humanize(labelKey)}` : ""}`;
  const label = `Bar chart: ${title}, ${rows.length} bars${shown}`;
  const lo = Math.min(0, ...values), hi = Math.max(0, ...values);
  const maxI = values.indexOf(Math.max(...values)), minI = values.indexOf(Math.min(...values));
  const description = `${horizontal ? "Horizontal" : "Vertical"} bars of ${metric} per ${labelKey || "row"}. Highest: ${labels[maxI]} (${fmt(values[maxI])}). Lowest: ${labels[minI]} (${fmt(values[minI])}).`;

  const sh = shell(ctx, {
    kind: "bar_chart",
    title,
    label,
    description,
    columns: [labelKey || "row", metric],
    tableRows: rows.map((r, i) => [labels[i], fmt(values[i])]),
  });
  sh.root.dataset.orientation = horizontal ? "horizontal" : "vertical";
  let selected = -1;

  sh.mount((s, W) => {
    const ticks = niceTicks(lo, hi, horizontal ? Math.max(3, Math.floor(W / 120)) : 5);
    const d0 = ticks[0], d1 = ticks[ticks.length - 1];
    const marks = [];
    const grid = svg("g", { class: "mui-chart-grid", "aria-hidden": "true" });
    const axis = svg("g", { class: "mui-chart-axis", "aria-hidden": "true" });
    const layer = svg("g", { class: "mui-chart-marks", role: "list" });
    let H;

    if (horizontal) {
      const labelW = Math.min(Math.round(W * 0.38), Math.max(56, longest * 6.6 + 14));
      const valueW = Math.max(...values.map((v) => fmt(v).length)) * 6.8 + 12;
      const top = 6, rowH = 26, bottom = 22;
      const x0 = labelW, x1 = W - valueW;
      H = top + rows.length * rowH + bottom;
      const x = scale(d0, d1, x0, x1);
      for (const t of ticks) {
        grid.appendChild(svg("line", { x1: round1(x(t)), x2: round1(x(t)), y1: top, y2: H - bottom }, { stroke: T.line, strokeWidth: t === 0 ? "1.25" : "1", strokeDasharray: t === 0 ? "" : "2 3" }));
        axis.appendChild(svgText(compact(t), { x: round1(x(t)), y: H - 6 }, axisLabelStyle("middle")));
      }
      const maxChars = Math.max(4, Math.floor((labelW - 12) / 6.6));
      rows.forEach((row, i) => {
        const v = values[i];
        const yTop = top + i * rowH;
        const xa = x(Math.min(0, v)), xb = x(Math.max(0, v));
        const g = svg("g", { class: "mui-mark", role: "listitem", "aria-label": `${labels[i]}: ${fmt(v)}` });
        const tip = svg("title"); tip.textContent = `${labels[i]}: ${metric} ${fmt(v)}`;
        const hit = svg("rect", { x: 0, y: yTop, width: W, height: rowH, rx: 4 }, { fill: "transparent" });
        const bar = svg("rect", { class: "mui-bar", x: round1(xa), y: yTop + 5, width: round1(Math.max(1.5, xb - xa)), height: rowH - 10, rx: 3 }, { fill: T.accent });
        const lab = svgText(clip(labels[i], maxChars), { x: labelW - 8, y: yTop + rowH / 2 + 4 }, { fill: T.text, fontSize: "12px", textAnchor: "end" });
        const val = svgText(fmt(v), { x: round1(xb + 6), y: yTop + rowH / 2 + 4 }, { fill: T.muted, fontSize: "11px", fontFamily: T.mono });
        g.append(tip, hit, bar, lab, val);
        layer.appendChild(g);
        marks.push({ node: g, row, bar, hit, value: val, readout: `${labels[i]} · ${metric}: ${fmt(v)}` });
      });
    } else {
      const left = Math.max(36, Math.max(...ticks.map((t) => compact(t).length)) * 7 + 12);
      const top = 20, bottom = 34, right = 8;
      H = 280;
      const band = (W - left - right) / rows.length;
      const y = scale(d0, d1, H - bottom, top);
      for (const t of ticks) {
        grid.appendChild(svg("line", { x1: left, x2: W - right, y1: round1(y(t)), y2: round1(y(t)) }, { stroke: T.line, strokeWidth: t === 0 ? "1.25" : "1", strokeDasharray: t === 0 ? "" : "2 3" }));
        axis.appendChild(svgText(compact(t), { x: left - 6, y: round1(y(t)) + 4 }, axisLabelStyle("end")));
      }
      const maxChars = Math.max(3, Math.floor(band / 6.6));
      rows.forEach((row, i) => {
        const v = values[i];
        const bx = left + i * band;
        const pad = Math.min(band * 0.18, 14);
        const ya = y(Math.max(0, v)), yb = y(Math.min(0, v));
        const g = svg("g", { class: "mui-mark", role: "listitem", "aria-label": `${labels[i]}: ${fmt(v)}` });
        const tip = svg("title"); tip.textContent = `${labels[i]}: ${metric} ${fmt(v)}`;
        const hit = svg("rect", { x: round1(bx), y: top - 16, width: round1(band), height: H - bottom - top + 32, rx: 4 }, { fill: "transparent" });
        const bar = svg("rect", { class: "mui-bar", x: round1(bx + pad), y: round1(ya), width: round1(Math.max(2, band - 2 * pad)), height: round1(Math.max(1.5, yb - ya)), rx: 3 }, { fill: T.accent });
        const val = svgText(band >= 34 ? fmt(v) : compact(v), { x: round1(bx + band / 2), y: round1(v >= 0 ? ya - 5 : yb + 13) }, { fill: T.muted, fontSize: "11px", fontFamily: T.mono, textAnchor: "middle" });
        const lab = svgText(clip(labels[i], maxChars), { x: round1(bx + band / 2), y: H - bottom + 16 }, { fill: T.text, fontSize: "11px", textAnchor: "middle" });
        g.append(tip, hit, bar, val, lab);
        layer.appendChild(g);
        marks.push({ node: g, row, bar, hit, value: val, readout: `${labels[i]} · ${metric}: ${fmt(v)}` });
      });
    }

    s.setAttribute("viewBox", `0 0 ${W} ${H}`);
    s.setAttribute("width", String(W));
    s.setAttribute("height", String(H));
    s.append(grid, axis, layer);
    wireMarks(marks, {
      readout: sh.readout,
      selectedIndex: selected,
      paint: (m, { hot, focus, selected: sel, dim }) => {
        m.bar.style.fill = sel ? T.accent2 : T.accent;
        m.bar.style.opacity = dim && !sel ? "0.5" : hot || focus || sel ? "1" : "0.85";
        m.hit.style.fill = hot || focus ? T.surface2 : "transparent";
        m.hit.style.stroke = focus ? T.text : "none";
        m.hit.style.strokeWidth = focus ? "1.5" : "0";
        m.value.style.fill = hot || focus || sel ? T.text : T.muted;
        m.value.style.fontWeight = sel ? "700" : "400";
        m.node.setAttribute("aria-current", sel ? "true" : "false");
      },
      onActivate: (m, i) => { selected = i; ctx.onSelect?.(m.row, m.node); },
    });
  });
  return sh.root;
}

// ---- line_chart ----------------------------------------------------------------------------

function renderLineChart(ctx, opts = {}) {
  const { fmt } = helpers(ctx);
  const spec = ctx.spec || {};
  const all = (ctx.rows || []).filter((r) => r && typeof r === "object");
  const dates = dateFields(all);
  const xKey = has(spec.date) && dates.includes(spec.date) ? spec.date : dates[0] || null;
  const nums = numericFields(all).filter((k) => k !== xKey);
  const series = has(spec.metric_field) && nums.includes(spec.metric_field)
    ? [spec.metric_field]
    : nums.filter((k) => !ID_KEY.test(k)).slice(0, Math.max(1, Math.min(2, opts.maxSeries || 2)));
  if (!series.length) return emptyState(ctx, "No numeric field to chart.");

  const maxPoints = Math.max(3, opts.maxPoints || 500);
  let pts = all
    .map((row, i) => ({ row, i, t: xKey && isDateStr(row[xKey]) ? Date.parse(row[xKey]) : xKey ? NaN : i }))
    .filter((p) => Number.isFinite(p.t) && series.some((k) => isNum(p.row[k])));
  if (xKey) pts.sort((a, b) => a.t - b.t || a.i - b.i);
  pts = pts.slice(0, maxPoints);
  if (pts.length < 2) return emptyState(ctx, "Not enough points to draw a line.");

  const labelKey = xKey ? null : pickLabel(spec, all, series);
  const anyTime = xKey && pts.some((p) => HAS_TIME.test(String(p.row[xKey])));
  const span = pts[pts.length - 1].t - pts[0].t;
  const fmtX = (p, short) => {
    if (!xKey) return labelKey ? fmt(p.row[labelKey]).trim() || `#${p.i + 1}` : `#${p.i + 1}`;
    const d = new Date(p.t);
    try {
      if (!short) return fmt(p.row[xKey]);
      const sameDay = new Date(pts[0].t).toDateString() === new Date(pts[pts.length - 1].t).toDateString();
      if (anyTime && sameDay) return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
      if (anyTime && span < 8 * 864e5) return d.toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
      if (span > 400 * 864e5) return d.toLocaleDateString(undefined, { year: "numeric", month: "short" });
      return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    } catch {
      return String(p.row[xKey]).slice(0, 16);
    }
  };

  const yVals = pts.flatMap((p) => series.map((k) => p.row[k]).filter(isNum));
  const xName = xKey || labelKey || "row";
  const title = `${series.map(humanize).join(" & ")} ${xKey ? "over" : "by"} ${humanize(xName)}`;
  const label = `Line chart: ${title}, ${pts.length} points`;
  const first = series[0];
  const firstVals = pts.map((p) => p.row[first]).filter(isNum);
  const description = `${series.join(" and ")} from ${fmtX(pts[0])} to ${fmtX(pts[pts.length - 1])}. ` +
    `${first}: min ${fmt(Math.min(...firstVals))}, max ${fmt(Math.max(...firstVals))}, last ${fmt(firstVals[firstVals.length - 1])}.`;

  const sh = shell(ctx, {
    kind: "line_chart",
    title,
    label,
    description,
    legend: series.map((k, i) => ({ label: humanize(k), color: SERIES_COLORS[i % SERIES_COLORS.length] })),
    columns: [xName, ...series],
    tableRows: pts.map((p) => [fmtX(p), ...series.map((k) => fmt(p.row[k]))]),
  });
  sh.root.dataset.series = series.join(",");
  let selected = -1;
  const gradId = nextId("g");

  sh.mount((s, W) => {
    const H = 280, top = 14, bottom = 30, right = 14;
    const ticks = niceTicks(Math.min(...yVals), Math.max(...yVals), 5);
    const d0 = ticks[0], d1 = ticks[ticks.length - 1];
    const left = Math.max(36, Math.max(...ticks.map((t) => compact(t).length)) * 7 + 12);
    const x = scale(pts[0].t, pts[pts.length - 1].t, left + 4, W - right - 4);
    const y = scale(d0, d1, H - bottom, top);

    const defs = svg("defs");
    const grad = svg("linearGradient", { id: gradId, x1: 0, y1: 0, x2: 0, y2: 1 });
    grad.append(
      svg("stop", { offset: "0%" }, { stopColor: T.accent, stopOpacity: "0.28" }),
      svg("stop", { offset: "100%" }, { stopColor: T.accent, stopOpacity: "0" }),
    );
    defs.appendChild(grad);

    const grid = svg("g", { class: "mui-chart-grid", "aria-hidden": "true" });
    const axis = svg("g", { class: "mui-chart-axis", "aria-hidden": "true" });
    for (const t of ticks) {
      grid.appendChild(svg("line", { x1: left, x2: W - right, y1: round1(y(t)), y2: round1(y(t)) }, { stroke: T.line, strokeWidth: "1", strokeDasharray: "2 3" }));
      axis.appendChild(svgText(compact(t), { x: left - 6, y: round1(y(t)) + 4 }, axisLabelStyle("end")));
    }
    // Space x labels by their real length so neighbours never collide.
    const probe = [0, Math.floor(pts.length / 2), pts.length - 1].map((i) => clip(fmtX(pts[i], true), 18).length);
    const gap = Math.max(...probe) * 6.8 * 1.5 + 16; // edge labels are anchored at their ends
    const nTicks = Math.max(2, Math.min(pts.length, Math.floor((W - left - right) / gap) + 1));
    const used = new Set();
    for (let k = 0; k < nTicks; k++) {
      const idx = Math.round((k * (pts.length - 1)) / (nTicks - 1));
      if (used.has(idx)) continue;
      used.add(idx);
      const px = x(pts[idx].t);
      const anchor = k === 0 ? "start" : k === nTicks - 1 ? "end" : "middle";
      axis.appendChild(svg("line", { x1: round1(px), x2: round1(px), y1: H - bottom, y2: H - bottom + 4 }, { stroke: T.line }));
      axis.appendChild(svgText(clip(fmtX(pts[idx], true), 18), { x: round1(px), y: H - 8 }, axisLabelStyle(anchor)));
    }
    axis.appendChild(svg("line", { x1: left, x2: W - right, y1: H - bottom, y2: H - bottom }, { stroke: T.line }));

    const lines = svg("g", { class: "mui-chart-lines", "aria-hidden": "true" });
    series.forEach((k, si) => {
      const sp = pts.filter((p) => isNum(p.row[k])).map((p) => ({ x: x(p.t), y: y(p.row[k]) }));
      if (!sp.length) return;
      const d = monotonePath(sp);
      if (si === 0 && sp.length > 1) {
        const base = round1(H - bottom);
        lines.appendChild(svg("path", { class: "mui-area", d: `${d}L${round1(sp[sp.length - 1].x)},${base}L${round1(sp[0].x)},${base}Z`, fill: `url(#${gradId})` }, { stroke: "none" }));
      }
      lines.appendChild(svg("path", { class: "mui-line", d, fill: "none" }, {
        stroke: SERIES_COLORS[si % SERIES_COLORS.length],
        strokeWidth: "2.25",
        strokeLinejoin: "round",
        strokeLinecap: "round",
      }));
    });

    // One mark per row (all series at that x): a hit column, a dot per series.
    const layer = svg("g", { class: "mui-chart-marks", role: "list" });
    const cursor = svg("line", { y1: top, y2: H - bottom }, { stroke: T.muted, strokeWidth: "1", strokeDasharray: "3 3", opacity: "0", pointerEvents: "none" });
    const colW = (W - left - right) / pts.length;
    const showDots = pts.length <= 120;
    const marks = pts.map((p) => {
      const px = x(p.t);
      const parts = series.filter((k) => isNum(p.row[k])).map((k) => `${humanize(k)} ${fmt(p.row[k])}`);
      const text = `${fmtX(p)}: ${parts.join(", ")}`;
      const g = svg("g", { class: "mui-mark", role: "listitem", "aria-label": text });
      const tip = svg("title"); tip.textContent = text;
      const hit = svg("rect", { x: round1(px - Math.max(colW, 6) / 2), y: top, width: round1(Math.max(colW, 6)), height: H - bottom - top }, { fill: "transparent" });
      g.append(tip, hit);
      const dots = [];
      series.forEach((k, si) => {
        if (!isNum(p.row[k])) return;
        const c = svg("circle", { class: "mui-dot", cx: round1(px), cy: round1(y(p.row[k])), r: showDots ? 3 : 0 }, {
          fill: T.surface,
          stroke: SERIES_COLORS[si % SERIES_COLORS.length],
          strokeWidth: "2",
        });
        g.appendChild(c);
        dots.push(c);
      });
      layer.appendChild(g);
      return { node: g, row: p.row, dots, x: px, readout: text };
    });

    s.setAttribute("viewBox", `0 0 ${W} ${H}`);
    s.setAttribute("width", String(W));
    s.setAttribute("height", String(H));
    s.append(defs, grid, axis, lines, cursor, layer);
    wireMarks(marks, {
      readout: sh.readout,
      selectedIndex: selected,
      paint: (m, { hot, focus, selected: sel }) => {
        const on = hot || focus || sel;
        for (const c of m.dots) {
          c.setAttribute("r", on ? "5" : showDots ? "3" : "0");
          c.style.fill = sel ? c.style.stroke : T.surface;
        }
        m.node.setAttribute("aria-current", sel ? "true" : "false");
      },
      afterPaint: ({ hot, focus }) => {
        const i = hot >= 0 ? hot : focus;
        cursor.style.opacity = i >= 0 ? "1" : "0";
        if (i >= 0) {
          cursor.setAttribute("x1", String(round1(marks[i].x)));
          cursor.setAttribute("x2", String(round1(marks[i].x)));
        }
      },
      onActivate: (m, i) => { selected = i; ctx.onSelect?.(m.row, m.node); },
    });
  });
  return sh.root;
}

// ---- distribution ----------------------------------------------------------------------------

function pickCategory(spec, rows) {
  const cats = categoryFields(rows);
  for (const k of [spec?.group_by, spec?.badge]) if (has(k) && cats.includes(k)) return k;
  // A grouping the model asked for but with too many values still works: top 12 + "Other".
  const loose = categoryFields(rows, { max: Infinity, maxLength: 200 });
  for (const k of [spec?.group_by, spec?.badge]) if (has(k) && loose.includes(k)) return k;
  return cats[0] || null;
}

function renderDistribution(ctx, opts = {}) {
  const { fmt } = helpers(ctx);
  const spec = ctx.spec || {};
  const all = (ctx.rows || []).filter((r) => r && typeof r === "object");
  const key = pickCategory(spec, all);
  if (!key) return emptyState(ctx, "No categorical field with 2–12 values to count.");
  const metric = has(spec.metric_field) && numericFields(all).includes(spec.metric_field) ? spec.metric_field : null;
  const maxGroups = Math.max(2, opts.maxGroups || 12);

  const groups = new Map();
  for (const row of all) {
    const v = row[key];
    const name = isEmpty(v) ? "(empty)" : fmt(v).trim() || "(empty)";
    let g = groups.get(name);
    if (!g) groups.set(name, (g = { name, rows: [], sum: 0, n: 0 }));
    g.rows.push(row);
    if (metric && isNum(row[metric])) { g.sum += row[metric]; g.n++; }
  }
  let list = [...groups.values()].sort((a, b) => b.rows.length - a.rows.length);
  if (list.length > maxGroups) {
    const rest = list.slice(maxGroups - 1);
    const other = { name: `Other (${rest.length})`, rows: rest.flatMap((g) => g.rows), sum: rest.reduce((a, g) => a + g.sum, 0), n: rest.reduce((a, g) => a + g.n, 0) };
    list = [...list.slice(0, maxGroups - 1), other];
  }
  const avg = (g) => (g.n ? g.sum / g.n : null);
  const total = all.length;
  const title = `${humanize(key)} distribution${metric ? ` · avg ${humanize(metric)}` : ""}`;
  const label = `Distribution chart: count of records per ${key}${metric ? ` with average ${metric}` : ""}, ${list.length} groups`;
  const description = `Most common ${key}: ${list[0].name} (${list[0].rows.length} of ${total}).` +
    (list.length > 1 ? ` Least common: ${list[list.length - 1].name} (${list[list.length - 1].rows.length}).` : "");

  const sh = shell(ctx, {
    kind: "distribution",
    title,
    label,
    description,
    columns: [key, "count", "share", ...(metric ? [`avg ${metric}`] : [])],
    tableRows: list.map((g) => [g.name, String(g.rows.length), `${Math.round((g.rows.length / total) * 100)}%`, ...(metric ? [avg(g) === null ? "" : fmt(avg(g))] : [])]),
  });
  sh.root.dataset.groupBy = key;
  let selected = -1;

  sh.mount((s, W) => {
    const longest = Math.max(...list.map((g) => g.name.length));
    const labelW = Math.min(Math.round(W * 0.36), Math.max(56, longest * 6.6 + 14));
    const tail = (g) => `${g.rows.length} · ${Math.round((g.rows.length / total) * 100)}%${metric && avg(g) !== null ? ` · avg ${fmt(avg(g))}` : ""}`;
    const valueW = Math.max(...list.map((g) => tail(g).length)) * 6.6 + 12;
    const top = 6, rowH = 28, bottom = 22;
    const H = top + list.length * rowH + bottom;
    const maxCount = Math.max(...list.map((g) => g.rows.length));
    const ticks = niceTicks(0, maxCount, Math.max(2, Math.min(maxCount, Math.floor(W / 120)))).filter((t) => Number.isInteger(t) || maxCount < 4);
    const x = scale(0, ticks[ticks.length - 1], labelW, W - valueW);

    const grid = svg("g", { class: "mui-chart-grid", "aria-hidden": "true" });
    const axis = svg("g", { class: "mui-chart-axis", "aria-hidden": "true" });
    for (const t of ticks) {
      grid.appendChild(svg("line", { x1: round1(x(t)), x2: round1(x(t)), y1: top, y2: H - bottom }, { stroke: T.line, strokeWidth: t === 0 ? "1.25" : "1", strokeDasharray: t === 0 ? "" : "2 3" }));
      axis.appendChild(svgText(compact(t), { x: round1(x(t)), y: H - 6 }, axisLabelStyle("middle")));
    }
    const maxChars = Math.max(4, Math.floor((labelW - 12) / 6.6));
    const layer = svg("g", { class: "mui-chart-marks", role: "list" });
    const marks = list.map((g, i) => {
      const yTop = top + i * rowH;
      const text = `${g.name}: ${g.rows.length} of ${total}${metric && avg(g) !== null ? `, average ${metric} ${fmt(avg(g))}` : ""}`;
      const node = svg("g", { class: "mui-mark", role: "listitem", "aria-label": text });
      const tip = svg("title"); tip.textContent = text;
      const hit = svg("rect", { x: 0, y: yTop, width: W, height: rowH, rx: 4 }, { fill: "transparent" });
      const track = svg("rect", { x: labelW, y: yTop + 6, width: round1(Math.max(0, W - valueW - labelW)), height: rowH - 12, rx: 3 }, { fill: T.surface2 });
      const bar = svg("rect", { class: "mui-bar", x: labelW, y: yTop + 6, width: round1(Math.max(2, x(g.rows.length) - labelW)), height: rowH - 12, rx: 3 }, { fill: T.accent });
      const lab = svgText(clip(g.name, maxChars), { x: labelW - 8, y: yTop + rowH / 2 + 4 }, { fill: T.text, fontSize: "12px", textAnchor: "end" });
      const val = svgText(tail(g), { x: round1(W - valueW + 6), y: yTop + rowH / 2 + 4 }, { fill: T.muted, fontSize: "11px", fontFamily: T.mono });
      node.append(tip, hit, track, bar, lab, val);
      layer.appendChild(node);
      return { node, group: g, bar, hit, value: val, readout: text };
    });

    s.setAttribute("viewBox", `0 0 ${W} ${H}`);
    s.setAttribute("width", String(W));
    s.setAttribute("height", String(H));
    s.append(grid, axis, layer);
    wireMarks(marks, {
      readout: sh.readout,
      selectedIndex: selected,
      paint: (m, { hot, focus, selected: sel, dim }) => {
        m.bar.style.fill = sel ? T.accent2 : T.accent;
        m.bar.style.opacity = dim && !sel ? "0.5" : hot || focus || sel ? "1" : "0.85";
        m.hit.style.fill = hot || focus ? T.surface2 : "transparent";
        m.hit.style.stroke = focus || sel ? T.text : "none";
        m.hit.style.strokeWidth = focus ? "1.5" : sel ? "1" : "0";
        m.value.style.fill = hot || focus || sel ? T.text : T.muted;
        m.node.setAttribute("aria-current", sel ? "true" : "false");
      },
      // A category is not a record: report the group's first row, and the
      // whole group on the chart's own event for hosts that want to filter.
      onActivate: (m, i) => {
        selected = i;
        sh.root.dispatchEvent(new CustomEvent("genui:chart-select", {
          bubbles: true,
          composed: true,
          detail: { chart: "distribution", field: key, value: m.group.name, rows: m.group.rows.slice() },
        }));
        if (opts.selectFirstRow && m.group.rows[0]) ctx.onSelect?.(m.group.rows[0], m.node);
      },
    });
  });
  return sh.root;
}

// ---- eligibility (desc-based, rows when the engine passes them) --------------------------------

const rowCount = (desc, rows) => (Array.isArray(rows) ? rows.length : Math.max(0, ...(desc || []).map((d) => d?.filled || 0)));
const numericDesc = (desc) => (desc || []).filter((d) => d && d.kind === "number");
const lowCardinality = (d) => d && (d.kind === "short text" || d.kind === "boolean") && d.distinct >= 2 && d.distinct <= 12 && d.distinct < d.filled;

export const barChart = Object.freeze({
  description: "SVG bar chart comparing one numeric metric_field across records labelled by primary; best for ranking or comparing up to ~30 items",
  when: (desc, rows) => rowCount(desc, rows) >= 2 && numericDesc(desc).length >= 1,
  render: (ctx) => renderBarChart(ctx),
});

export const lineChart = Object.freeze({
  description: "SVG line + area chart of numeric metric_field over the date field (time series, hourly or daily readings, trends)",
  when: (desc, rows) => rowCount(desc, rows) >= 3
    && (desc || []).some((d) => d && d.kind === "date")
    && numericDesc(desc).length >= 1,
  render: (ctx) => renderLineChart(ctx),
});

export const distributionChart = Object.freeze({
  description: "SVG frequency chart counting records per category of group_by or badge (2–12 values), with the average metric_field per category",
  when: (desc) => (desc || []).some(lowCardinality),
  render: (ctx) => renderDistribution(ctx),
  selfGrouping: true,
});

export const CHART_COMPONENTS = Object.freeze({
  bar_chart: barChart,
  line_chart: lineChart,
  distribution: distributionChart,
});

export const CHART_NAMES = Object.freeze(Object.keys(CHART_COMPONENTS));

/**
 * Register the chart components on a registry from createRegistry().
 * opts.only: subset of names; opts.override: replace existing entries;
 * opts.bar / opts.line / opts.distribution: per-chart render options.
 */
export function registerCharts(registry, opts = {}) {
  if (!registry || typeof registry.register !== "function") {
    throw new TypeError("registerCharts(registry): pass a registry from createRegistry()");
  }
  const only = Array.isArray(opts.only) ? opts.only : CHART_NAMES;
  const custom = {
    bar_chart: opts.bar ? { ...barChart, render: (ctx) => renderBarChart(ctx, opts.bar) } : barChart,
    line_chart: opts.line ? { ...lineChart, render: (ctx) => renderLineChart(ctx, opts.line) } : lineChart,
    distribution: opts.distribution ? { ...distributionChart, render: (ctx) => renderDistribution(ctx, opts.distribution) } : distributionChart,
  };
  for (const name of CHART_NAMES) {
    if (!only.includes(name)) continue;
    if (!opts.override && typeof registry.has === "function" && registry.has(name)) continue;
    registry.register(name, custom[name], opts.override ? { override: true } : undefined);
  }
  return registry;
}

export default registerCharts;
