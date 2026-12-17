// miniui-gen core · data: messy input → clean rows → a description the model reads.
// deterministic: the model never repairs data, it only sees the result.
// Each step records what it repaired, so the page can say so.

const NULLISH = new Set(["", "unknown", "n/a", "na", "none", "null", "undefined", "-", "?"]);

// ---- text → value: JSON, then loose JSON, NDJSON or CSV -----------------------

export function parseLoose(text, fixes) {
  const t = text.trim();
  try { return JSON.parse(t); } catch {}
  // One JSON object per line (logs, exports).
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length > 1 && lines.every((l) => /^\s*[{[]/.test(l))) {
    try { const v = lines.map((l) => JSON.parse(l)); fixes.push(`read ${v.length} JSON lines`); return v; } catch {}
  }
  // JSON5-ish and Python-ish: comments, trailing commas, single quotes,
  // unquoted keys, NaN, True/False/None.
  if (/^[{[]/.test(t)) {
    const repaired = t
      .replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'])\/\/.*$/gm, "$1")
      .replace(/'([^'\\]*(?:\\.[^'\\]*)*)'/g, (_, s) => JSON.stringify(s))
      .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
      .replace(/\bNaN\b|\bundefined\b|\bNone\b/g, "null").replace(/\bTrue\b/g, "true").replace(/\bFalse\b/g, "false")
      .replace(/,\s*([}\]])/g, "$1");
    try { const v = JSON.parse(repaired); fixes.push("repaired loose JSON (comments, quotes, trailing commas)"); return v; } catch {}
  }
  // CSV/TSV with a header line. Quoted cells may hold separators, doubled
  // quotes and line breaks.
  if (lines.length > 1) {
    const sep = (lines[0].match(/\t/g) || []).length > (lines[0].match(/,/g) || []).length ? "\t" : ",";
    const records = csvRecords(t, sep);
    const head = records[0] || [];
    if (head.length > 1 && records.length > 1) {
      fixes.push(`read CSV with ${head.length} columns`);
      return records.slice(1).map((cells) => Object.fromEntries(cells.map((v, i) => [head[i] || `col${i + 1}`, v])));
    }
  }
  throw new Error("not JSON, JSON lines or CSV");
}

// Split CSV/TSV text into records of trimmed cells. The quote state carries
// across line breaks, so a quoted cell can span lines. Blank lines are skipped.
export function csvRecords(text, sep = ",") {
  const records = [];
  let row = [], cur = "", q = false, quoted = false;
  const endCell = () => { row.push(quoted ? cur : cur.trim()); cur = ""; quoted = false; };
  const endRow = () => {
    endCell();
    if (row.some((c) => c.trim() !== "")) records.push(row.map((c) => c.trim()));
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') { q = true; quoted = true; }
    else if (c === sep) endCell();
    else if (c === "\r" && text[i + 1] === "\n") { endRow(); i++; }
    else if (c === "\n" || c === "\r") endRow();
    else cur += c;
  }
  endRow();
  return records;
}

// ---- value → rows: find the list, or zip columns into rows --------------------

const isRecordList = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === "object" && !Array.isArray(x));

function zipColumns(obj) {
  const cols = Object.entries(obj).filter(([, v]) => Array.isArray(v) && v.every((x) => x === null || typeof x !== "object"));
  const n = cols[0]?.[1].length;
  if (cols.length < 2 || !n || !cols.every(([, v]) => v.length === n)) return null;
  return Array.from({ length: n }, (_, i) => Object.fromEntries(cols.map(([k, v]) => [k, v[i]])));
}

export function findRows(data, fixes) {
  if (isRecordList(data)) return data;
  if (Array.isArray(data)) {
    if (data.length && data.every((x) => Array.isArray(x))) {   // [[header...], [row...], ...]
      const [head, ...body] = data;
      fixes.push("used the first array as the header");
      return body.map((r) => Object.fromEntries(r.map((v, i) => [String(head[i] ?? `col${i + 1}`), v])));
    }
    fixes.push("wrapped plain values as rows");
    return data.map((v) => ({ value: v }));
  }
  if (!data || typeof data !== "object") return [];
  // The biggest list of records anywhere two levels down (results, docs, result, data.items, …).
  let best = null, where = "";
  const look = (obj, path, depth) => {
    for (const [k, v] of Object.entries(obj)) {
      if (isRecordList(v) && (!best || v.length > best.length)) { best = v; where = path + k; }
      else if (v && typeof v === "object" && !Array.isArray(v) && depth < 2) look(v, `${path}${k}.`, depth + 1);
    }
  };
  look(data, "", 0);
  if (best) { if (!["results", "items", "data", "rows"].includes(where)) fixes.push(`rows found under "${where}"`); return best; }
  // Columns of equal length (time series): zip them.
  const candidates = [data, ...Object.values(data).filter((v) => v && typeof v === "object" && !Array.isArray(v))];
  for (const c of candidates) {
    const rows = zipColumns(c);
    if (rows) { fixes.push(`zipped ${Object.keys(rows[0]).length} columns into ${rows.length} rows`); return rows; }
  }
  fixes.push("one object shown as one row");
  return [data];
}

// ---- rows → flat, typed rows ------------------------------------------------------

const stripHtml = (s) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
const isUrl = (v) => typeof v === "string" && /^https?:\/\//.test(v);

export function flatten(row) {
  const out = {};
  const put = (k, v) => {
    if (Array.isArray(v)) {
      if (!v.length) out[k] = null;
      else if (v.every(isUrl)) out[k] = v.length;                                     // links → a count
      else if (v.every((x) => x === null || typeof x !== "object")) out[k] = v.join(", ");
      else out[k] = v.length;
    } else out[k] = v;
  };
  for (const [k, v] of Object.entries(row || {})) {
    if (k.startsWith("_")) continue;                                                // _links, _meta
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(v)) if (!(v2 && typeof v2 === "object" && !Array.isArray(v2))) put(`${k}.${k2}`, v2);
    } else put(k, v);
  }
  return out;
}

export function normalize(rows, fixes) {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const count = { html: 0, nulls: 0, numbers: 0, missing: 0 };
  for (const k of keys) {
    const vals = rows.map((r) => r[k]);
    count.missing += vals.filter((v) => v === undefined).length;
    // "172", "1,358", " 4.5 " → numbers when most of the column reads as numbers.
    const strs = vals.filter((v) => typeof v === "string" && !NULLISH.has(v.trim().toLowerCase()));
    const numeric = strs.filter((s) => /^-?[\d,]*\.?\d+(e-?\d+)?$/i.test(s.trim().replace(/,(?=\d{3}\b)/g, "")));
    const toNumber = strs.length > 0 && numeric.length / strs.length >= 0.8;
    for (const r of rows) {
      let v = r[k];
      if (v === undefined) { r[k] = null; continue; }
      if (typeof v !== "string") continue;
      if (NULLISH.has(v.trim().toLowerCase())) { r[k] = null; count.nulls++; continue; }
      if (/<[a-z][^>]*>/i.test(v)) { v = stripHtml(v); count.html++; }
      if (toNumber && /^-?[\d,]*\.?\d+(e-?\d+)?$/i.test(v.trim().replace(/,(?=\d{3}\b)/g, ""))) {
        v = Number(v.trim().replace(/,/g, "")); count.numbers++;
      } else if (/^(true|false|yes|no)$/i.test(v.trim()) && vals.every((x) => x == null || typeof x === "boolean" || /^(true|false|yes|no)$/i.test(String(x).trim()))) {
        v = /^(true|yes)$/i.test(v.trim());
      }
      r[k] = v;
    }
  }
  if (count.numbers) fixes.push(`${count.numbers} numbers read from text`);
  if (count.nulls) fixes.push(`${count.nulls} placeholders ("unknown", "n/a", …) treated as empty`);
  if (count.html) fixes.push(`HTML stripped from ${count.html} values`);
  if (count.missing) fixes.push(`${count.missing} missing fields across rows`);
  return rows;
}

// ---- rows → what the model reads ------------------------------------------------

export const isImage = (v) => typeof v === "string" && (/^data:image\//.test(v) || /^https?:\/\/\S+\.(png|jpe?g|gif|webp|svg|avif)(\?\S*)?$/i.test(v));
export const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v));

export function describe(rows) {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return keys.map((key) => {
    const present = rows.map((r) => r[key]).filter((v) => v !== null && v !== undefined && v !== "");
    const share = (pred) => present.length ? present.filter(pred).length / present.length : 0;
    const kind = !present.length ? "empty"
      : share((v) => typeof v === "number") >= 0.9 ? "number"
      : share((v) => typeof v === "boolean") >= 0.9 ? "boolean"
      : share(isImage) >= 0.8 ? "image"
      : share(isDate) >= 0.75 ? "date"
      : share(isUrl) >= 0.8 ? "link"
      : present.some((v) => String(v).length > 80) ? "long text" : "short text";
    const distinct = new Set(present.map(String)).size;
    // Data values reach the prompt: keep the example short and on one line.
    const sample = kind === "image" ? "(image url)" : String(present[0] ?? "").replace(/\s+/g, " ").slice(0, 48);
    return { key, kind, distinct, filled: present.length, sample };
  }).filter((d) => d.kind !== "empty");
}

// What the model is shown: the best-filled fields, links last, at most `max`.
// The prompt and the schema both use this list, so every slot stays answerable.
export function forModel(desc, rows, max = 16) {
  const rank = (d) => (d.kind === "link" ? 1 : 0) * 10 - d.filled / rows;
  return desc.filter((d) => d.filled / rows >= 0.5).sort((a, b) => rank(a) - rank(b)).slice(0, max)
    .sort((a, b) => desc.indexOf(a) - desc.indexOf(b));
}

// The whole pipeline: text or value in, rows + description + what was repaired out.
export function prepare(input) {
  const fixes = [];
  const value = typeof input === "string" ? parseLoose(input, fixes) : input;
  const rows = normalize(findRows(value, fixes).map(flatten).filter((r) => Object.keys(r).length), fixes);
  const all = describe(rows), desc = forModel(all, rows.length);
  if (desc.length < all.length) fixes.push(`model sees ${desc.length} of ${all.length} fields (sparse and link fields dropped)`);
  return { rows, desc, fixes };
}

// ---- stable hashing (spec caches, policy keys) ------------------------------------

// JSON with object keys sorted at every depth, so equal values give equal text.
export function stableStringify(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

// cyrb53: a fast, well-mixed 53-bit string hash. Not cryptographic; it only keys caches.
export function hashString(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, "0");
}

// Cardinality bucket: the part of `distinct` that changes which layout fits.
export function cardinalityBucket(d) {
  if (d.distinct <= 1) return "one";
  if (d.filled > 0 && d.distinct === d.filled) return "unique";
  if (d.distinct <= 8) return "few";
  return "many";
}

// Fingerprint of a description: field keys (in order, since positional slots
// follow that order), kinds and cardinality buckets. Two datasets with the same
// shape share a signature even when their values differ, so a cached spec can
// be reused. Samples and exact counts are left out on purpose.
export function schemaSignature(desc) {
  // JSON tuples: no key or kind can forge a delimiter and collide with another shape.
  const canon = JSON.stringify((desc || []).map((d) => [String(d.key), d.kind, cardinalityBucket(d)]));
  return `sig_${hashString(canon)}`;
}
