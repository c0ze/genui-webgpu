// Spec + rows → DOM, from the page's own components. Record text is only ever
// set with textContent; images only from http(s) or data:image URLs.
import { isImage } from "./data.js";

export const NONE = "none";
export const LAYOUTS = ["cards", "list", "table", "gallery", "timeline"];
// Each style is a set of CSS variables and a few rules under #view[data-style=…] in index.html.
export const STYLES = ["paper", "terminal", "workbench", "editorial"];

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}
const val = (row, k) => (k && k !== NONE ? row[k] : undefined);
const fmt = (v) => (typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "number" ? v.toLocaleString("en") : v ?? "");

function img(src, alt) {
  if (!isImage(src)) return null;
  const i = el("img");
  i.src = src; i.alt = alt || ""; i.loading = "lazy"; i.referrerPolicy = "no-referrer";
  i.addEventListener("error", () => i.remove());
  return i;
}

function item(spec, row, cls) {
  const box = el("article", cls);
  const im = spec.layout === "gallery" ? img(val(row, spec.image), val(row, spec.primary)) : null;
  if (im) box.appendChild(im);
  const head = el("div", "head");
  head.appendChild(el("strong", null, fmt(val(row, spec.primary))));
  const badge = val(row, spec.badge);
  if (badge !== undefined && badge !== null) head.appendChild(el("span", "badge", fmt(badge)));
  box.appendChild(head);
  const second = val(row, spec.secondary);
  if (spec.layout !== "list" && second != null && spec.secondary !== spec.primary) box.appendChild(el("p", "body", fmt(second)));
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
    for (const k of spec.columns) r.appendChild(el("td", typeof row[k] === "number" ? "num" : null, fmt(row[k])));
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

const cmp = (a, b) => (a == null) - (b == null) || (a > b ? 1 : a < b ? -1 : 0);   // empty values last

export function renderSpec(spec, rows, into, style) {
  into.replaceChildren();
  into.dataset.style = STYLES.includes(style) ? style : "paper";
  into.appendChild(el("h2", null, spec.title));
  let list = rows.slice();
  if (spec.layout === "timeline" && spec.date !== NONE && spec.sort_by === NONE) spec = { ...spec, sort_by: spec.date };
  if (spec.sort_by !== NONE) {
    const k = spec.sort_by;
    list.sort((a, b) => (a[k] == null || b[k] == null ? cmp(a[k], b[k]) : cmp(a[k], b[k]) * (spec.sort_desc ? -1 : 1)));
  }
  const groups = spec.group_by !== NONE ? [...Map.groupBy(list, (r) => String(fmt(r[spec.group_by]) || "—"))] : [[null, list]];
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
