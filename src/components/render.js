// Spec + rows + policy -> interactive MiniUI DOM.
//
// Safety invariant: every record value, title, badge and label reaches the DOM
// through textContent (the `el()` helper) or a DOM property; no HTML string is
// ever parsed. Image sources must pass isImage() (http(s) image URLs or
// data:image). Custom components from a registry receive the same helpers.
import { AESTHETICS, DEFAULT_DESIGN, LAYOUTS, NONE, isImage, rowLinks, sanitizeToken } from "../core/index.js";

// The same bindings core exports, so a barrel re-exporting both never sees two NONEs.
export { NONE, LAYOUTS, AESTHETICS as STYLES };

const DESIGN_AXES = [
  ["aesthetic", "aesthetic"],
  ["surface", "surface"],
  ["density", "density"],
  ["corners", "corners"],
  ["typography", "typography"],
  ["accent_mode", "accentMode"],
];
const POLICY_TOKENS = ["--ds-accent", "--ds-bg", "--ds-border-w", "--ds-blur", "--ds-eyebrow-transform", "--ds-zebra"];
// Every --ds-* property renderSpec() set on a root, so the next render can
// remove all of them (custom tokens included) before applying its own.
const appliedTokens = new WeakMap();
let tabsUid = 0;
const BUILTIN_SELF_GROUPING = new Set(["tabs", "kanban", "split_panel", "carousel"]);

// ---- small helpers -----------------------------------------------------------

export function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

function button(cls, text) {
  const b = el("button", cls, text);
  b.type = "button";
  return b;
}

const val = (row, k) => (k && k !== NONE ? row?.[k] : undefined);
// Required primary key lookup: a dataset field literally named "none" is valid as primary.
const primaryVal = (row, k) => (k && row && Object.prototype.hasOwnProperty.call(row, k) ? row[k] : undefined);
export const fmt = (v) =>
  typeof v === "boolean" ? (v ? "yes" : "no")
  : typeof v === "number" ? (Number.isInteger(v) ? v.toLocaleString("en") : Number(v.toFixed(2)).toLocaleString("en"))
  : v === null || v === undefined ? ""
  : typeof v === "object" ? JSON.stringify(v)
  : v;
const cmp = (a, b) => (a == null) - (b == null) || (a > b ? 1 : a < b ? -1 : 0);
const humanize = (s) => String(s ?? "").replaceAll("_", " ");

// Map.groupBy is recent; keep insertion order the same way it does.
function groupBy(rows, keyFn) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  }
  return [...m];
}

function img(src, alt, cls = "") {
  if (!isImage(src)) return null;
  const i = el("img", cls);
  i.src = src;
  i.alt = alt == null ? "" : String(alt);
  i.loading = "lazy";
  i.decoding = "async";
  i.referrerPolicy = "no-referrer";
  i.addEventListener("error", () => i.remove());
  return i;
}

function metricExtent(rows, field) {
  if (!field || field === NONE) return null;
  const nums = rows.map((r) => r[field]).filter((v) => typeof v === "number" && Number.isFinite(v));
  if (!nums.length) return null;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  return { min, max, span: max - min || max || 1 };
}

function meterPct(value, extent, floor) {
  const pct = extent.min >= 0 && extent.max > 0
    ? (value / extent.max) * 100
    : ((value - extent.min) / extent.span) * 100;
  return Math.max(floor, Math.min(100, pct));
}

function meterBar(label, value, extent) {
  if (typeof value !== "number" || !Number.isFinite(value) || !extent) return null;
  const wrap = el("div", "mini-meter");
  const top = el("div", "mini-meter-head");
  top.appendChild(el("span", "mini-eyebrow", label));
  top.appendChild(el("strong", "mini-num", fmt(value)));
  wrap.appendChild(top);
  const track = el("div", "mini-meter-track");
  const fill = el("div", "mini-meter-fill");
  fill.style.width = `${meterPct(value, extent, 3).toFixed(1)}%`;
  track.appendChild(fill);
  wrap.appendChild(track);
  return wrap;
}

function urlSlug(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length >= 2) return parts.slice(-2).join("/");
    if (parts.length === 1) return parts[0];
    return u.host;
  } catch {
    return String(rawUrl || "");
  }
}

function xrefButton(link, row, c, opts = {}) {
  const { text, compact = false, cls = "mini-xref" } = opts;
  let label = text;
  if (label == null) {
    if (link.type === "list") {
      label = `${link.urls.length} ${link.label || "linked"}`;
    } else if (link.relation && link.label && !/^https?:\/\//i.test(link.label)) {
      label = compact && link.relation !== "open" ? `${link.relation}: ${link.label}` : link.label;
    } else {
      label = compact ? (link.label || urlSlug(link.url)) : urlSlug(link.url);
    }
  }
  const b = button(cls);
  b.dataset.xrefField = String(link.field);
  b.dataset.xrefType = String(link.type);
  b.title = link.type === "list"
    ? `Open ${link.urls.length} linked ${link.label || "records"}`
    : `Open ${link.url}`;
  b.appendChild(el("span", "mini-xref-label", label));
  const arrow = el("span", "mini-xref-arrow", link.type === "list" ? "→" : "↗");
  arrow.setAttribute("aria-hidden", "true");
  b.appendChild(arrow);
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    e.preventDefault();
    const idx = c.indexOf(row);
    const rowLabel = String(fmt(primaryVal(row, c.spec.primary)) || "").trim();
    c.onNavigate?.({
      field: link.field,
      label: link.label || link.field,
      type: link.type,
      url: link.type === "single" ? link.url : link.urls[0],
      urls: link.type === "list" ? link.urls.slice() : [link.url],
      ...(link.items ? { items: link.items.slice() } : {}),
      ...(link.relation ? { relation: link.relation } : {}),
      row,
      rowLabel,
      index: idx,
    });
  });
  b.addEventListener("keydown", (e) => e.stopPropagation());
  return b;
}

function xrefStrip(row, c, shownFields = []) {
  if (!c?.onNavigate) return null;
  const links = rowLinks(row);
  if (!links) return null;
  const skip = shownFields instanceof Set ? shownFields : new Set(shownFields);
  const entries = Object.values(links).filter((link) => !skip.has(link.field) && !link.selfLink && !link.pairedWith);
  if (!entries.length) return null;
  const strip = el("div", "mini-xref-strip");
  strip.setAttribute("role", "group");
  strip.setAttribute("aria-label", "Linked records");
  for (const link of entries.slice(0, 6)) {
    strip.appendChild(xrefButton(link, row, c, { compact: true }));
  }
  return strip;
}

function metaGrid(spec, row, c, exclude = [], shown = null) {
  const skip = new Set([spec.primary, spec.secondary, spec.badge, spec.image, spec.date, spec.metric_field, ...exclude]);
  const cols = (spec.columns || []).filter((k) => !skip.has(k) && row[k] !== null && row[k] !== undefined && row[k] !== "");
  if (!cols.length) return null;
  const links = c?.onNavigate ? rowLinks(row) : null;
  const dl = el("dl", "mini-meta");
  for (const k of cols) {
    dl.appendChild(el("dt", "mini-eyebrow", k));
    const dd = el("dd", typeof row[k] === "number" ? "mini-num" : null);
    const link = links?.[k];
    if (link) {
      const text = link.type === "list"
        ? `${link.urls.length} ${link.label || k}`
        : link.relation ? link.label : urlSlug(link.url);
      dd.appendChild(xrefButton(link, row, c, { text }));
    } else {
      dd.textContent = fmt(row[k]);
    }
    dl.appendChild(dd);
    shown?.add(k);
  }
  return dl;
}

function inspectorList(row, c, skipKeys = []) {
  const skip = new Set(skipKeys);
  const links = c?.onNavigate ? rowLinks(row) : null;
  const dl = el("dl", "mini-meta mini-meta-inspector");
  const seen = new Set();
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined || v === "" || skip.has(k)) continue;
    seen.add(k);
    dl.appendChild(el("dt", "mini-eyebrow", k));
    const dd = el("dd", typeof v === "number" ? "mini-num" : null);
    const link = links?.[k];
    if (link) {
      const text = link.type === "list"
        ? `${link.urls.length} ${link.label || k}`
        : link.relation ? link.label : urlSlug(link.url);
      dd.appendChild(xrefButton(link, row, c, { text }));
    } else {
      dd.textContent = fmt(v);
    }
    dl.appendChild(dd);
  }
  // Include non-enumerable HAL _links entries (e.g. TVmaze previousepisode).
  if (links) {
    for (const [k, link] of Object.entries(links)) {
      if (seen.has(k) || skip.has(k) || link.selfLink || link.pairedWith) continue;
      dl.appendChild(el("dt", "mini-eyebrow", link.relation || k));
      const dd = el("dd");
      dd.appendChild(xrefButton(link, row, c, { text: link.label || urlSlug(link.url) }));
      dl.appendChild(dd);
    }
  }
  return dl.childElementCount ? dl : null;
}

function statePanel(cls, title, detail) {
  const box = el("div", `${cls} mini-panel`);
  box.setAttribute("role", cls === "mini-error" ? "alert" : "status");
  box.appendChild(el("strong", "mini-state-title", title));
  if (detail) box.appendChild(el("p", "mini-state-detail", detail));
  return box;
}

// ---- interaction context -----------------------------------------------------
// One per renderSpec() call. Holds the callbacks, the row -> original index map
// and the current selection, which survives filter/sort redraws.

function makeContext(spec, rows, into, opts) {
  const index = new Map();
  rows.forEach((r, i) => { if (r && typeof r === "object" && !index.has(r)) index.set(r, i); });
  const actions = Array.isArray(opts.actions) ? opts.actions.filter((a) => a && a.id != null) : [];
  return {
    spec,
    into,
    actions,
    onSelect: typeof opts.onSelect === "function" ? opts.onSelect : null,
    onAction: typeof opts.onAction === "function" ? opts.onAction : null,
    onNavigate: typeof opts.onNavigate === "function" ? opts.onNavigate : null,
    selected: opts.selected && index.has(opts.selected) ? opts.selected : null,
    indexOf: (row) => (index.has(row) ? index.get(row) : -1),
  };
}

function actionBar(row, c) {
  if (!c.actions.length) return null;
  const idx = c.indexOf(row);
  const bar = el("div", "mini-actions");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Row actions");
  for (const action of c.actions) {
    let show = true;
    if (typeof action.when === "function") {
      try { show = !!action.when(row, idx); } catch { show = false; }
    }
    if (!show) continue;
    const b = button("mini-action-btn", action.label ?? action.id);
    b.dataset.action = String(action.id);
    if (action.variant) b.dataset.variant = String(action.variant);
    if (action.title) b.title = String(action.title);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      action.onClick?.(row, idx);
      c.onAction?.({ action: action.id, row, index: idx });
    });
    // Keep Enter/Space on the button from reaching a selectable parent.
    b.addEventListener("keydown", (e) => e.stopPropagation());
    bar.appendChild(b);
  }
  return bar.childElementCount ? bar : null;
}

function markSelected(node, c) {
  for (const prev of c.into.querySelectorAll(".is-selected")) {
    if (prev !== node) {
      prev.classList.remove("is-selected");
      if (prev.hasAttribute("aria-selected")) prev.setAttribute("aria-selected", "false");
    }
  }
  if (node) {
    node.classList.add("is-selected");
    if (node.hasAttribute("aria-selected")) node.setAttribute("aria-selected", "true");
  }
}

function select(row, node, c) {
  c.selected = row;
  markSelected(node, c);
  c.onSelect?.(row, c.indexOf(row));
}

// Make a whole panel/row clickable for selection (only when onSelect is given).
function selectable(node, row, c, { keyboard = true } = {}) {
  if (!c.onSelect) return node;
  node.classList.add("mini-selectable");
  if (c.selected === row) node.classList.add("is-selected");
  if (keyboard && node.tabIndex < 0) node.tabIndex = 0;
  node.addEventListener("click", (e) => {
    // Let real controls inside the panel (buttons, links, inputs) do their own thing.
    const ctl = e.target instanceof Element ? e.target.closest("button, a, input, select, textarea, summary") : null;
    if (ctl && ctl !== node && node.contains(ctl)) return;
    select(row, node, c);
  });
  if (keyboard) {
    node.addEventListener("keydown", (e) => {
      if (e.target !== node) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(row, node, c); }
    });
  }
  return node;
}

// ---- shared panel card ---------------------------------------------------------

function panelCard(spec, row, extent, c, opts = {}) {
  const { cls = "mini-panel", showImage = true, compact = false } = opts;
  const box = el("article", cls);
  const im = showImage && spec.image !== NONE ? img(val(row, spec.image), primaryVal(row, spec.primary), "mini-media") : null;
  if (im) {
    const mediaWrap = el("div", "mini-media-wrap");
    mediaWrap.appendChild(im);
    box.appendChild(mediaWrap);
  }

  const head = el("header", "mini-panel-head");
  const titleWrap = el("div", "mini-panel-title-wrap");
  const dt = val(row, spec.date);
  if (dt !== undefined && dt !== null && !opts.hideDate) {
    titleWrap.appendChild(el("span", "mini-eyebrow mini-date-tag", fmt(dt)));
  }
  const shown = new Set();
  const links = c.onNavigate ? rowLinks(row) : null;
  const primaryLink = links?.[spec.primary];
  const titleText = fmt(primaryVal(row, spec.primary)) || "Untitled";
  if (primaryLink) {
    titleWrap.appendChild(xrefButton(primaryLink, row, c, { text: titleText, cls: "mini-panel-title mini-xref-title" }));
    shown.add(spec.primary);
  } else {
    titleWrap.appendChild(el("strong", "mini-panel-title", titleText));
  }
  head.appendChild(titleWrap);
  const badge = val(row, spec.badge);
  if (badge !== undefined && badge !== null) head.appendChild(el("span", "mini-badge", fmt(badge)));
  box.appendChild(head);

  const body = el("div", "mini-panel-body");
  const second = val(row, spec.secondary);
  if (second != null && spec.secondary !== spec.primary) {
    body.appendChild(el("p", compact ? "mini-copy mini-copy-clamp" : "mini-copy", fmt(second)));
  }
  const meter = meterBar(spec.metric_field, val(row, spec.metric_field), extent);
  if (meter) body.appendChild(meter);
  const meta = metaGrid(spec, row, c, [], shown);
  if (meta) body.appendChild(meta);
  const xrefs = xrefStrip(row, c, shown);
  if (xrefs) body.appendChild(xrefs);
  if (body.childElementCount) box.appendChild(body);

  const actions = actionBar(row, c);
  if (actions) box.appendChild(actions);
  return selectable(box, row, c);
}

// ---- Companion chrome: KPI summary strip -----------------------------------

function renderSummaryStrip(spec, allRows, filteredRows) {
  const strip = el("div", "mini-kpi-strip");
  const kpis = [];

  kpis.push({
    label: filteredRows.length === allRows.length ? "Total Records" : "Matching Records",
    value: filteredRows.length === allRows.length ? fmt(allRows.length) : `${fmt(filteredRows.length)} / ${fmt(allRows.length)}`,
    sub: humanize(spec.layout),
  });

  // Up to 2 numeric columns (metric_field first) for live aggregates.
  const numKeys = [];
  const candidates = [spec.metric_field, ...(spec.columns || [])].filter((k) => k && k !== NONE);
  for (const k of candidates) {
    if (numKeys.includes(k)) continue;
    const vals = filteredRows.map((r) => r[k]).filter((v) => typeof v === "number" && Number.isFinite(v));
    if (vals.length && vals.length >= filteredRows.length * 0.5) {
      numKeys.push(k);
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      kpis.push({ label: `Avg ${k}`, value: fmt(avg), sub: `range ${fmt(Math.min(...vals))} – ${fmt(Math.max(...vals))}` });
      if (numKeys.length >= 2) break;
    }
  }

  // Dominant category, from group_by or badge.
  const catKey = spec.group_by !== NONE ? spec.group_by : spec.badge;
  if (catKey && catKey !== NONE && kpis.length < 4) {
    const counts = new Map();
    for (const r of filteredRows) {
      const v = String(fmt(r[catKey]) || "—");
      counts.set(v, (counts.get(v) || 0) + 1);
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    if (sorted.length) {
      kpis.push({ label: `Top ${catKey}`, value: sorted[0][0], sub: `${sorted[0][1]} of ${filteredRows.length} (${counts.size} groups)` });
    }
  }

  for (const k of kpis.slice(0, 4)) {
    const card = el("div", "mini-kpi");
    card.appendChild(el("span", "mini-eyebrow", k.label));
    card.appendChild(el("strong", "mini-kpi-val mini-num", k.value));
    if (k.sub) card.appendChild(el("span", "mini-kpi-sub", k.sub));
    strip.appendChild(card);
  }
  return strip;
}

// ---- 1. Carousel (slide deck + dots + keyboard) ------------------------------

function renderCarousel(spec, rows, extent, c) {
  const wrap = el("div", "mini-carousel");
  wrap.tabIndex = 0;
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-roledescription", "carousel");

  let index = 0;
  const total = rows.length;

  const toolbar = el("div", "mini-carousel-bar");
  const counter = el("span", "mini-eyebrow mini-num", `1 / ${total}`);
  const nav = el("div", "mini-carousel-nav");
  const prevBtn = button("mini-btn", "← Prev");
  const nextBtn = button("mini-btn", "Next →");
  prevBtn.setAttribute("aria-label", "Previous slide");
  nextBtn.setAttribute("aria-label", "Next slide");
  nav.append(prevBtn, nextBtn);
  toolbar.append(counter, nav);
  wrap.appendChild(toolbar);

  const viewport = el("div", "mini-carousel-viewport");
  const track = el("div", "mini-carousel-track");
  const slides = rows.map((row, i) => {
    const slide = el("div", "mini-carousel-slide");
    slide.setAttribute("role", "group");
    slide.setAttribute("aria-label", `Slide ${i + 1} of ${total}`);
    slide.appendChild(panelCard(spec, row, extent, c, { cls: "mini-panel mini-slide-card", showImage: true }));
    track.appendChild(slide);
    return slide;
  });
  viewport.appendChild(track);
  wrap.appendChild(viewport);

  const dots = el("div", "mini-carousel-dots");
  const dotBtns = rows.map((row, i) => {
    const b = button("mini-dot");
    b.title = String(fmt(primaryVal(row, spec.primary)) || `Slide ${i + 1}`);
    b.setAttribute("aria-label", `Go to slide ${i + 1}`);
    b.addEventListener("click", () => go(i));
    dots.appendChild(b);
    return b;
  });
  wrap.appendChild(dots);

  function go(next) {
    index = ((next % total) + total) % total;
    track.style.transform = `translateX(-${index * 100}%)`;
    counter.textContent = `${index + 1} / ${total}`;
    dotBtns.forEach((b, i) => b.classList.toggle("is-active", i === index));
    // Off-screen slides must not take focus.
    slides.forEach((s, i) => { s.inert = i !== index; });
  }

  prevBtn.addEventListener("click", () => go(index - 1));
  nextBtn.addEventListener("click", () => go(index + 1));
  wrap.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); go(index - 1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); go(index + 1); }
  });

  const start = c.selected ? rows.indexOf(c.selected) : -1;
  go(start > 0 ? start : 0);
  return wrap;
}

// ---- 2. Accordion (disclosure panels + expand/collapse all) --------------------

function renderAccordion(spec, rows, extent, c) {
  const wrap = el("div", "mini-accordion-wrap");
  const controls = el("div", "mini-toolbar-inline");
  const expandAll = button("mini-btn mini-btn-sm", "Expand all");
  const collapseAll = button("mini-btn mini-btn-sm", "Collapse all");
  controls.append(expandAll, collapseAll);
  wrap.appendChild(controls);

  const list = el("div", "mini-accordion");
  const detailsEls = [];

  rows.forEach((row, idx) => {
    const item = el("details", "mini-acc-item mini-panel");
    if (idx === 0 || row === c.selected) item.open = true;

    const sum = el("summary", "mini-acc-trigger");
    const left = el("div", "mini-acc-left");
    left.appendChild(el("span", "mini-acc-chevron", "▸"));
    left.appendChild(el("strong", "mini-panel-title", fmt(primaryVal(row, spec.primary)) || `Item ${idx + 1}`));
    sum.appendChild(left);

    const right = el("div", "mini-acc-right");
    const mv = val(row, spec.metric_field);
    if (typeof mv === "number") right.appendChild(el("span", "mini-chip mini-num", `${spec.metric_field}: ${fmt(mv)}`));
    const dt = val(row, spec.date);
    if (dt != null) right.appendChild(el("span", "mini-eyebrow", fmt(dt)));
    const badge = val(row, spec.badge);
    if (badge != null) right.appendChild(el("span", "mini-badge", fmt(badge)));
    sum.appendChild(right);
    item.appendChild(sum);

    const body = el("div", "mini-acc-body");
    const im = spec.image !== NONE ? img(val(row, spec.image), primaryVal(row, spec.primary), "mini-acc-img") : null;
    if (im) body.appendChild(im);
    const second = val(row, spec.secondary);
    if (second != null && spec.secondary !== spec.primary) body.appendChild(el("p", "mini-copy", fmt(second)));
    const meter = meterBar(spec.metric_field, mv, extent);
    if (meter) body.appendChild(meter);
    const shown = new Set();
    const meta = metaGrid(spec, row, c, [], shown);
    if (meta) body.appendChild(meta);
    const xrefs = xrefStrip(row, c, shown);
    if (xrefs) body.appendChild(xrefs);
    const actions = actionBar(row, c);
    if (actions) body.appendChild(actions);
    item.appendChild(body);

    // Selecting = opening the item: the summary keeps its native toggle.
    if (c.onSelect) {
      if (row === c.selected) item.classList.add("is-selected");
      sum.addEventListener("click", () => select(row, item, c));
    }

    detailsEls.push(item);
    list.appendChild(item);
  });

  expandAll.addEventListener("click", () => detailsEls.forEach((d) => { d.open = true; }));
  collapseAll.addEventListener("click", () => detailsEls.forEach((d) => { d.open = false; }));
  wrap.appendChild(list);
  return wrap;
}

// ---- 3. Tabs (category workspace panels) ---------------------------------------

function renderTabs(spec, rows, extent, c) {
  const groupKey = spec.group_by !== NONE ? spec.group_by : spec.badge;
  const groups = groupKey && groupKey !== NONE
    ? groupBy(rows, (r) => String(fmt(r[groupKey]) || "Other"))
    : [["All", rows]];

  const wrap = el("div", "mini-tabs");
  const tablist = el("div", "mini-tablist");
  tablist.setAttribute("role", "tablist");
  const panelHost = el("div", "mini-tabpanel");
  panelHost.setAttribute("role", "tabpanel");
  const uid = ++tabsUid;
  const tabId = (i) => `mini-tab-${uid}-${i}`;
  panelHost.id = `mini-tabpanel-${uid}`;
  panelHost.tabIndex = 0;

  const buttons = [];
  function selectTab(i, focus = false) {
    buttons.forEach((b, idx) => {
      const active = idx === i;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", String(active));
      b.tabIndex = active ? 0 : -1;
    });
    if (focus) buttons[i].focus();
    panelHost.setAttribute("aria-labelledby", tabId(i));
    panelHost.replaceChildren();
    const [, members] = groups[i];
    const grid = el("div", "mini-cards");
    for (const row of members) grid.appendChild(panelCard(spec, row, extent, c));
    panelHost.appendChild(grid);
  }

  groups.forEach(([name, members], idx) => {
    const btn = button("mini-tab");
    btn.setAttribute("role", "tab");
    btn.id = tabId(idx);
    btn.setAttribute("aria-controls", panelHost.id);
    btn.appendChild(el("span", null, name));
    btn.appendChild(el("span", "mini-count", String(members.length)));
    btn.addEventListener("click", () => selectTab(idx));
    btn.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") { e.preventDefault(); selectTab((idx + 1) % groups.length, true); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); selectTab((idx - 1 + groups.length) % groups.length, true); }
    });
    buttons.push(btn);
    tablist.appendChild(btn);
  });

  wrap.append(tablist, panelHost);
  if (groups.length) {
    const start = c.selected ? groups.findIndex(([, m]) => m.includes(c.selected)) : -1;
    selectTab(start > 0 ? start : 0);
  }
  return wrap;
}

// ---- 4. Split panel (master-detail inspector) ----------------------------------

function renderSplitPanel(spec, rows, extent, c) {
  const wrap = el("div", "mini-split");
  const master = el("div", "mini-split-master");
  master.setAttribute("role", "listbox");
  const detail = el("div", "mini-split-detail mini-panel");
  detail.setAttribute("aria-live", "polite");
  const rowButtons = [];

  function showDetail(i, notify = false) {
    rowButtons.forEach((b, idx) => {
      b.classList.toggle("is-active", idx === i);
      b.setAttribute("aria-selected", String(idx === i));
    });
    const row = rows[i];
    if (notify && c.onSelect) select(row, rowButtons[i], c);
    detail.replaceChildren();

    const nav = el("div", "mini-split-nav");
    nav.appendChild(el("span", "mini-eyebrow mini-num", `Record ${i + 1} of ${rows.length}`));
    const btns = el("div", "mini-carousel-nav");
    const prev = button("mini-btn mini-btn-sm", "↑ Prev");
    const next = button("mini-btn mini-btn-sm", "Next ↓");
    prev.disabled = i === 0;
    next.disabled = i === rows.length - 1;
    prev.addEventListener("click", () => showDetail(Math.max(0, i - 1), true));
    next.addEventListener("click", () => showDetail(Math.min(rows.length - 1, i + 1), true));
    btns.append(prev, next);
    nav.appendChild(btns);
    detail.appendChild(nav);

    const im = spec.image !== NONE ? img(val(row, spec.image), primaryVal(row, spec.primary), "mini-inspector-img") : null;
    if (im) detail.appendChild(im);

    const head = el("div", "mini-inspector-head");
    const links = c.onNavigate ? rowLinks(row) : null;
    const primaryLink = links?.[spec.primary];
    const titleText = fmt(primaryVal(row, spec.primary)) || "Untitled";
    if (primaryLink) {
      head.appendChild(xrefButton(primaryLink, row, c, { text: titleText, cls: "mini-inspector-title mini-xref-title" }));
    } else {
      head.appendChild(el("h3", "mini-inspector-title", titleText));
    }
    const badge = val(row, spec.badge);
    if (badge != null) head.appendChild(el("span", "mini-badge", fmt(badge)));
    detail.appendChild(head);

    const dt = val(row, spec.date);
    if (dt != null) detail.appendChild(el("div", "mini-eyebrow", `${spec.date}: ${fmt(dt)}`));

    const second = val(row, spec.secondary);
    if (second != null && spec.secondary !== spec.primary) {
      detail.appendChild(el("p", "mini-copy mini-copy-lead", fmt(second)));
    }

    const meter = meterBar(spec.metric_field, val(row, spec.metric_field), extent);
    if (meter) detail.appendChild(meter);

    const dl = inspectorList(row, c, [spec.primary, spec.secondary, spec.image]);
    if (dl) detail.appendChild(dl);

    const actions = actionBar(row, c);
    if (actions) detail.appendChild(actions);
  }

  rows.forEach((row, i) => {
    const item = button("mini-master-row");
    item.setAttribute("role", "option");
    const top = el("div", "mini-master-top");
    top.appendChild(el("strong", null, fmt(primaryVal(row, spec.primary)) || `Item ${i + 1}`));
    const badge = val(row, spec.badge);
    if (badge != null) top.appendChild(el("span", "mini-badge", fmt(badge)));
    item.appendChild(top);

    const subText = val(row, spec.metric_field) != null
      ? `${spec.metric_field}: ${fmt(val(row, spec.metric_field))}`
      : val(row, spec.date) != null
        ? fmt(val(row, spec.date))
        : val(row, spec.secondary) != null
          ? String(fmt(val(row, spec.secondary))).slice(0, 72)
          : "";
    if (subText) item.appendChild(el("span", "mini-master-sub", subText));
    if (row === c.selected) item.classList.add("is-selected");
    item.addEventListener("click", () => showDetail(i, true));
    rowButtons.push(item);
    master.appendChild(item);
  });

  wrap.append(master, detail);
  if (rows.length) {
    const start = c.selected ? rows.indexOf(c.selected) : -1;
    showDetail(start > 0 ? start : 0);
  }
  return wrap;
}

// ---- 5. Kanban board ----------------------------------------------------------

function renderKanban(spec, rows, extent, c) {
  const groupKey = spec.group_by !== NONE ? spec.group_by : spec.badge;
  const groups = groupKey && groupKey !== NONE
    ? groupBy(rows, (r) => String(fmt(r[groupKey]) || "Unassigned"))
    : [["Items", rows]];

  const board = el("div", "mini-kanban");
  for (const [name, members] of groups) {
    const col = el("section", "mini-kanban-col");
    col.setAttribute("aria-label", name);
    const colHead = el("header", "mini-kanban-head");
    colHead.appendChild(el("strong", null, name));
    colHead.appendChild(el("span", "mini-count", String(members.length)));
    col.appendChild(colHead);

    const stack = el("div", "mini-kanban-stack");
    for (const row of members) {
      stack.appendChild(panelCard(spec, row, extent, c, { cls: "mini-panel mini-kanban-card", compact: true }));
    }
    col.appendChild(stack);
    board.appendChild(col);
  }
  return board;
}

// ---- 6. Bento showcase -------------------------------------------------------

function renderBento(spec, rows, extent, c) {
  const grid = el("div", "mini-bento");
  rows.forEach((row, idx) => {
    const isHero = idx === 0 && rows.length >= 3;
    const isWide = idx === 3 && rows.length >= 6;
    const cls = isHero ? "mini-panel mini-bento-hero" : isWide ? "mini-panel mini-bento-wide" : "mini-panel";
    grid.appendChild(panelCard(spec, row, extent, c, { cls, showImage: true, compact: !isHero }));
  });
  return grid;
}

// ---- 7. Data grid (sortable columns, inline metric bars, row inspector) ---------

function renderDataGrid(spec, rows, extent, c) {
  const wrap = el("div", "mini-grid-shell");
  let sortKey = spec.sort_by && spec.sort_by !== NONE ? spec.sort_by : null;
  let sortDesc = !!spec.sort_desc;
  const cols = spec.columns?.length ? spec.columns : Object.keys(rows[0] || {}).slice(0, 6);
  const colSet = new Set(cols);
  const extraLinksFor = (row) => {
    if (!c.onNavigate) return [];
    const links = rowLinks(row);
    if (!links) return [];
    return Object.values(links).filter((l) => !colSet.has(l.field) && !l.selfLink && !l.pairedWith);
  };
  const hasLinksCol = c.onNavigate && rows.some((r) => extraLinksFor(r).length > 0);
  const hasActions = c.actions.length > 0;

  const scroller = el("div", "mini-table-scroll mini-panel");
  const drawer = el("div", "mini-row-drawer mini-panel");
  drawer.hidden = true;

  function openDrawer(row) {
    drawer.hidden = false;
    drawer.replaceChildren();
    const top = el("div", "mini-panel-head");
    top.appendChild(el("strong", "mini-panel-title", fmt(primaryVal(row, spec.primary)) || "Row Inspector"));
    const close = button("mini-btn mini-btn-sm", "Close");
    close.addEventListener("click", () => { drawer.hidden = true; });
    top.appendChild(close);
    drawer.appendChild(top);
    const dl = inspectorList(row, c);
    if (dl) drawer.appendChild(dl);
    const actions = actionBar(row, c);
    if (actions) drawer.appendChild(actions);
  }

  function draw() {
    scroller.replaceChildren();
    const list = rows.slice();
    if (sortKey) {
      list.sort((a, b) => (a[sortKey] == null || b[sortKey] == null ? cmp(a[sortKey], b[sortKey]) : cmp(a[sortKey], b[sortKey]) * (sortDesc ? -1 : 1)));
    }
    const t = el("table", "mini-table");
    const thead = el("thead");
    const htr = el("tr");
    for (const k of cols) {
      const th = el("th");
      th.scope = "col";
      if (sortKey === k) th.setAttribute("aria-sort", sortDesc ? "descending" : "ascending");
      const btn = button("mini-th-btn", `${k}${sortKey === k ? (sortDesc ? " ↓" : " ↑") : ""}`);
      btn.addEventListener("click", () => {
        if (sortKey === k) sortDesc = !sortDesc;
        else { sortKey = k; sortDesc = false; }
        draw();
      });
      th.appendChild(btn);
      htr.appendChild(th);
    }
    if (hasLinksCol) {
      const th = el("th", "mini-xref-col mini-eyebrow", "Links");
      th.scope = "col";
      htr.appendChild(th);
    }
    if (hasActions) {
      const th = el("th", "mini-actions-col mini-eyebrow", "Actions");
      th.scope = "col";
      htr.appendChild(th);
    }
    thead.appendChild(htr);
    t.appendChild(thead);

    const tbody = el("tbody");
    for (const row of list) {
      const tr = el("tr", "mini-tr-clickable");
      tr.tabIndex = 0;
      if (row === c.selected) tr.classList.add("is-selected");
      const links = c.onNavigate ? rowLinks(row) : null;
      for (const k of cols) {
        const v = row[k];
        const link = links?.[k];
        const td = el("td", typeof v === "number" ? "mini-num" : null);
        if (k === spec.badge && v != null) {
          td.appendChild(el("span", "mini-badge", fmt(v)));
        } else if (k === spec.metric_field && typeof v === "number" && Number.isFinite(v) && extent) {
          const cellBar = el("div", "mini-cell-bar");
          if (link) {
            const text = link.type === "list" ? `${link.urls.length}` : fmt(v);
            cellBar.appendChild(xrefButton(link, row, c, { text }));
          } else {
            cellBar.appendChild(el("span", "mini-num", fmt(v)));
          }
          const track = el("div", "mini-meter-track mini-meter-inline");
          const fill = el("div", "mini-meter-fill");
          fill.style.width = `${meterPct(v, extent, 4).toFixed(1)}%`;
          track.appendChild(fill);
          cellBar.appendChild(track);
          td.appendChild(cellBar);
        } else if (link && v != null && v !== "") {
          const text = link.type === "list"
            ? `${link.urls.length} ${link.label || k}`
            : link.relation ? link.label : urlSlug(link.url);
          td.appendChild(xrefButton(link, row, c, { text }));
        } else {
          td.textContent = fmt(v);
        }
        tr.appendChild(td);
      }
      if (hasLinksCol) {
        const td = el("td", "mini-xref-col");
        const extras = extraLinksFor(row);
        if (extras.length) {
          const wrapLinks = el("div", "mini-xref-cell");
          for (const link of extras.slice(0, 3)) {
            wrapLinks.appendChild(xrefButton(link, row, c, { compact: true }));
          }
          td.appendChild(wrapLinks);
        }
        tr.appendChild(td);
      }
      if (hasActions) {
        const td = el("td", "mini-actions-col");
        const bar = actionBar(row, c);
        if (bar) td.appendChild(bar);
        tr.appendChild(td);
      }
      const activate = () => {
        openDrawer(row);
        if (c.onSelect) select(row, tr, c);
      };
      tr.addEventListener("click", activate);
      tr.addEventListener("keydown", (e) => {
        if (e.target !== tr) return;
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); }
      });
      tbody.appendChild(tr);
    }
    t.appendChild(tbody);
    scroller.appendChild(t);
  }

  draw();
  if (c.selected && rows.includes(c.selected)) openDrawer(c.selected);
  wrap.append(scroller, drawer);
  return wrap;
}

// ---- 8. Timeline ---------------------------------------------------------------

function renderTimeline(spec, rows, extent, c) {
  const ol = el("ol", "mini-timeline");
  for (const row of rows) {
    const li = el("li", "mini-timeline-item");
    li.appendChild(el("time", "mini-timeline-date mini-eyebrow", fmt(val(row, spec.date)) || "—"));
    li.appendChild(panelCard(spec, row, extent, c, { cls: "mini-panel mini-timeline-card", hideDate: true }));
    ol.appendChild(li);
  }
  return ol;
}

// ---- 9 & 10. Cards / gallery ----------------------------------------------------

function renderGridLayout(spec, rows, extent, c, cls) {
  const wrap = el("div", cls);
  for (const row of rows) {
    wrap.appendChild(panelCard(spec, row, extent, c, { showImage: spec.layout === "gallery" || spec.image !== NONE }));
  }
  return wrap;
}

function renderBuiltin(spec, rows, extent, c) {
  switch (spec.layout) {
    case "carousel": return renderCarousel(spec, rows, extent, c);
    case "accordion": return renderAccordion(spec, rows, extent, c);
    case "tabs": return renderTabs(spec, rows, extent, c);
    case "split_panel": return renderSplitPanel(spec, rows, extent, c);
    case "kanban": return renderKanban(spec, rows, extent, c);
    case "bento": return renderBento(spec, rows, extent, c);
    case "data_grid": return renderDataGrid(spec, rows, extent, c);
    case "timeline": return renderTimeline(spec, rows, extent, c);
    case "gallery": return renderGridLayout(spec, rows, extent, c, "mini-gallery");
    default: return renderGridLayout(spec, rows, extent, c, "mini-cards");
  }
}

// ---- custom components from a registry ------------------------------------------

function lookupCustom(registry, layout) {
  if (!registry || typeof registry.get !== "function") return null;
  try {
    const def = registry.get(layout);
    return def && typeof def.render === "function" ? def : null;
  } catch {
    return null;
  }
}

function renderCustom(def, spec, rows, extent, c, env) {
  const name = def.name || def.id || spec.layout;
  let node;
  try {
    node = def.render({
      spec,
      rows,
      allRows: env.allRows,
      extent,
      policy: env.policy,
      actions: c.actions,
      // Custom components report a selection with onSelect(row, node?).
      onSelect: (row, node) => select(row, node && node.nodeType === 1 ? node : null, c),
      onAction: (action, row) => {
        const id = typeof action === "object" && action ? action.id ?? action.action : action;
        const index = c.indexOf(row);
        const def2 = c.actions.find((a) => a.id === id);
        def2?.onClick?.(row, index);
        c.onAction?.({ action: id, row, index });
      },
      el,
      fmt,
      img,
      rowLinks,
      onNavigate: c.onNavigate,
      actionBar: (row) => actionBar(row, c),
      selectable: (node2, row) => selectable(node2, row, c),
    });
  } catch (err) {
    env.onError?.(err, { layout: spec.layout });
    return statePanel("mini-error", `Component “${name}” failed to render`, err?.message || String(err));
  }
  if (!node || typeof node !== "object" || typeof node.nodeType !== "number") {
    const err = new Error(`Component “${name}” returned no DOM node`);
    env.onError?.(err, { layout: spec.layout });
    return statePanel("mini-error", err.message, "render() must return a Node.");
  }
  const slot = el("div", "mini-custom-slot");
  slot.dataset.component = String(spec.layout);
  slot.appendChild(node);
  return slot;
}

function renderComponent(spec, rows, extent, c, env) {
  if (!rows.length) {
    return statePanel(
      "mini-empty",
      env.allRows.length ? "No records match the current filter." : "No records to show.",
      env.allRows.length ? "Clear the search or pick another facet." : null,
    );
  }
  const custom = lookupCustom(env.registry, spec.layout);
  const one = (members) => (custom ? renderCustom(custom, spec, members, extent, c, env) : renderBuiltin(spec, members, extent, c));
  const selfGrouping = custom ? !!custom.selfGrouping : BUILTIN_SELF_GROUPING.has(spec.layout);

  if (!selfGrouping && spec.group_by && spec.group_by !== NONE) {
    const outer = el("div", "mini-groups");
    for (const [name, members] of groupBy(rows, (r) => String(fmt(r[spec.group_by]) || "—"))) {
      const sec = el("section", "mini-group-section");
      const h = el("div", "mini-group-head");
      h.appendChild(el("span", "mini-eyebrow", spec.group_by));
      h.appendChild(el("h3", "mini-group-title", name));
      h.appendChild(el("span", "mini-count", String(members.length)));
      sec.appendChild(h);
      sec.appendChild(one(members));
      outer.appendChild(sec);
    }
    return outer;
  }
  return one(rows);
}

// ---- options -----------------------------------------------------------------

// renderSpec(spec, rows, into, policy) is the original signature; an options
// object { policy, registry, actions, onSelect, onAction, statusBadge, onError }
// is the new one (plus `selected`, a row to start selected). A bare policy is
// recognised by its `locks`.
function normalizeOptions(options) {
  if (!options || typeof options !== "object") return {};
  if ("locks" in options && !("policy" in options)) return { policy: options };
  return options;
}

function normalizeStatus(badge) {
  if (badge == null || badge === false) return null;
  if (typeof badge === "string") return { text: badge, state: "" };
  if (typeof badge === "object") return { text: String(badge.text ?? ""), state: String(badge.state ?? "") };
  return { text: String(badge), state: "" };
}

function applyStatus(pill, status) {
  const s = normalizeStatus(status);
  pill.textContent = s ? s.text : "";
  if (s?.state) pill.dataset.state = s.state;
  else delete pill.dataset.state;
}

// ---- top-level entry point -------------------------------------------------------

export function renderSpec(spec, rows, into, options = {}) {
  const opts = normalizeOptions(options);
  const policy = opts.policy || null;
  const allInput = Array.isArray(rows) ? rows.filter((r) => r && typeof r === "object") : [];

  into.replaceChildren();
  into.classList.add("miniui-root");
  into.setAttribute("data-miniui-root", "");

  // 6-axis design system attributes.
  const design = { ...DEFAULT_DESIGN, ...(spec?.design || {}) };
  for (const [key, attr] of DESIGN_AXES) into.dataset[attr] = String(design[key] ?? DEFAULT_DESIGN[key]);

  // Policy tokens, scoped to this root. Whatever an earlier render set is
  // removed first; only --ds-* tokens that pass sanitizeToken() are applied.
  for (const prop of new Set([...POLICY_TOKENS, ...(appliedTokens.get(into) || [])])) into.style.removeProperty(prop);
  const applied = [];
  let zebra = false;
  for (const [k, v] of Object.entries(policy?.tokens || {})) {
    const safe = sanitizeToken(k, v);
    if (safe === null) continue;
    into.style.setProperty(k, safe);
    applied.push(k);
    if (k === "--ds-zebra") zebra = safe === "1";
  }
  appliedTokens.set(into, applied);
  into.dataset.zebra = zebra ? "true" : "false";

  const effSpec = { ...(spec || {}) };
  if (!effSpec.layout) effSpec.layout = "cards";
  for (const k of ["primary", "secondary", "badge", "image", "date", "metric_field", "sort_by", "group_by"]) {
    if (effSpec[k] === undefined || effSpec[k] === null || effSpec[k] === "") effSpec[k] = NONE;
  }
  if (effSpec.layout === "timeline" && effSpec.date !== NONE && effSpec.sort_by === NONE) effSpec.sort_by = effSpec.date;

  const baseRows = allInput.slice();
  if (effSpec.sort_by !== NONE) {
    const k = effSpec.sort_by;
    baseRows.sort((a, b) => (a[k] == null || b[k] == null ? cmp(a[k], b[k]) : cmp(a[k], b[k]) * (effSpec.sort_desc ? -1 : 1)));
  }

  const c = makeContext(effSpec, allInput, into, opts);
  const env = { allRows: baseRows, policy, registry: opts.registry || null, onError: opts.onError };

  // Header chrome.
  const header = el("div", "mini-view-head");
  const titleBlock = el("div", "mini-view-title-block");
  titleBlock.appendChild(el("h2", "mini-view-title", effSpec.title || "Generated View"));
  const tags = el("div", "mini-view-tags");
  tags.appendChild(el("span", "mini-chip", humanize(effSpec.layout)));
  tags.appendChild(el("span", "mini-chip", humanize(design.aesthetic)));
  tags.appendChild(el("span", "mini-chip", `${design.surface} · ${design.density}`));
  titleBlock.appendChild(tags);
  header.appendChild(titleBlock);
  const statusPill = el("span", "mini-status-pill");
  statusPill.setAttribute("role", "status");
  statusPill.setAttribute("aria-live", "polite");
  applyStatus(statusPill, opts.statusBadge);
  header.appendChild(statusPill);
  into.appendChild(header);

  const kpiSlot = el("div", "mini-kpi-slot");
  const filterSlot = el("div", "mini-filter-slot");
  const bodySlot = el("div", "mini-body-slot");
  into.append(kpiSlot, filterSlot, bodySlot);

  // Client-side filter state.
  let query = "";
  let activeFacet = null;
  let reversed = false;
  const facetKey = effSpec.group_by !== NONE ? effSpec.group_by : effSpec.badge;
  const facetValues = facetKey && facetKey !== NONE
    ? [...new Set(baseRows.map((r) => String(fmt(r[facetKey]) || "—")))].slice(0, 8)
    : [];

  function drawView() {
    let filtered = baseRows;
    if (activeFacet !== null && facetKey && facetKey !== NONE) {
      filtered = filtered.filter((r) => String(fmt(r[facetKey]) || "—") === activeFacet);
    }
    if (query) {
      const q = query.toLowerCase();
      filtered = filtered.filter((r) => Object.values(r).some((v) => v != null && String(v).toLowerCase().includes(q)));
    }
    if (reversed) filtered = filtered.slice().reverse();

    const extent = metricExtent(filtered.length ? filtered : baseRows, effSpec.metric_field);

    kpiSlot.replaceChildren();
    if (effSpec.summary_strip) kpiSlot.appendChild(renderSummaryStrip(effSpec, baseRows, filtered));

    bodySlot.replaceChildren();
    bodySlot.appendChild(renderComponent(effSpec, filtered, extent, c, env));
  }

  if (effSpec.filter_bar) {
    const bar = el("div", "mini-filter-bar mini-panel");
    const search = el("input", "mini-search");
    search.type = "search";
    search.placeholder = `Filter ${baseRows.length} records…`;
    search.setAttribute("aria-label", "Filter records");
    search.addEventListener("input", () => { query = search.value.trim(); drawView(); });
    bar.appendChild(search);

    if (facetValues.length >= 2) {
      const pills = el("div", "mini-facet-pills");
      pills.setAttribute("role", "group");
      pills.setAttribute("aria-label", `Filter by ${facetKey}`);
      const allBtn = button("mini-pill is-active", "All");
      allBtn.setAttribute("aria-pressed", "true");
      const allBtns = [allBtn];
      const selectFacet = (value, btn) => {
        activeFacet = value;
        allBtns.forEach((b) => {
          b.classList.toggle("is-active", b === btn);
          b.setAttribute("aria-pressed", String(b === btn));
        });
        drawView();
      };
      allBtn.addEventListener("click", () => selectFacet(null, allBtn));
      pills.appendChild(allBtn);
      for (const fv of facetValues) {
        const b = button("mini-pill", fv);
        b.setAttribute("aria-pressed", "false");
        b.addEventListener("click", () => selectFacet(fv, b));
        allBtns.push(b);
        pills.appendChild(b);
      }
      bar.appendChild(pills);
    }

    const flipBtn = button("mini-btn mini-btn-sm", "⇅ Reverse");
    flipBtn.setAttribute("aria-pressed", "false");
    flipBtn.addEventListener("click", () => {
      reversed = !reversed;
      flipBtn.classList.toggle("is-active", reversed);
      flipBtn.setAttribute("aria-pressed", String(reversed));
      drawView();
    });
    bar.appendChild(flipBtn);

    filterSlot.appendChild(bar);
  }

  drawView();

  return {
    root: into,
    spec: effSpec,
    redraw: drawView,
    setStatus: (status) => applyStatus(statusPill, status),
    get selected() { return c.selected; },
  };
}
