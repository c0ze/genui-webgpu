// Synthetic datasets for the training set: a domain's rows, then the mess real
// backends add (renamed or cryptic keys, dropped and noise fields, nesting,
// gaps, numbers as text, HTML, wrappers, CSV and JSON lines), and viewer hints
// that refer to fields by their meaning. Deterministic for a given seed.
import { DOMAINS, NOISE, cap } from "./domains.mjs";

export function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r = {
    next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), float: (lo, hi) => lo + next() * (hi - lo),
    bool: (p = 0.5) => next() < p, pick: (xs) => xs[Math.floor(next() * xs.length)],
    shuffle: (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; },
    weighted: (pairs) => { let x = next() * pairs.reduce((s, [w]) => s + w, 0); for (const [w, v] of pairs) { if ((x -= w) < 0) return v; } return pairs.at(-1)[1]; },
  };
  return r;
}

// ---- keys -------------------------------------------------------------------------

const words = (k) => k.split(/[_\s.]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean).map((w) => w.toLowerCase());
const STYLES = {
  same: (k) => k,
  camel: (k) => words(k).map((w, i) => (i ? cap(w) : w)).join(""),
  pascal: (k) => words(k).map(cap).join(""),
  upper: (k) => words(k).join("_").toUpperCase(),
  abbrev: (k) => words(k).map((w) => (w.length <= 4 ? w : w.replace(/(?<=.)[aeiou]/g, "").slice(0, 4))).join("_"),
  kebab: (k) => words(k).join("-"),
};

function renameKeys(r, keys) {
  const style = r.weighted([[45, "same"], [14, "camel"], [6, "pascal"], [6, "upper"], [10, "abbrev"], [4, "kebab"], [10, "cryptic"], [5, "prefixed"]]);
  if (style === "cryptic") {
    const form = r.pick(["f", "col", "field_", "col_", "F"]);
    const order = r.shuffle(keys);
    return { style, map: Object.fromEntries(order.map((k, i) => [k, `${form}${i + 1}`])) };
  }
  if (style === "prefixed") {
    const p = r.pick(["item_", "x_", "rec_", "data_"]);
    return { style, map: Object.fromEntries(keys.map((k) => [k, p + k])) };
  }
  return { style, map: Object.fromEntries(keys.map((k) => [k, STYLES[style](k)])) };
}

// ---- one dataset -----------------------------------------------------------------

const numText = (v) => (Number.isInteger(v) && Math.abs(v) >= 1000 ? v.toLocaleString("en") : String(v));

export function makeDataset(seed, domain) {
  const r = rng(seed);
  const n = domain.series ? r.int(12, 72) : r.weighted([[3, r.int(3, 6)], [6, r.int(7, 20)], [3, r.int(21, 45)]]);
  let rows = Array.from({ length: n }, (_, i) => domain.row(r, i));
  const notes = [];
  // Some fields go (never the first, keep at least three).
  const all = Object.keys(rows[0]);
  const keep = all.filter((k, i) => i === 0 || !r.bool(r.bool(0.3) ? 0.35 : 0.1));
  const kept = keep.length >= 3 ? keep : all.slice(0, 3);
  if (kept.length < all.length) notes.push(`dropped ${all.length - kept.length}`);
  // Noise fields.
  const noise = r.shuffle(NOISE).slice(0, r.weighted([[35, 0], [30, 1], [20, 2], [10, 3], [5, 5]]));
  if (noise.length) notes.push(`noise ${noise.length}`);
  const { style, map } = renameKeys(r, kept);
  notes.push(`keys ${style}`);
  const textNums = r.bool(0.12), html = r.bool(0.08), gaps = r.bool(0.3) ? r.float(0.02, 0.15) : 0;
  const nestKey = r.bool(0.15) ? r.pick(["details", "info", "attributes", "fields"]) : null;
  const nested = nestKey ? new Set(r.shuffle(kept.slice(1)).slice(0, r.int(1, 3))) : new Set();
  if (textNums) notes.push("numbers as text");
  if (html) notes.push("html");
  if (gaps) notes.push("gaps");
  if (nestKey) notes.push(`nested under ${nestKey}`);
  rows = rows.map((row) => {
    const out = {};
    for (const k of kept) {
      let v = row[k];
      if (gaps && k !== kept[0] && r.bool(gaps)) { const g = r.pick(["null", "na", "missing", "unknown"]); if (g === "missing") continue; v = g === "null" ? null : g === "na" ? "n/a" : "unknown"; }
      else if (textNums && typeof v === "number") v = numText(v);
      else if (html && typeof v === "string" && v.length < 60 && !/^https?:/.test(v) && r.bool(0.3)) v = `<b>${v}</b>`;
      if (nested.has(k)) (out[nestKey] ??= {})[map[k]] = v; else out[map[k]] = v;
    }
    for (const f of noise) { const [k, v] = f(r); out[k] = v; }
    return out;
  });
  // The fields' meanings under their new names, for hints.
  const field = (k) => (nested.has(k) ? `${nestKey}.${map[k]}` : map[k]);
  const sorts = (domain.sort || []).filter(([k]) => kept.includes(k)).map(([k, label, phrase]) => ({ key: field(k), label, phrase }));
  const groups = (domain.group || []).filter(([k]) => kept.includes(k)).map(([k, label]) => ({ key: field(k), label }));
  const labels = Object.fromEntries(kept.map((k) => [field(k), words(k).join(" ")]));
  // The wrapper or text form.
  const shape = domain.series && r.bool(0.4) ? "columns" : r.weighted([[40, "array"], [8, "results"], [7, "data"], [6, "items"], [4, "payload"], [3, "response"], [12, "csv"], [8, "ndjson"], [5, "loose"], [3, "matrix"]]);
  notes.push(shape);
  return { domain: domain.name, n, notes, input: wrap(r, rows, shape), sorts, groups, labels, cryptic: style === "cryptic" };
}

function wrap(r, rows, shape) {
  const flat = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v && typeof v === "object" && !Array.isArray(v) ? JSON.stringify(v) : v]));
  switch (shape) {
    case "array": return rows;
    case "results": return { count: rows.length, next: null, results: rows };
    case "data": return { data: rows, meta: { page: 1, per_page: rows.length } };
    case "items": return { total: rows.length + r.int(0, 500), items: rows };
    case "payload": return { ok: true, payload: { entries: rows } };
    case "response": return { response: { numFound: rows.length, docs: rows } };
    case "columns": {
      const keys = Object.keys(rows[0]);
      return { latitude: 35.6, longitude: 139.6, series: Object.fromEntries(keys.map((k) => [k, rows.map((x) => x[k] ?? null)])) };
    }
    case "matrix": { const keys = [...new Set(rows.flatMap(Object.keys))]; return [keys, ...rows.map((x) => keys.map((k) => (x[k] && typeof x[k] === "object" ? JSON.stringify(x[k]) : x[k] ?? null)))]; }
    case "ndjson": return rows.map((x) => JSON.stringify(x)).join("\n");
    case "loose": return "[\n" + rows.map((x) => "  {" + Object.entries(x).map(([k, v]) => `${/^[A-Za-z_]\w*$/.test(k) ? k : JSON.stringify(k)}: ${typeof v === "string" ? `'${v.replace(/'/g, "")}'` : v === null ? "None" : JSON.stringify(v)}`).join(", ") + ", },").join("\n") + "\n]";
    case "csv": {
      const keys = [...new Set(rows.flatMap(Object.keys))];
      const cell = (v) => { const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      return [keys.join(","), ...rows.map((x) => keys.map((k) => cell(x[k])).join(","))].join("\n");
    }
  }
  throw new Error(shape);
}

// ---- hints ------------------------------------------------------------------------

// Hints name fields by meaning ("cheapest first"), sometimes by key ("sort by
// price_eur"), ask for a look or a layout, or narrow the fields.
export function makeHint(r, ds, desc) {
  const present = (k) => desc.some((d) => d.key === k);
  const sorts = ds.sorts.filter((s) => present(s.key)), groups = ds.groups.filter((g) => present(g.key));
  const has = (kind) => desc.some((d) => d.kind === kind);
  const named = desc.filter((d) => ds.labels[d.key]);
  const opts = [];
  for (const s of sorts) opts.push([4, () => r.pick([`${s.phrase} first`, `sort by ${s.label}`, `${s.phrase} on top`, `rank by ${s.label}`, `sort by ${s.key}`, `show the ${s.phrase} ones first`])]);
  for (const g of groups) opts.push([3, () => r.pick([`group by ${g.label}`, `one section per ${g.label}`, `split them by ${g.label}`, `grouped by ${g.key}`])]);
  opts.push([2, () => r.pick(["make it look like an old Amiga", "retro computer style", "terminal look please", "hacker green on black", "like a magazine", "make it elegant, like a book", "plain and simple", "dark terminal style"])]);
  opts.push([2, () => r.pick(["as a table", "show it as a table", "just a simple list", "cards please", "a compact list"])]);
  if (has("image")) opts.push([2, () => r.pick(["show the pictures", "big images", "photo grid"])]);
  if (has("date")) opts.push([2, () => r.pick(["on a timeline", "newest first", "oldest first", "in date order", "what happened most recently?"])]);
  if (named.length >= 3) opts.push([2, () => { const [a, b] = r.shuffle(named).slice(0, 2); return r.pick([`only show ${ds.labels[a.key]} and ${ds.labels[b.key]}`, `just ${ds.labels[a.key]} and ${ds.labels[b.key]}`, `I only care about ${ds.labels[a.key]}`]); }]);
  if (sorts.length && groups.length) opts.push([2, () => { const s = r.pick(sorts), g = r.pick(groups); return `group by ${g.label}, ${s.phrase} first`; }]);
  if (sorts.length) opts.push([1, () => { const s = r.pick(sorts); return `${s.phrase} first, retro style`; }]);
  return r.weighted(opts)();
}

export { DOMAINS };
