// Spec + rows + policy -> interactive MiniUI DOM.
//
// Safety invariant: every record value, title, badge and label reaches the DOM
// through textContent (the `el()` helper) or a DOM property; no HTML string is
// ever parsed. Image sources must pass isImage() (http(s) image URLs or
// data:image), link hrefs must be http(s). Custom components from a registry
// receive the same helpers.
import { AESTHETICS, DEFAULT_DESIGN, LAYOUTS, NONE, isImage, rowLinks, sanitizeToken } from "../core/index.js";
// Optional core helpers (feature-detected: older cores do not have them).
import * as core from "../core/index.js";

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
// The latest render per root: timers of an older render must not touch a newer one.
const renderGens = new WeakMap();
let tabsUid = 0;
const BUILTIN_SELF_GROUPING = new Set(["tabs", "kanban", "split_panel", "carousel"]);
export const DEFAULT_PAGE_SIZE = 60;
const SEARCH_DEBOUNCE_MS = 100;
const MAX_FACET_PILLS = 8;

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
const sortRows = (list, k, desc) =>
  list.sort((a, b) => (a[k] == null || b[k] == null ? cmp(a[k], b[k]) : cmp(a[k], b[k]) * (desc ? -1 : 1)));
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

// min/max with a loop: Math.min(...nums) overflows the stack on large arrays.
export function numericExtent(values) {
  let min = Infinity, max = -Infinity, n = 0;
  for (const v of values) {
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    n++;
  }
  return n ? { min, max, count: n } : null;
}

export function metricExtent(rows, field) {
  if (!field || field === NONE) return null;
  let min = Infinity, max = -Infinity, n = 0;
  for (const r of rows) {
    const v = r?.[field];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    n++;
  }
  if (!n) return null;
  return { min, max, span: max - min || max || 1 };
}

function meterPct(value, extent, floor) {
  const pct = extent.min >= 0 && extent.max > 0
    ? (value / extent.max) * 100
    : ((value - extent.min) / extent.span) * 100;
  return Math.max(floor, Math.min(100, pct));
}

function meterBar(label, value, extent, text) {
  if (typeof value !== "number" || !Number.isFinite(value) || !extent) return null;
  const wrap = el("div", "mini-meter");
  const top = el("div", "mini-meter-head");
  top.appendChild(el("span", "mini-eyebrow", label));
  top.appendChild(el("strong", "mini-num", text ?? fmt(value)));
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

// An http(s) URL safe for an <a href>, or null.
function safeHref(url) {
  if (typeof url !== "string") return null;
  const s = url.trim();
  if (!/^https?:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

// ---- semantic formatting -------------------------------------------------------
// Per-field formats: explicit `formats` first, then confident local inference
// (years, ids, ISO dates), then `inferredFormats` (e.g. from prepare()) and
// core.inferFormats() when the core has it.

const YEAR_WORDS = new Set(["year", "years", "yr", "founded", "born", "premiered", "released", "established", "built", "vintage"]);
const ID_WORDS = new Set(["id", "uid", "pk", "ids"]);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const SKIP_AGGREGATE = new Set(["year", "id", "date", "datetime", "text", "raw"]);

function nameTokens(key) {
  return String(key ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export const isIdField = (key) => nameTokens(key).some((t) => ID_WORDS.has(t));

// Infer a display kind for one field from its name and values; null = default.
export function inferFieldKind(key, rows, sample = 400) {
  const tokens = nameTokens(key);
  let n = 0, nums = 0, ints = 0, yearish = 0, strs = 0, dates = 0, datetimes = 0;
  for (const r of rows || []) {
    const v = r?.[key];
    if (v === null || v === undefined || v === "") continue;
    if (++n > sample) { n = sample; break; }
    if (typeof v === "number" && Number.isFinite(v)) {
      nums++;
      if (Number.isInteger(v)) {
        ints++;
        if (v >= 1000 && v <= 2999) yearish++;
      }
    } else if (typeof v === "string") {
      strs++;
      const s = v.trim();
      if (ISO_DATE.test(s)) dates++;
      else if (ISO_DATETIME.test(s)) datetimes++;
    }
  }
  if (!n) return null;
  if (nums === n && ints === n) {
    if (yearish === n && tokens.some((t) => YEAR_WORDS.has(t))) return "year";
    if (tokens.some((t) => ID_WORDS.has(t))) return "id";
    return null;
  }
  if (strs === n && (dates + datetimes) / n >= 0.9) return datetimes ? "datetime" : "date";
  return null;
}

// Normalize a `formats` entry: a function, a kind string ("year", "id",
// "integer", "number", "percent", "currency:EUR", "date", "datetime", "text"),
// an object { kind | type | format, currency?, ... } or Intl.NumberFormat options.
function normalizeKind(x) {
  if (typeof x === "function") return x;
  if (typeof x === "string" && x) return x;
  if (x && typeof x === "object") {
    const k = x.kind ?? x.type ?? x.format;
    if (typeof k === "string" && k) return k === "currency" && x.currency ? `currency:${x.currency}` : k;
    return x; // Intl.NumberFormat options
  }
  return undefined;
}

const intlCache = new Map();
function intl(type, locale, options) {
  const key = `${type}|${locale || ""}|${JSON.stringify(options)}`;
  let f = intlCache.get(key);
  if (!f) {
    const Ctor = type === "date" ? Intl.DateTimeFormat : Intl.NumberFormat;
    try { f = new Ctor(locale || undefined, options); } catch {
      try { f = new Ctor(undefined, options); } catch { f = new Ctor(); }
    }
    if (intlCache.size > 256) intlCache.clear();
    intlCache.set(key, f);
  }
  return f;
}

function fmtNumber(v, locale, options) {
  return intl("number", locale || "en", options || { maximumFractionDigits: Number.isInteger(v) ? 0 : 2 }).format(v);
}

// ISO date (YYYY-MM-DD) → "Nov 28, 2026"; ISO date-time → date + time. Else null.
export function formatDate(v, locale) {
  if (typeof v === "number" && Number.isFinite(v)) {
    return intl("date", locale, { dateStyle: "medium" }).format(v);
  }
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (ISO_DATE.test(s)) {
    const [y, m, d] = s.split("-").map(Number);
    const t = Date.UTC(y, m - 1, d);
    const dt = new Date(t);
    if (Number.isNaN(t) || dt.getUTCDate() !== d || dt.getUTCMonth() !== m - 1) return null;
    return intl("date", locale, { dateStyle: "medium", timeZone: "UTC" }).format(t);
  }
  if (ISO_DATETIME.test(s)) {
    const t = Date.parse(s);
    if (Number.isNaN(t)) return null;
    return intl("date", locale, { dateStyle: "medium", timeStyle: "short" }).format(t);
  }
  return null;
}

function formatWith(kind, v, locale) {
  if (v === null || v === undefined) return "";
  if (typeof kind === "function") {
    try {
      const s = kind(v);
      return s === null || s === undefined ? "" : String(s);
    } catch {
      return fmtDefault(v, locale);
    }
  }
  if (kind && typeof kind === "object") {
    return typeof v === "number" && Number.isFinite(v) ? fmtNumber(v, locale, kind) : fmtDefault(v, locale);
  }
  if (typeof kind !== "string") return fmtDefault(v, locale);
  const [name, arg] = kind.split(":");
  switch (name) {
    case "year":
    case "id":
    case "raw":
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    case "text":
      return typeof v === "boolean" ? fmtDefault(v, locale) : typeof v === "object" ? JSON.stringify(v) : String(v);
    case "integer":
      return typeof v === "number" ? fmtNumber(v, locale, { maximumFractionDigits: 0 }) : fmtDefault(v, locale);
    case "number":
      return typeof v === "number" ? fmtNumber(v, locale, { maximumFractionDigits: arg ? Math.min(20, Number(arg) || 0) : 2 }) : fmtDefault(v, locale);
    case "percent":
      return typeof v === "number" ? `${fmtNumber(v, locale, { maximumFractionDigits: 1 })}%` : fmtDefault(v, locale);
    case "currency":
      if (typeof v !== "number") return fmtDefault(v, locale);
      try {
        return intl("number", locale || "en", { style: "currency", currency: (arg || "USD").toUpperCase() }).format(v);
      } catch {
        return fmtDefault(v, locale);
      }
    case "date":
    case "datetime":
      return formatDate(v, locale) ?? fmtDefault(v, locale);
    default:
      return fmtDefault(v, locale);
  }
}

function fmtDefault(v, locale) {
  if (typeof v === "number" && Number.isFinite(v)) return fmtNumber(v, locale);
  const out = fmt(v);
  return typeof out === "string" ? out : String(out);
}

// One formatter per render: kinds are inferred lazily, once per field.
export function makeFormatter(rows, options = {}) {
  const locale = typeof options.locale === "string" && options.locale ? options.locale : null;
  const user = options.formats && typeof options.formats === "object" ? options.formats : {};
  const hinted = options.inferredFormats && typeof options.inferredFormats === "object" ? options.inferredFormats : {};
  const list = Array.isArray(rows) ? rows : [];
  let coreKinds;
  const kinds = new Map();
  const kindOf = (k) => {
    if (kinds.has(k)) return kinds.get(k);
    let kind = Object.prototype.hasOwnProperty.call(user, k) ? normalizeKind(user[k]) : undefined;
    if (kind === undefined) kind = inferFieldKind(k, list) ?? undefined;
    if (kind === undefined && Object.prototype.hasOwnProperty.call(hinted, k)) kind = normalizeKind(hinted[k]);
    if (kind === undefined) {
      if (coreKinds === undefined) {
        coreKinds = null;
        if (typeof core.inferFormats === "function") {
          try {
            const got = core.inferFormats(list);
            if (got && typeof got === "object") coreKinds = got;
          } catch { /* an older/different signature: ignore */ }
        }
      }
      kind = coreKinds ? normalizeKind(coreKinds[k]) : undefined;
    }
    kind = kind ?? null;
    kinds.set(k, kind);
    return kind;
  };
  return {
    locale,
    kindOf,
    format: (k, v) => formatWith(k && k !== NONE ? kindOf(k) : null, v, locale),
  };
}

// ---- export helpers ------------------------------------------------------------

function exportColumns(rows) {
  const seen = new Set();
  for (const r of rows) for (const k of Object.keys(r || {})) seen.add(k);
  return [...seen];
}

function csvCell(v) {
  if (v === null || v === undefined) return "";
  let s = typeof v === "object" ? JSON.stringify(v) : String(v);
  // A text cell a spreadsheet would run as a formula gets a leading apostrophe.
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

// Rows → RFC 4180 CSV (CRLF line ends, quoted cells, formula-injection guard).
export function toCSV(rows, columns) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && typeof r === "object") : [];
  const cols = Array.isArray(columns) && columns.length ? columns : exportColumns(list);
  const lines = [cols.map(csvCell).join(",")];
  for (const r of list) lines.push(cols.map((k) => csvCell(r[k])).join(","));
  return lines.join("\r\n");
}

export function toJSON(rows) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && typeof r === "object") : [];
  return JSON.stringify(list.map((r) => ({ ...r })), null, 2);
}

function fileSlug(title) {
  return String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "records";
}

// Save text as a file: a Blob URL on a temporary <a download>, revoked after the click.
export function downloadText(text, filename, type) {
  if (typeof Blob !== "function" || typeof URL?.createObjectURL !== "function") return false;
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  a.hidden = true;
  (document.body || document.documentElement).appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  return true;
}

// ---- crosslinks ---------------------------------------------------------------

function navDetail(link, row, c) {
  const idx = c.indexOf(row);
  const rowLabel = String(c.f(c.spec.primary, primaryVal(row, c.spec.primary)) || "").trim();
  return {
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
  };
}

// A crosslink control. Single http(s) links are real <a href> when there is
// no navigator (or `hrefLinks` asks for anchors): the browser opens them, and
// middle-click / copy-link always work. With a navigator, a plain click goes to
// onNavigate (returning false lets the browser follow the href). Lists of links
// need a navigator; without one there is no control (null).
function xrefButton(link, row, c, opts = {}) {
  const { text, compact = false, cls = "mini-xref" } = opts;
  const href = link.type === "single" ? safeHref(link.url) : null;
  const asAnchor = !!href && (!c.onNavigate || c.hrefLinks);
  if (!asAnchor && !c.onNavigate) return null;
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
  const b = asAnchor ? el("a", cls) : button(cls);
  if (asAnchor) {
    b.href = href;
    b.target = "_blank";
    b.rel = "noopener noreferrer";
  }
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
    if (asAnchor) {
      // Modified clicks (new tab/window, download) stay with the browser.
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || (e.button ?? 0) !== 0) return;
      if (!c.onNavigate) return;
      const handled = c.onNavigate(navDetail(link, row, c));
      if (handled !== false) e.preventDefault();
      return;
    }
    e.preventDefault();
    c.onNavigate?.(navDetail(link, row, c));
  });
  b.addEventListener("keydown", (e) => e.stopPropagation());
  return b;
}

const usableLink = (link, c) => !!c.onNavigate || (link.type === "single" && !!safeHref(link.url));

function xrefStrip(row, c, shownFields = []) {
  const links = rowLinks(row);
  if (!links) return null;
  const skip = shownFields instanceof Set ? shownFields : new Set(shownFields);
  if (c.spec.image && c.spec.image !== NONE) skip.add(c.spec.image);
  const entries = Object.values(links).filter((link) => !skip.has(link.field) && !link.selfLink && !link.pairedWith && usableLink(link, c));
  if (!entries.length) return null;
  const strip = el("div", "mini-xref-strip");
  strip.setAttribute("role", "group");
  strip.setAttribute("aria-label", "Linked records");
  for (const link of entries.slice(0, 6)) {
    const node = xrefButton(link, row, c, { compact: true });
    if (node) strip.appendChild(node);
  }
  return strip.childElementCount ? strip : null;
}

function linkText(link, k) {
  return link.type === "list"
    ? `${link.urls.length} ${link.label || k}`
    : link.relation ? link.label : urlSlug(link.url);
}

function valueCell(dd, row, k, v, link, c) {
  const node = link ? xrefButton(link, row, c, { text: linkText(link, k) }) : null;
  if (node) dd.appendChild(node);
  else dd.textContent = c.f(k, v);
}

function metaGrid(spec, row, c, exclude = [], shown = null) {
  const skip = new Set([spec.primary, spec.secondary, spec.badge, spec.image, spec.date, spec.metric_field, ...exclude]);
  const cols = (spec.columns || []).filter((k) => !skip.has(k) && row[k] !== null && row[k] !== undefined && row[k] !== "");
  if (!cols.length) return null;
  const links = rowLinks(row);
  const dl = el("dl", "mini-meta");
  for (const k of cols) {
    dl.appendChild(el("dt", "mini-eyebrow", k));
    const dd = el("dd", typeof row[k] === "number" ? "mini-num" : null);
    valueCell(dd, row, k, row[k], links?.[k], c);
    dl.appendChild(dd);
    shown?.add(k);
  }
  return dl;
}

function inspectorList(row, c, skipKeys = []) {
  const skip = new Set(skipKeys);
  const links = rowLinks(row);
  const dl = el("dl", "mini-meta mini-meta-inspector");
  const seen = new Set();
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined || v === "" || skip.has(k)) continue;
    seen.add(k);
    dl.appendChild(el("dt", "mini-eyebrow", k));
    const dd = el("dd", typeof v === "number" ? "mini-num" : null);
    valueCell(dd, row, k, v, links?.[k], c);
    dl.appendChild(dd);
  }
  // Include non-enumerable HAL _links entries (e.g. TVmaze previousepisode).
  if (links) {
    for (const [k, link] of Object.entries(links)) {
      if (seen.has(k) || skip.has(k) || link.selfLink || link.pairedWith || !usableLink(link, c)) continue;
      const node = xrefButton(link, row, c, { text: link.label || urlSlug(link.url) });
      if (!node) continue;
      dl.appendChild(el("dt", "mini-eyebrow", link.relation || k));
      const dd = el("dd");
      dd.appendChild(node);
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

// Roving tabindex + ArrowUp/ArrowDown/Home/End across a list of items.
function roving(items, start, onMove) {
  const at = Math.min(Math.max(0, start), items.length - 1);
  items.forEach((it, i) => { it.tabIndex = i === at ? 0 : -1; });
  items.forEach((it, i) => {
    it.addEventListener("keydown", (e) => {
      if (e.target !== it) return;
      let next = null;
      if (e.key === "ArrowDown") next = Math.min(items.length - 1, i + 1);
      else if (e.key === "ArrowUp") next = Math.max(0, i - 1);
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = items.length - 1;
      if (next === null) return;
      e.preventDefault();
      items.forEach((x, j) => { x.tabIndex = j === next ? 0 : -1; });
      items[next].focus();
      onMove?.(next);
    });
  });
}

// ---- view state ----------------------------------------------------------------
// What a viewer changed: kept across redraws, readable via getViewState(), and
// restorable through the `viewState` option.

function normalizeView(v) {
  const s = v && typeof v === "object" ? v : {};
  const str = (x) => (typeof x === "string" && x ? x : null);
  const int = (x) => (Number.isFinite(Number(x)) && x !== null && x !== "" ? Math.max(0, Math.floor(Number(x))) : null);
  return {
    query: typeof s.query === "string" ? s.query : "",
    facet: s.facet === null || s.facet === undefined ? null : String(s.facet),
    reversed: !!s.reversed,
    sortKey: str(s.sortKey),
    sortDesc: !!s.sortDesc,
    activeTab: s.activeTab === null || s.activeTab === undefined ? null : String(s.activeTab),
    slideIndex: int(s.slideIndex),
    page: int(s.page) ?? 0,
    selectedKey: s.selectedKey === null || s.selectedKey === undefined ? null : String(s.selectedKey),
  };
}

// ---- interaction context -----------------------------------------------------
// One per renderSpec() call. Holds the callbacks, the row -> original index map,
// formatting, view state and the current selection.

function makeContext(spec, rows, into, opts, view, formatter) {
  const index = new Map();
  rows.forEach((r, i) => { if (r && typeof r === "object" && !index.has(r)) index.set(r, i); });
  const actions = Array.isArray(opts.actions) ? opts.actions.filter((a) => a && a.id != null) : [];
  const rowKey = opts.rowKey;
  const indexOf = (row) => (index.has(row) ? index.get(row) : -1);
  const keyOf = (row) => {
    const i = indexOf(row);
    try {
      if (typeof rowKey === "function") {
        const k = rowKey(row, i);
        if (k !== null && k !== undefined && k !== "") return String(k);
      } else if (typeof rowKey === "string" && rowKey) {
        const k = row?.[rowKey];
        if (k !== null && k !== undefined && k !== "") return String(k);
      }
    } catch { /* fall back to the index */ }
    return i >= 0 ? `#${i}` : null;
  };
  let selected = opts.selected && index.has(opts.selected) ? opts.selected : null;
  if (!selected && view.selectedKey !== null) {
    const m = /^#(\d+)$/.exec(view.selectedKey);
    if (m && !(typeof rowKey === "function" || (typeof rowKey === "string" && rowKey))) {
      selected = rows[Number(m[1])] ?? null;
    } else {
      selected = rows.find((r) => keyOf(r) === view.selectedKey) ?? null;
    }
  }
  if (selected) view.selectedKey = keyOf(selected);
  const onStateChange = typeof opts.onStateChange === "function" ? opts.onStateChange : null;
  return {
    spec,
    into,
    actions,
    view,
    f: formatter.format,
    kindOf: formatter.kindOf,
    onSelect: typeof opts.onSelect === "function" ? opts.onSelect : null,
    onAction: typeof opts.onAction === "function" ? opts.onAction : null,
    onNavigate: typeof opts.onNavigate === "function" ? opts.onNavigate : null,
    hrefLinks: !!opts.hrefLinks,
    selected,
    indexOf,
    keyOf,
    redraw: () => {},
    setView(patch) {
      Object.assign(view, patch);
      if (onStateChange) {
        try { onStateChange({ ...view }); } catch { /* host bug */ }
      }
    },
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
  c.setView({ selectedKey: c.keyOf(row) });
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
    titleWrap.appendChild(el("span", "mini-eyebrow mini-date-tag", c.f(spec.date, dt)));
  }
  const shown = new Set();
  const links = rowLinks(row);
  const primaryLink = links?.[spec.primary];
  const titleText = c.f(spec.primary, primaryVal(row, spec.primary)) || "Untitled";
  const titleLink = primaryLink ? xrefButton(primaryLink, row, c, { text: titleText, cls: "mini-panel-title mini-xref-title" }) : null;
  if (titleLink) {
    titleWrap.appendChild(titleLink);
    shown.add(spec.primary);
  } else {
    titleWrap.appendChild(el("strong", "mini-panel-title", titleText));
  }
  head.appendChild(titleWrap);
  const badge = val(row, spec.badge);
  if (badge !== undefined && badge !== null) head.appendChild(el("span", "mini-badge", c.f(spec.badge, badge)));
  box.appendChild(head);

  const body = el("div", "mini-panel-body");
  const second = val(row, spec.secondary);
  if (second != null && spec.secondary !== spec.primary) {
    body.appendChild(el("p", compact ? "mini-copy mini-copy-clamp" : "mini-copy", c.f(spec.secondary, second)));
  }
  const mv = val(row, spec.metric_field);
  const meter = meterBar(spec.metric_field, mv, extent, c.f(spec.metric_field, mv));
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

// Fields worth averaging: numeric, and not a year, id or date.
function aggregatable(k, c) {
  if (!k || k === NONE || isIdField(k)) return false;
  const kind = c.kindOf(k);
  return !(typeof kind === "string" && SKIP_AGGREGATE.has(kind.split(":")[0]));
}

function renderSummaryStrip(spec, allRows, filteredRows, c) {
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
    if (numKeys.includes(k) || !aggregatable(k, c)) continue;
    let sum = 0, n = 0, min = Infinity, max = -Infinity;
    for (const r of filteredRows) {
      const v = r[k];
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      sum += v;
      n++;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (n && n >= filteredRows.length * 0.5) {
      numKeys.push(k);
      kpis.push({ label: `Avg ${k}`, value: c.f(k, sum / n), sub: `range ${c.f(k, min)} – ${c.f(k, max)}` });
      if (numKeys.length >= 2) break;
    }
  }

  // Dominant category, from group_by or badge.
  const catKey = spec.group_by !== NONE ? spec.group_by : spec.badge;
  if (catKey && catKey !== NONE && kpis.length < 4) {
    const counts = new Map();
    for (const r of filteredRows) {
      const v = String(c.f(catKey, r[catKey]) || "—");
      counts.set(v, (counts.get(v) || 0) + 1);
    }
    let top = null;
    for (const e of counts) if (!top || e[1] > top[1]) top = e;
    if (top) {
      kpis.push({ label: `Top ${catKey}`, value: top[0], sub: `${top[1]} of ${filteredRows.length} (${counts.size} groups)` });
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
    b.title = String(c.f(spec.primary, primaryVal(row, spec.primary)) || `Slide ${i + 1}`);
    b.setAttribute("aria-label", `Go to slide ${i + 1}`);
    b.addEventListener("click", () => go(i, true));
    dots.appendChild(b);
    return b;
  });
  wrap.appendChild(dots);

  function go(next, user = false) {
    index = ((next % total) + total) % total;
    track.style.transform = `translateX(-${index * 100}%)`;
    counter.textContent = `${index + 1} / ${total}`;
    dotBtns.forEach((b, i) => b.classList.toggle("is-active", i === index));
    // Off-screen slides must not take focus.
    slides.forEach((s, i) => { s.inert = i !== index; });
    if (user) c.setView({ slideIndex: index });
  }

  prevBtn.addEventListener("click", () => go(index - 1, true));
  nextBtn.addEventListener("click", () => go(index + 1, true));
  wrap.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); go(index - 1, true); }
    else if (e.key === "ArrowRight") { e.preventDefault(); go(index + 1, true); }
  });

  const saved = c.view.slideIndex;
  const start = saved !== null && saved < total ? saved : c.selected ? rows.indexOf(c.selected) : -1;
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
    left.appendChild(el("strong", "mini-panel-title", c.f(spec.primary, primaryVal(row, spec.primary)) || `Item ${idx + 1}`));
    sum.appendChild(left);

    const right = el("div", "mini-acc-right");
    const mv = val(row, spec.metric_field);
    if (typeof mv === "number") right.appendChild(el("span", "mini-chip mini-num", `${spec.metric_field}: ${c.f(spec.metric_field, mv)}`));
    const dt = val(row, spec.date);
    if (dt != null) right.appendChild(el("span", "mini-eyebrow", c.f(spec.date, dt)));
    const badge = val(row, spec.badge);
    if (badge != null) right.appendChild(el("span", "mini-badge", c.f(spec.badge, badge)));
    sum.appendChild(right);
    item.appendChild(sum);

    const body = el("div", "mini-acc-body");
    const im = spec.image !== NONE ? img(val(row, spec.image), primaryVal(row, spec.primary), "mini-acc-img") : null;
    if (im) body.appendChild(im);
    const second = val(row, spec.secondary);
    if (second != null && spec.secondary !== spec.primary) body.appendChild(el("p", "mini-copy", c.f(spec.secondary, second)));
    const meter = meterBar(spec.metric_field, mv, extent, c.f(spec.metric_field, mv));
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
    ? groupBy(rows, (r) => String(c.f(groupKey, r[groupKey]) || "Other"))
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
  function selectTab(i, focus = false, user = false) {
    buttons.forEach((b, idx) => {
      const active = idx === i;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", String(active));
      b.tabIndex = active ? 0 : -1;
    });
    if (focus) buttons[i].focus();
    panelHost.setAttribute("aria-labelledby", tabId(i));
    panelHost.replaceChildren();
    const [name, members] = groups[i];
    const grid = el("div", "mini-cards");
    for (const row of members) grid.appendChild(panelCard(spec, row, extent, c));
    panelHost.appendChild(grid);
    if (user) c.setView({ activeTab: name });
  }

  groups.forEach(([name, members], idx) => {
    const btn = button("mini-tab");
    btn.setAttribute("role", "tab");
    btn.id = tabId(idx);
    btn.dataset.tab = name;
    btn.setAttribute("aria-controls", panelHost.id);
    btn.appendChild(el("span", null, name));
    btn.appendChild(el("span", "mini-count", String(members.length)));
    btn.addEventListener("click", () => selectTab(idx, false, true));
    btn.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight") { e.preventDefault(); selectTab((idx + 1) % groups.length, true, true); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); selectTab((idx - 1 + groups.length) % groups.length, true, true); }
    });
    buttons.push(btn);
    tablist.appendChild(btn);
  });

  wrap.append(tablist, panelHost);
  if (groups.length) {
    let start = c.view.activeTab !== null ? groups.findIndex(([n]) => n === c.view.activeTab) : -1;
    if (start < 0 && c.selected) start = groups.findIndex(([, m]) => m.includes(c.selected));
    selectTab(start > 0 ? start : 0);
  }
  return wrap;
}

// ---- 4. Split panel (master-detail inspector) ----------------------------------

function renderSplitPanel(spec, rows, extent, c) {
  const wrap = el("div", "mini-split");
  const master = el("div", "mini-split-master");
  master.setAttribute("role", "listbox");
  master.setAttribute("aria-label", "Records");
  const detail = el("div", "mini-split-detail mini-panel");
  detail.setAttribute("aria-live", "polite");
  const rowButtons = [];

  function showDetail(i, notify = false) {
    rowButtons.forEach((b, idx) => {
      b.classList.toggle("is-active", idx === i);
      b.setAttribute("aria-selected", String(idx === i));
      b.tabIndex = idx === i ? 0 : -1;
    });
    const row = rows[i];
    if (notify && c.onSelect) select(row, rowButtons[i], c);
    else if (notify) {
      c.selected = row;
      c.setView({ selectedKey: c.keyOf(row) });
    }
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
    const links = rowLinks(row);
    const primaryLink = links?.[spec.primary];
    const titleText = c.f(spec.primary, primaryVal(row, spec.primary)) || "Untitled";
    const titleLink = primaryLink ? xrefButton(primaryLink, row, c, { text: titleText, cls: "mini-inspector-title mini-xref-title" }) : null;
    head.appendChild(titleLink || el("h3", "mini-inspector-title", titleText));
    const badge = val(row, spec.badge);
    if (badge != null) head.appendChild(el("span", "mini-badge", c.f(spec.badge, badge)));
    detail.appendChild(head);

    const dt = val(row, spec.date);
    if (dt != null) detail.appendChild(el("div", "mini-eyebrow", `${spec.date}: ${c.f(spec.date, dt)}`));

    const second = val(row, spec.secondary);
    if (second != null && spec.secondary !== spec.primary) {
      detail.appendChild(el("p", "mini-copy mini-copy-lead", c.f(spec.secondary, second)));
    }

    const mv = val(row, spec.metric_field);
    const meter = meterBar(spec.metric_field, mv, extent, c.f(spec.metric_field, mv));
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
    top.appendChild(el("strong", null, c.f(spec.primary, primaryVal(row, spec.primary)) || `Item ${i + 1}`));
    const badge = val(row, spec.badge);
    if (badge != null) top.appendChild(el("span", "mini-badge", c.f(spec.badge, badge)));
    item.appendChild(top);

    const subText = val(row, spec.metric_field) != null
      ? `${spec.metric_field}: ${c.f(spec.metric_field, val(row, spec.metric_field))}`
      : val(row, spec.date) != null
        ? c.f(spec.date, val(row, spec.date))
        : val(row, spec.secondary) != null
          ? String(c.f(spec.secondary, val(row, spec.secondary))).slice(0, 72)
          : "";
    if (subText) item.appendChild(el("span", "mini-master-sub", subText));
    if (row === c.selected) item.classList.add("is-selected");
    item.addEventListener("click", () => showDetail(i, true));
    rowButtons.push(item);
    master.appendChild(item);
  });

  wrap.append(master, detail);
  if (rows.length) {
    const found = c.selected ? rows.indexOf(c.selected) : -1;
    const start = found > 0 ? found : 0;
    // Arrow keys move through the list; selection follows focus (listbox).
    roving(rowButtons, start, (i) => showDetail(i, true));
    showDetail(start);
  }
  return wrap;
}

// ---- 5. Kanban board ----------------------------------------------------------

function renderKanban(spec, rows, extent, c) {
  const groupKey = spec.group_by !== NONE ? spec.group_by : spec.badge;
  const groups = groupKey && groupKey !== NONE
    ? groupBy(rows, (r) => String(c.f(groupKey, r[groupKey]) || "Unassigned"))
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
// Sorting lives in the view state (drawView sorts), so filtering never resets it.

function effectiveSort(spec, view) {
  if (view.sortKey) return { key: view.sortKey, desc: !!view.sortDesc };
  if (spec.sort_by && spec.sort_by !== NONE) return { key: spec.sort_by, desc: !!spec.sort_desc };
  return { key: null, desc: false };
}

function renderDataGrid(spec, rows, extent, c) {
  const wrap = el("div", "mini-grid-shell");
  const { key: sortKey, desc: sortDesc } = effectiveSort(spec, c.view);
  const cols = spec.columns?.length ? spec.columns : Object.keys(rows[0] || {}).slice(0, 6);
  const colSet = new Set(cols);
  const extraLinksFor = (row) => {
    const links = rowLinks(row);
    if (!links) return [];
    return Object.values(links).filter((l) => !colSet.has(l.field) && !l.selfLink && !l.pairedWith && usableLink(l, c));
  };
  const hasLinksCol = rows.some((r) => extraLinksFor(r).length > 0);
  const hasActions = c.actions.length > 0;

  const scroller = el("div", "mini-table-scroll mini-panel");
  const drawer = el("div", "mini-row-drawer mini-panel");
  drawer.hidden = true;
  drawer.setAttribute("role", "region");
  drawer.setAttribute("aria-label", "Row details");

  function openDrawer(row, user = false) {
    drawer.hidden = false;
    drawer.replaceChildren();
    const top = el("div", "mini-panel-head");
    const heading = el("strong", "mini-panel-title mini-drawer-title", c.f(spec.primary, primaryVal(row, spec.primary)) || "Row Inspector");
    heading.tabIndex = -1;
    top.appendChild(heading);
    const close = button("mini-btn mini-btn-sm", "Close");
    close.addEventListener("click", () => { drawer.hidden = true; });
    top.appendChild(close);
    drawer.appendChild(top);
    const dl = inspectorList(row, c);
    if (dl) drawer.appendChild(dl);
    const actions = actionBar(row, c);
    if (actions) drawer.appendChild(actions);
    if (user) {
      // Long tables: bring the drawer into view and move focus to it.
      try { drawer.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); } catch { /* old engines */ }
      heading.focus({ preventScroll: true });
    }
  }

  const t = el("table", "mini-table");
  const thead = el("thead");
  const htr = el("tr");
  for (const k of cols) {
    const th = el("th");
    th.scope = "col";
    if (sortKey === k) th.setAttribute("aria-sort", sortDesc ? "descending" : "ascending");
    const btn = button("mini-th-btn", `${k}${sortKey === k ? (sortDesc ? " ↓" : " ↑") : ""}`);
    btn.dataset.sortCol = k;
    btn.addEventListener("click", () => {
      const cur = effectiveSort(spec, c.view);
      c.setView({ sortKey: k, sortDesc: cur.key === k ? !cur.desc : false, page: 0 });
      c.redraw();
      // The header was rebuilt: put focus back on this column's button.
      for (const b of c.into.querySelectorAll("button[data-sort-col]")) {
        if (b.dataset.sortCol === k) { b.focus(); break; }
      }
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
  const trs = [];
  let start = 0;
  rows.forEach((row, ri) => {
    const tr = el("tr", "mini-tr-clickable");
    if (row === c.selected) { tr.classList.add("is-selected"); start = ri; }
    const links = rowLinks(row);
    for (const k of cols) {
      const v = row[k];
      const link = links?.[k];
      const td = el("td", typeof v === "number" ? "mini-num" : null);
      if (k === spec.badge && v != null) {
        td.appendChild(el("span", "mini-badge", c.f(k, v)));
      } else if (k === spec.metric_field && typeof v === "number" && Number.isFinite(v) && extent) {
        const cellBar = el("div", "mini-cell-bar");
        const node = link ? xrefButton(link, row, c, { text: link.type === "list" ? `${link.urls.length}` : c.f(k, v) }) : null;
        cellBar.appendChild(node || el("span", "mini-num", c.f(k, v)));
        const track = el("div", "mini-meter-track mini-meter-inline");
        const fill = el("div", "mini-meter-fill");
        fill.style.width = `${meterPct(v, extent, 4).toFixed(1)}%`;
        track.appendChild(fill);
        cellBar.appendChild(track);
        td.appendChild(cellBar);
      } else if (link && v != null && v !== "") {
        valueCell(td, row, k, v, link, c);
      } else {
        td.textContent = c.f(k, v);
      }
      tr.appendChild(td);
    }
    if (hasLinksCol) {
      const td = el("td", "mini-xref-col");
      const extras = extraLinksFor(row);
      if (extras.length) {
        const wrapLinks = el("div", "mini-xref-cell");
        for (const link of extras.slice(0, 3)) {
          const node = xrefButton(link, row, c, { compact: true });
          if (node) wrapLinks.appendChild(node);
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
      openDrawer(row, true);
      if (c.onSelect) select(row, tr, c);
      else {
        c.selected = row;
        c.setView({ selectedKey: c.keyOf(row) });
      }
    };
    tr.addEventListener("click", activate);
    tr.addEventListener("keydown", (e) => {
      if (e.target !== tr) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); }
    });
    trs.push(tr);
    tbody.appendChild(tr);
  });
  if (trs.length) roving(trs, start);
  t.appendChild(tbody);
  scroller.appendChild(t);

  if (c.selected && rows.includes(c.selected)) openDrawer(c.selected);
  wrap.append(scroller, drawer);
  return wrap;
}

// ---- 8. Timeline ---------------------------------------------------------------

function renderTimeline(spec, rows, extent, c) {
  const ol = el("ol", "mini-timeline");
  for (const row of rows) {
    const li = el("li", "mini-timeline-item");
    const raw = val(row, spec.date);
    const time = el("time", "mini-timeline-date mini-eyebrow", c.f(spec.date, raw) || "—");
    if (typeof raw === "string" && raw) time.dateTime = raw;
    li.appendChild(time);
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
      format: c.f,
      img,
      rowLinks,
      onNavigate: c.onNavigate,
      viewState: { ...c.view },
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
    for (const [name, members] of groupBy(rows, (r) => String(c.f(spec.group_by, r[spec.group_by]) || "—"))) {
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
// object { policy, registry, actions, onSelect, onAction, statusBadge, onError, ... }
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
  const gen = (renderGens.get(into) || 0) + 1;
  renderGens.set(into, gen);
  const live = () => renderGens.get(into) === gen;

  into.replaceChildren();
  into.classList.add("miniui-root");
  into.setAttribute("data-miniui-root", "");
  if (opts.hideChrome) into.dataset.hideChrome = "true";
  else delete into.dataset.hideChrome;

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
  if (effSpec.sort_by !== NONE) sortRows(baseRows, effSpec.sort_by, effSpec.sort_desc);

  const view = normalizeView(opts.viewState);
  const formatter = makeFormatter(allInput, opts);
  const c = makeContext(effSpec, allInput, into, opts, view, formatter);
  const env = { allRows: baseRows, policy, registry: opts.registry || null, onError: opts.onError };
  const pageSize = opts.pageSize === undefined || opts.pageSize === null
    ? DEFAULT_PAGE_SIZE
    : Math.max(0, Math.floor(Number(opts.pageSize) || 0));

  // Header chrome.
  const header = el("div", "mini-view-head");
  const titleBlock = el("div", "mini-view-title-block");
  titleBlock.appendChild(el("h2", "mini-view-title", effSpec.title || "Generated View"));
  if (!opts.hideChrome) {
    const tags = el("div", "mini-view-tags");
    tags.appendChild(el("span", "mini-chip", humanize(effSpec.layout)));
    tags.appendChild(el("span", "mini-chip", humanize(design.aesthetic)));
    tags.appendChild(el("span", "mini-chip", `${design.surface} · ${design.density}`));
    titleBlock.appendChild(tags);
  }
  header.appendChild(titleBlock);
  const statusPill = el("span", "mini-status-pill");
  statusPill.setAttribute("role", "status");
  statusPill.setAttribute("aria-live", "polite");
  applyStatus(statusPill, opts.statusBadge);
  if (!opts.hideChrome) header.appendChild(statusPill);
  into.appendChild(header);

  const kpiSlot = el("div", "mini-kpi-slot");
  const filterSlot = el("div", "mini-filter-slot");
  const bodySlot = el("div", "mini-body-slot");
  const pagerSlot = el("div", "mini-pager-slot");
  into.append(kpiSlot, filterSlot, bodySlot, pagerSlot);

  // Client-side filter state lives in `view`; it only applies with a filter bar.
  const filtering = !!effSpec.filter_bar;
  const facetKey = effSpec.group_by !== NONE ? effSpec.group_by : effSpec.badge;
  const facetOf = (r) => String(c.f(facetKey, r[facetKey]) || "—");
  let facetValues = [];
  if (filtering && facetKey && facetKey !== NONE) {
    const counts = new Map();
    for (const r of baseRows) {
      const v = facetOf(r);
      counts.set(v, (counts.get(v) || 0) + 1);
    }
    facetValues = [...counts.keys()];
    if (facetValues.length > MAX_FACET_PILLS) {
      // Most common first; the rest go to a <select> so none is unreachable.
      facetValues = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([v]) => v);
    }
  }
  if (view.facet !== null && !facetValues.includes(view.facet)) view.facet = null;

  let lastFiltered = baseRows;
  let matchCount = null;

  function currentRows() {
    let filtered = baseRows;
    if (filtering) {
      if (view.facet !== null && facetKey && facetKey !== NONE) {
        filtered = filtered.filter((r) => facetOf(r) === view.facet);
      }
      if (view.query) {
        const q = view.query.toLowerCase();
        filtered = filtered.filter((r) => Object.values(r).some((v) => v != null && String(v).toLowerCase().includes(q)));
      }
    }
    if (view.sortKey) filtered = sortRows(filtered.slice(), view.sortKey, view.sortDesc);
    if (filtering && view.reversed) filtered = filtered.slice().reverse();
    return filtered;
  }

  function pager(page, pages, total) {
    const nav = el("nav", "mini-pager");
    nav.setAttribute("aria-label", "Pages");
    const prev = button("mini-btn mini-btn-sm", "← Prev");
    prev.dataset.page = "prev";
    prev.setAttribute("aria-label", "Previous page");
    prev.disabled = page <= 0;
    const next = button("mini-btn mini-btn-sm", "Next →");
    next.dataset.page = "next";
    next.setAttribute("aria-label", "Next page");
    next.disabled = page >= pages - 1;
    const from = page * pageSize + 1;
    const to = Math.min(total, (page + 1) * pageSize);
    const status = el("span", "mini-pager-status mini-num", `Showing ${fmt(from)}–${fmt(to)} of ${fmt(total)}`);
    status.setAttribute("aria-live", "polite");
    const go = (p, dir) => {
      c.setView({ page: p });
      drawView();
      pagerSlot.querySelector(`button[data-page="${dir}"]:not(:disabled)`)?.focus();
    };
    prev.addEventListener("click", () => go(page - 1, "prev"));
    next.addEventListener("click", () => go(page + 1, "next"));
    nav.append(prev, status, next);
    return nav;
  }

  function drawView() {
    const filtered = currentRows();
    lastFiltered = filtered;

    const extent = metricExtent(filtered.length ? filtered : baseRows, effSpec.metric_field);

    kpiSlot.replaceChildren();
    if (effSpec.summary_strip) kpiSlot.appendChild(renderSummaryStrip(effSpec, baseRows, filtered, c));

    let shown = filtered;
    pagerSlot.replaceChildren();
    if (pageSize > 0 && filtered.length > pageSize && effSpec.layout !== "carousel") {
      const pages = Math.ceil(filtered.length / pageSize);
      const page = Math.min(Math.max(0, view.page | 0), pages - 1);
      view.page = page;
      shown = filtered.slice(page * pageSize, (page + 1) * pageSize);
      pagerSlot.appendChild(pager(page, pages, filtered.length));
    } else {
      view.page = 0;
    }

    if (matchCount) {
      matchCount.textContent = filtered.length === baseRows.length
        ? `${fmt(baseRows.length)} records`
        : `${fmt(filtered.length)} of ${fmt(baseRows.length)} match`;
    }

    bodySlot.replaceChildren();
    bodySlot.appendChild(renderComponent(effSpec, shown, extent, c, env));
  }
  c.redraw = drawView;

  if (filtering) {
    const bar = el("div", "mini-filter-bar mini-panel");
    const search = el("input", "mini-search");
    search.type = "search";
    search.placeholder = `Filter ${baseRows.length} records…`;
    search.setAttribute("aria-label", "Filter records");
    search.value = view.query;
    // Debounced while typing; immediate on Enter and when cleared.
    let timer = 0;
    const applyQuery = () => {
      clearTimeout(timer);
      timer = 0;
      if (!live()) return;
      const q = search.value.trim();
      if (q === view.query) return;
      c.setView({ query: q, page: 0 });
      drawView();
    };
    search.addEventListener("input", () => {
      clearTimeout(timer);
      if (!search.value.trim()) applyQuery();
      else timer = setTimeout(applyQuery, SEARCH_DEBOUNCE_MS);
    });
    search.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); applyQuery(); }
    });
    bar.appendChild(search);

    if (facetValues.length >= 2) {
      const pills = el("div", "mini-facet-pills");
      pills.setAttribute("role", "group");
      pills.setAttribute("aria-label", `Filter by ${facetKey}`);
      const pillValues = facetValues.length > MAX_FACET_PILLS ? facetValues.slice(0, MAX_FACET_PILLS - 1) : facetValues;
      const rest = facetValues.length > MAX_FACET_PILLS ? facetValues.slice(MAX_FACET_PILLS - 1) : [];
      const allBtn = button("mini-pill", "All");
      const allBtns = [[null, allBtn]];
      let more = null;
      const paint = () => {
        for (const [v, b] of allBtns) {
          const on = v === view.facet;
          b.classList.toggle("is-active", on);
          b.setAttribute("aria-pressed", String(on));
        }
        if (more) {
          more.value = rest.includes(view.facet) ? view.facet : "";
          more.classList.toggle("is-active", rest.includes(view.facet));
        }
      };
      const selectFacet = (value) => {
        c.setView({ facet: value, page: 0 });
        paint();
        drawView();
      };
      allBtn.addEventListener("click", () => selectFacet(null));
      pills.appendChild(allBtn);
      for (const fv of pillValues) {
        const b = button("mini-pill", fv);
        b.addEventListener("click", () => selectFacet(fv));
        allBtns.push([fv, b]);
        pills.appendChild(b);
      }
      if (rest.length) {
        more = el("select", "mini-facet-select");
        more.setAttribute("aria-label", `More ${facetKey} values`);
        const placeholder = el("option", null, `More (${rest.length})…`);
        placeholder.value = "";
        more.appendChild(placeholder);
        for (const fv of rest) {
          const o = el("option", null, fv);
          o.value = fv;
          more.appendChild(o);
        }
        more.addEventListener("change", () => selectFacet(more.value === "" ? null : more.value));
        pills.appendChild(more);
      }
      paint();
      bar.appendChild(pills);
    }

    const flipBtn = button("mini-btn mini-btn-sm", "⇅ Reverse");
    const paintFlip = () => {
      flipBtn.classList.toggle("is-active", view.reversed);
      flipBtn.setAttribute("aria-pressed", String(view.reversed));
    };
    paintFlip();
    flipBtn.addEventListener("click", () => {
      c.setView({ reversed: !view.reversed, page: 0 });
      paintFlip();
      drawView();
    });
    bar.appendChild(flipBtn);

    // Export what the filter shows (every page), as CSV or JSON.
    const exp = el("div", "mini-export");
    exp.setAttribute("role", "group");
    exp.setAttribute("aria-label", "Export filtered records");
    for (const [format, label, type] of [["csv", "CSV", "text/csv;charset=utf-8"], ["json", "JSON", "application/json"]]) {
      const b = button("mini-btn mini-btn-sm mini-export-btn", label);
      b.dataset.export = format;
      b.title = `Download the filtered records as ${label}`;
      b.addEventListener("click", () => {
        const list = lastFiltered;
        const text = format === "csv" ? toCSV(list) : toJSON(list);
        const filename = `${fileSlug(effSpec.title)}.${format}`;
        if (typeof opts.onExport === "function") {
          let res;
          try { res = opts.onExport({ format, rows: list, text, filename }); } catch { res = undefined; }
          if (res === false) return;
        }
        downloadText(text, filename, type);
      });
      exp.appendChild(b);
    }
    bar.appendChild(exp);

    matchCount = el("span", "mini-match-count");
    matchCount.setAttribute("role", "status");
    matchCount.setAttribute("aria-live", "polite");
    bar.appendChild(matchCount);

    filterSlot.appendChild(bar);
  }

  drawView();

  return {
    root: into,
    spec: effSpec,
    redraw: drawView,
    setStatus: (status) => applyStatus(statusPill, status),
    get selected() { return c.selected; },
    getViewState: () => ({ ...view }),
    get filteredRows() { return lastFiltered.slice(); },
  };
}
