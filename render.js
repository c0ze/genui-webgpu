// Spec + rows + policy → Interactive MiniUI DOM.
// Record text is ONLY ever set with textContent; images only from http(s) or data:image URLs.
import { isImage } from "./data.js";
import { AESTHETICS, DEFAULT_DESIGN, LAYOUTS } from "./design-systems.js";

export const NONE = "none";
export { LAYOUTS, AESTHETICS as STYLES };

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}

const val = (row, k) => (k && k !== NONE ? row[k] : undefined);
const fmt = (v) =>
  typeof v === "boolean" ? (v ? "yes" : "no")
  : typeof v === "number" ? (Number.isInteger(v) ? v.toLocaleString("en") : Number(v.toFixed(2)).toLocaleString("en"))
  : v ?? "";
const cmp = (a, b) => (a == null) - (b == null) || (a > b ? 1 : a < b ? -1 : 0);

function img(src, alt, cls = "") {
  if (!isImage(src)) return null;
  const i = el("img", cls);
  i.src = src;
  i.alt = alt || "";
  i.loading = "lazy";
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

function meterBar(label, value, extent) {
  if (typeof value !== "number" || !Number.isFinite(value) || !extent) return null;
  const pct = extent.min >= 0 && extent.max > 0
    ? Math.max(3, Math.min(100, (value / extent.max) * 100))
    : Math.max(3, Math.min(100, ((value - extent.min) / extent.span) * 100));
  const wrap = el("div", "mini-meter");
  const top = el("div", "mini-meter-head");
  top.appendChild(el("span", "mini-eyebrow", label));
  top.appendChild(el("strong", "mini-num", fmt(value)));
  wrap.appendChild(top);
  const track = el("div", "mini-meter-track");
  const fill = el("div", "mini-meter-fill");
  fill.style.width = `${pct.toFixed(1)}%`;
  track.appendChild(fill);
  wrap.appendChild(track);
  return wrap;
}

function metaGrid(spec, row, exclude = []) {
  const skip = new Set([spec.primary, spec.secondary, spec.badge, spec.image, spec.date, spec.metric_field, ...exclude]);
  const cols = (spec.columns || []).filter((k) => !skip.has(k) && row[k] !== null && row[k] !== undefined && row[k] !== "");
  if (!cols.length) return null;
  const dl = el("dl", "mini-meta");
  for (const k of cols) {
    dl.appendChild(el("dt", "mini-eyebrow", k));
    dl.appendChild(el("dd", typeof row[k] === "number" ? "mini-num" : null, fmt(row[k])));
  }
  return dl;
}

function panelCard(spec, row, extent, opts = {}) {
  const { cls = "mini-panel", showImage = true, compact = false } = opts;
  const box = el("article", cls);
  const im = showImage && spec.image !== NONE ? img(val(row, spec.image), val(row, spec.primary), "mini-media") : null;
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
  titleWrap.appendChild(el("strong", "mini-panel-title", fmt(val(row, spec.primary)) || "Untitled"));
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
  const meta = metaGrid(spec, row);
  if (meta) body.appendChild(meta);
  if (body.childElementCount) box.appendChild(body);
  return box;
}

// ---- Companion MiniUI Chrome: KPI Summary Strip -----------------------------
function renderSummaryStrip(spec, allRows, filteredRows) {
  const strip = el("div", "mini-kpi-strip");
  const kpis = [];

  kpis.push({
    label: filteredRows.length === allRows.length ? "Total Records" : "Matching Records",
    value: filteredRows.length === allRows.length ? fmt(allRows.length) : `${fmt(filteredRows.length)} / ${fmt(allRows.length)}`,
    sub: spec.layout.replace("_", " "),
  });

  // Pick up to 2 numeric columns (metric_field first) for live aggregates
  const numKeys = [];
  const candidates = [spec.metric_field, ...(spec.columns || [])].filter((k) => k && k !== NONE);
  for (const k of candidates) {
    if (numKeys.includes(k)) continue;
    const vals = filteredRows.map((r) => r[k]).filter((v) => typeof v === "number" && Number.isFinite(v));
    if (vals.length >= Math.max(1, filteredRows.length * 0.5)) {
      numKeys.push(k);
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      const max = Math.max(...vals);
      const min = Math.min(...vals);
      kpis.push({
        label: `Avg ${k}`,
        value: fmt(avg),
        sub: `range ${fmt(min)} – ${fmt(max)}`,
      });
      if (numKeys.length >= 2) break;
    }
  }

  // Add dominant category KPI if group_by or badge is set
  const catKey = spec.group_by !== NONE ? spec.group_by : spec.badge;
  if (catKey && catKey !== NONE && kpis.length < 4) {
    const counts = new Map();
    for (const r of filteredRows) {
      const v = String(fmt(r[catKey]) || "—");
      counts.set(v, (counts.get(v) || 0) + 1);
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    if (sorted.length) {
      kpis.push({
        label: `Top ${catKey}`,
        value: sorted[0][0],
        sub: `${sorted[0][1]} of ${filteredRows.length} (${counts.size} groups)`,
      });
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

// ---- 1. Carousel (interactive slide deck + dots + keyboard + thumbs) --------
function renderCarousel(spec, rows, extent) {
  const wrap = el("div", "mini-carousel");
  wrap.tabIndex = 0;

  let index = 0;
  const total = rows.length;

  const toolbar = el("div", "mini-carousel-bar");
  const counter = el("span", "mini-eyebrow mini-num", `1 / ${total}`);
  const nav = el("div", "mini-carousel-nav");
  const prevBtn = el("button", "mini-btn", "← Prev");
  prevBtn.type = "button";
  const nextBtn = el("button", "mini-btn", "Next →");
  nextBtn.type = "button";
  nav.append(prevBtn, nextBtn);
  toolbar.append(counter, nav);
  wrap.appendChild(toolbar);

  const viewport = el("div", "mini-carousel-viewport");
  const track = el("div", "mini-carousel-track");
  for (const row of rows) {
    const slide = el("div", "mini-carousel-slide");
    slide.appendChild(panelCard(spec, row, extent, { cls: "mini-panel mini-slide-card", showImage: true }));
    track.appendChild(slide);
  }
  viewport.appendChild(track);
  wrap.appendChild(viewport);

  const dots = el("div", "mini-carousel-dots");
  const dotBtns = rows.map((row, i) => {
    const b = el("button", "mini-dot");
    b.type = "button";
    b.title = fmt(val(row, spec.primary)) || `Slide ${i + 1}`;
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
  }

  prevBtn.addEventListener("click", () => go(index - 1));
  nextBtn.addEventListener("click", () => go(index + 1));
  wrap.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); go(index - 1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); go(index + 1); }
  });

  go(0);
  return wrap;
}

// ---- 2. Accordion (expandable disclosure panels + expand/collapse all) ------
function renderAccordion(spec, rows, extent) {
  const wrap = el("div", "mini-accordion-wrap");
  const controls = el("div", "mini-toolbar-inline");
  const expandAll = el("button", "mini-btn mini-btn-sm", "Expand all");
  const collapseAll = el("button", "mini-btn mini-btn-sm", "Collapse all");
  expandAll.type = "button";
  collapseAll.type = "button";
  controls.append(expandAll, collapseAll);
  wrap.appendChild(controls);

  const list = el("div", "mini-accordion");
  const detailsEls = [];

  rows.forEach((row, idx) => {
    const item = el("details", "mini-acc-item mini-panel");
    if (idx === 0) item.open = true;

    const sum = el("summary", "mini-acc-trigger");
    const left = el("div", "mini-acc-left");
    left.appendChild(el("span", "mini-acc-chevron", "▸"));
    left.appendChild(el("strong", "mini-panel-title", fmt(val(row, spec.primary)) || `Item ${idx + 1}`));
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
    const im = spec.image !== NONE ? img(val(row, spec.image), val(row, spec.primary), "mini-acc-img") : null;
    if (im) body.appendChild(im);
    const second = val(row, spec.secondary);
    if (second != null && spec.secondary !== spec.primary) body.appendChild(el("p", "mini-copy", fmt(second)));
    const meter = meterBar(spec.metric_field, mv, extent);
    if (meter) body.appendChild(meter);
    const meta = metaGrid(spec, row);
    if (meta) body.appendChild(meta);
    item.appendChild(body);

    detailsEls.push(item);
    list.appendChild(item);
  });

  expandAll.addEventListener("click", () => detailsEls.forEach((d) => { d.open = true; }));
  collapseAll.addEventListener("click", () => detailsEls.forEach((d) => { d.open = false; }));
  wrap.appendChild(list);
  return wrap;
}

// ---- 3. Tabs (interactive category workspace panels) ------------------------
function renderTabs(spec, rows, extent) {
  const groupKey = spec.group_by !== NONE ? spec.group_by : spec.badge;
  const groups = groupKey && groupKey !== NONE
    ? [...Map.groupBy(rows, (r) => String(fmt(r[groupKey]) || "Other"))]
    : [["All", rows]];

  const wrap = el("div", "mini-tabs");
  const tablist = el("div", "mini-tablist");
  tablist.setAttribute("role", "tablist");
  const panelHost = el("div", "mini-tabpanel");
  panelHost.setAttribute("role", "tabpanel");

  const buttons = [];
  function selectTab(i) {
    buttons.forEach((b, idx) => {
      const active = idx === i;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", String(active));
    });
    panelHost.replaceChildren();
    const [, members] = groups[i];
    const grid = el("div", "mini-cards");
    for (const row of members) grid.appendChild(panelCard(spec, row, extent));
    panelHost.appendChild(grid);
  }

  groups.forEach(([name, members], idx) => {
    const btn = el("button", "mini-tab");
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.appendChild(el("span", null, name));
    btn.appendChild(el("span", "mini-count", String(members.length)));
    btn.addEventListener("click", () => selectTab(idx));
    buttons.push(btn);
    tablist.appendChild(btn);
  });

  wrap.append(tablist, panelHost);
  if (groups.length) selectTab(0);
  return wrap;
}

// ---- 4. Split Panel (interactive master–detail inspector) -------------------
function renderSplitPanel(spec, rows, extent) {
  const wrap = el("div", "mini-split");
  const master = el("div", "mini-split-master");
  const detail = el("div", "mini-split-detail mini-panel");
  let activeIdx = 0;

  const rowButtons = [];

  function showDetail(i) {
    activeIdx = i;
    rowButtons.forEach((b, idx) => b.classList.toggle("is-active", idx === i));
    const row = rows[i];
    detail.replaceChildren();

    const nav = el("div", "mini-split-nav");
    nav.appendChild(el("span", "mini-eyebrow mini-num", `Record ${i + 1} of ${rows.length}`));
    const btns = el("div", "mini-carousel-nav");
    const prev = el("button", "mini-btn mini-btn-sm", "↑ Prev");
    const next = el("button", "mini-btn mini-btn-sm", "Next ↓");
    prev.type = "button";
    next.type = "button";
    prev.disabled = i === 0;
    next.disabled = i === rows.length - 1;
    prev.addEventListener("click", () => showDetail(Math.max(0, i - 1)));
    next.addEventListener("click", () => showDetail(Math.min(rows.length - 1, i + 1)));
    btns.append(prev, next);
    nav.appendChild(btns);
    detail.appendChild(nav);

    const im = spec.image !== NONE ? img(val(row, spec.image), val(row, spec.primary), "mini-inspector-img") : null;
    if (im) detail.appendChild(im);

    const head = el("div", "mini-inspector-head");
    head.appendChild(el("h3", "mini-inspector-title", fmt(val(row, spec.primary)) || "Untitled"));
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

    // Show all available non-empty fields in inspector
    const dl = el("dl", "mini-meta mini-meta-inspector");
    for (const [k, v] of Object.entries(row)) {
      if (v === null || v === undefined || v === "" || k === spec.primary || k === spec.secondary || k === spec.image) continue;
      dl.appendChild(el("dt", "mini-eyebrow", k));
      dl.appendChild(el("dd", typeof v === "number" ? "mini-num" : null, fmt(v)));
    }
    if (dl.childElementCount) detail.appendChild(dl);
  }

  rows.forEach((row, i) => {
    const item = el("button", "mini-master-row");
    item.type = "button";
    const top = el("div", "mini-master-top");
    top.appendChild(el("strong", null, fmt(val(row, spec.primary)) || `Item ${i + 1}`));
    const badge = val(row, spec.badge);
    if (badge != null) top.appendChild(el("span", "mini-badge", fmt(badge)));
    item.appendChild(top);

    const subText = val(row, spec.metric_field) != null
      ? `${spec.metric_field}: ${fmt(val(row, spec.metric_field))}`
      : val(row, spec.date) != null
        ? fmt(val(row, spec.date))
        : val(row, spec.secondary) != null
          ? fmt(val(row, spec.secondary)).slice(0, 72)
          : "";
    if (subText) item.appendChild(el("span", "mini-master-sub", subText));
    item.addEventListener("click", () => showDetail(i));
    rowButtons.push(item);
    master.appendChild(item);
  });

  wrap.append(master, detail);
  if (rows.length) showDetail(activeIdx);
  return wrap;
}

// ---- 5. Kanban Board (multi-column grouped panels) --------------------------
function renderKanban(spec, rows, extent) {
  const groupKey = spec.group_by !== NONE ? spec.group_by : spec.badge;
  const groups = groupKey && groupKey !== NONE
    ? [...Map.groupBy(rows, (r) => String(fmt(r[groupKey]) || "Unassigned"))]
    : [["Items", rows]];

  const board = el("div", "mini-kanban");
  for (const [name, members] of groups) {
    const col = el("section", "mini-kanban-col");
    const colHead = el("header", "mini-kanban-head");
    colHead.appendChild(el("strong", null, name));
    colHead.appendChild(el("span", "mini-count", String(members.length)));
    col.appendChild(colHead);

    const stack = el("div", "mini-kanban-stack");
    for (const row of members) {
      stack.appendChild(panelCard(spec, row, extent, { cls: "mini-panel mini-kanban-card", compact: true }));
    }
    col.appendChild(stack);
    board.appendChild(col);
  }
  return board;
}

// ---- 6. Bento Showcase (featured hero panel + secondary grid) ---------------
function renderBento(spec, rows, extent) {
  const grid = el("div", "mini-bento");
  rows.forEach((row, idx) => {
    const isHero = idx === 0 && rows.length >= 3;
    const isWide = idx === 3 && rows.length >= 6;
    const cls = isHero ? "mini-panel mini-bento-hero" : isWide ? "mini-panel mini-bento-wide" : "mini-panel";
    grid.appendChild(panelCard(spec, row, extent, { cls, showImage: true, compact: !isHero }));
  });
  return grid;
}

// ---- 7. Interactive Data Grid (sortable columns + inline metric bars) -------
function renderDataGrid(spec, rows, extent) {
  const wrap = el("div", "mini-grid-shell");
  let sortKey = spec.sort_by !== NONE ? spec.sort_by : null;
  let sortDesc = !!spec.sort_desc;
  const cols = spec.columns?.length ? spec.columns : Object.keys(rows[0] || {}).slice(0, 6);

  const scroller = el("div", "mini-table-scroll mini-panel");
  const drawer = el("div", "mini-row-drawer mini-panel");
  drawer.hidden = true;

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
      const btn = el("button", "mini-th-btn");
      btn.type = "button";
      const arrow = sortKey === k ? (sortDesc ? " ↓" : " ↑") : "";
      btn.textContent = `${k}${arrow}`;
      btn.addEventListener("click", () => {
        if (sortKey === k) sortDesc = !sortDesc;
        else { sortKey = k; sortDesc = false; }
        draw();
      });
      th.appendChild(btn);
      htr.appendChild(th);
    }
    thead.appendChild(htr);
    t.appendChild(thead);

    const tbody = el("tbody");
    for (const row of list) {
      const tr = el("tr", "mini-tr-clickable");
      for (const k of cols) {
        const v = row[k];
        const td = el("td", typeof v === "number" ? "mini-num" : null);
        if (k === spec.badge && v != null) {
          td.appendChild(el("span", "mini-badge", fmt(v)));
        } else if (k === spec.metric_field && typeof v === "number" && extent) {
          const cellBar = el("div", "mini-cell-bar");
          cellBar.appendChild(el("span", "mini-num", fmt(v)));
          const track = el("div", "mini-meter-track mini-meter-inline");
          const fill = el("div", "mini-meter-fill");
          const pct = extent.min >= 0 && extent.max > 0 ? Math.max(4, (v / extent.max) * 100) : Math.max(4, ((v - extent.min) / extent.span) * 100);
          fill.style.width = `${Math.min(100, pct).toFixed(1)}%`;
          track.appendChild(fill);
          cellBar.appendChild(track);
          td.appendChild(cellBar);
        } else {
          td.textContent = fmt(v);
        }
        tr.appendChild(td);
      }
      tr.addEventListener("click", () => {
        drawer.hidden = false;
        drawer.replaceChildren();
        const top = el("div", "mini-panel-head");
        top.appendChild(el("strong", "mini-panel-title", fmt(val(row, spec.primary)) || "Row Inspector"));
        const close = el("button", "mini-btn mini-btn-sm", "Close");
        close.type = "button";
        close.addEventListener("click", () => { drawer.hidden = true; });
        top.appendChild(close);
        drawer.appendChild(top);
        const dl = el("dl", "mini-meta mini-meta-inspector");
        for (const [k, v] of Object.entries(row)) {
          if (v == null || v === "") continue;
          dl.appendChild(el("dt", "mini-eyebrow", k));
          dl.appendChild(el("dd", typeof v === "number" ? "mini-num" : null, fmt(v)));
        }
        drawer.appendChild(dl);
      });
      tbody.appendChild(tr);
    }
    t.appendChild(tbody);
    scroller.appendChild(t);
  }

  draw();
  wrap.append(scroller, drawer);
  return wrap;
}

// ---- 8. Timeline (chronological rail + event panels) ------------------------
function renderTimeline(spec, rows, extent) {
  const ol = el("ol", "mini-timeline");
  for (const row of rows) {
    const li = el("li", "mini-timeline-item");
    li.appendChild(el("time", "mini-timeline-date mini-eyebrow", fmt(val(row, spec.date)) || "—"));
    li.appendChild(panelCard(spec, row, extent, { cls: "mini-panel mini-timeline-card", hideDate: true }));
    ol.appendChild(li);
  }
  return ol;
}

// ---- 9 & 10. Cards / Gallery ------------------------------------------------
function renderGridLayout(spec, rows, extent, cls) {
  const wrap = el("div", cls);
  for (const row of rows) {
    wrap.appendChild(panelCard(spec, row, extent, { showImage: spec.layout === "gallery" || spec.image !== NONE }));
  }
  return wrap;
}

function renderComponent(spec, rows, extent) {
  if (!rows.length) {
    const empty = el("div", "mini-empty mini-panel", "No records match the current filter.");
    return empty;
  }
  // Grouped rendering for non-self-grouping layouts when group_by is explicitly set
  const selfGrouping = spec.layout === "tabs" || spec.layout === "kanban" || spec.layout === "split_panel" || spec.layout === "carousel";
  if (!selfGrouping && spec.group_by !== NONE) {
    const groups = [...Map.groupBy(rows, (r) => String(fmt(r[spec.group_by]) || "—"))];
    const outer = el("div", "mini-groups");
    for (const [name, members] of groups) {
      const sec = el("section", "mini-group-section");
      const h = el("div", "mini-group-head");
      h.appendChild(el("span", "mini-eyebrow", spec.group_by));
      h.appendChild(el("h3", "mini-group-title", name));
      h.appendChild(el("span", "mini-count", String(members.length)));
      sec.appendChild(h);
      sec.appendChild(renderSingleLayout(spec, members, extent));
      outer.appendChild(sec);
    }
    return outer;
  }
  return renderSingleLayout(spec, rows, extent);
}

function renderSingleLayout(spec, rows, extent) {
  switch (spec.layout) {
    case "carousel": return renderCarousel(spec, rows, extent);
    case "accordion": return renderAccordion(spec, rows, extent);
    case "tabs": return renderTabs(spec, rows, extent);
    case "split_panel": return renderSplitPanel(spec, rows, extent);
    case "kanban": return renderKanban(spec, rows, extent);
    case "bento": return renderBento(spec, rows, extent);
    case "data_grid": return renderDataGrid(spec, rows, extent);
    case "timeline": return renderTimeline(spec, rows, extent);
    case "gallery": return renderGridLayout(spec, rows, extent, "mini-gallery");
    default: return renderGridLayout(spec, rows, extent, "mini-cards");
  }
}

// ---- Top-level entrypoint ---------------------------------------------------
export function renderSpec(spec, rows, into, policy = null) {
  into.replaceChildren();

  // Apply 6-axis Design System attributes
  const design = { ...DEFAULT_DESIGN, ...(spec.design || {}) };
  into.dataset.aesthetic = design.aesthetic;
  into.dataset.surface = design.surface;
  into.dataset.density = design.density;
  into.dataset.corners = design.corners;
  into.dataset.typography = design.typography;
  into.dataset.accentMode = design.accent_mode;

  // Reset & apply scoped policy CSS custom properties
  for (const prop of ["--ds-accent", "--ds-bg", "--ds-border-w", "--ds-blur", "--ds-eyebrow-transform", "--ds-zebra"]) {
    into.style.removeProperty(prop);
  }
  for (const [k, v] of Object.entries(policy?.tokens || {})) {
    if (k.startsWith("--ds-")) into.style.setProperty(k, String(v));
  }
  into.dataset.zebra = policy?.tokens?.["--ds-zebra"] === "1" ? "true" : "false";

  // Sort base rows
  let baseRows = rows.slice();
  const effSpec = { ...spec };
  if (effSpec.layout === "timeline" && effSpec.date !== NONE && effSpec.sort_by === NONE) {
    effSpec.sort_by = effSpec.date;
  }
  if (effSpec.sort_by !== NONE) {
    const k = effSpec.sort_by;
    baseRows.sort((a, b) => (a[k] == null || b[k] == null ? cmp(a[k], b[k]) : cmp(a[k], b[k]) * (effSpec.sort_desc ? -1 : 1)));
  }

  // Header chrome
  const header = el("div", "mini-view-head");
  const titleBlock = el("div", "mini-view-title-block");
  titleBlock.appendChild(el("h2", "mini-view-title", effSpec.title || "Generated View"));
  const tags = el("div", "mini-view-tags");
  tags.appendChild(el("span", "mini-chip", effSpec.layout.replace("_", " ")));
  tags.appendChild(el("span", "mini-chip", design.aesthetic.replace("_", " ")));
  tags.appendChild(el("span", "mini-chip", `${design.surface} · ${design.density}`));
  titleBlock.appendChild(tags);
  header.appendChild(titleBlock);
  into.appendChild(header);

  const kpiSlot = el("div", "mini-kpi-slot");
  const filterSlot = el("div", "mini-filter-slot");
  const bodySlot = el("div", "mini-body-slot");
  into.append(kpiSlot, filterSlot, bodySlot);

  // Interactive client-side filter state
  let query = "";
  let activeFacet = null;
  let sortDirFlip = false;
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
    if (sortDirFlip) filtered = filtered.slice().reverse();

    const extent = metricExtent(filtered.length ? filtered : baseRows, effSpec.metric_field);

    kpiSlot.replaceChildren();
    if (effSpec.summary_strip) {
      kpiSlot.appendChild(renderSummaryStrip(effSpec, baseRows, filtered));
    }

    bodySlot.replaceChildren();
    bodySlot.appendChild(renderComponent(effSpec, filtered, extent));
  }

  if (effSpec.filter_bar) {
    const bar = el("div", "mini-filter-bar mini-panel");
    const search = el("input", "mini-search");
    search.type = "search";
    search.placeholder = `Filter ${baseRows.length} records…`;
    search.addEventListener("input", () => { query = search.value.trim(); drawView(); });
    bar.appendChild(search);

    if (facetValues.length >= 2) {
      const pills = el("div", "mini-facet-pills");
      const allBtn = el("button", "mini-pill is-active", "All");
      allBtn.type = "button";
      const allBtns = [allBtn];
      const selectFacet = (valOrNull, btn) => {
        activeFacet = valOrNull;
        allBtns.forEach((b) => b.classList.toggle("is-active", b === btn));
        drawView();
      };
      allBtn.addEventListener("click", () => selectFacet(null, allBtn));
      pills.appendChild(allBtn);
      for (const fv of facetValues) {
        const b = el("button", "mini-pill", fv);
        b.type = "button";
        b.addEventListener("click", () => selectFacet(fv, b));
        allBtns.push(b);
        pills.appendChild(b);
      }
      bar.appendChild(pills);
    }

    const flipBtn = el("button", "mini-btn mini-btn-sm", "⇅ Reverse");
    flipBtn.type = "button";
    flipBtn.addEventListener("click", () => { sortDirFlip = !sortDirFlip; flipBtn.classList.toggle("is-active", sortDirFlip); drawView(); });
    bar.appendChild(flipBtn);

    filterSlot.appendChild(bar);
  }

  drawView();
}
