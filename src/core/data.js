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
  // unquoted keys, NaN, True/False/None. A tokenizer, so text inside strings
  // ("True Detective", "https://…", "don't") is never touched.
  if (/^[{[]/.test(t)) {
    try { const v = JSON.parse(repairLooseJson(t)); fixes.push("repaired loose JSON (comments, quotes, trailing commas)"); return v; } catch {}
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

const LOOSE_LITERALS = { True: "true", False: "false", None: "null", NaN: "null", undefined: "null" };
const isIdentStart = (c) => /[A-Za-z_$]/.test(c);
const isIdentPart = (c) => /[\w$]/.test(c);

// Loose JSON → strict JSON text, one character at a time. Double-quoted strings
// are copied verbatim, single-quoted ones re-quoted; comments, bare Python /
// JS literals, unquoted keys and trailing commas are handled only outside
// strings. The result may still be invalid: JSON.parse decides.
export function repairLooseJson(src) {
  const n = src.length;
  let out = "";
  let last = "";                     // last significant (non-space) character emitted
  const emit = (s) => { out += s; const t = s.trim(); if (t) last = t[t.length - 1]; };
  const nextSignificant = (from) => {
    let j = from;
    for (;;) {
      while (j < n && /\s/.test(src[j])) j++;
      if (src[j] === "/" && src[j + 1] === "/") { while (j < n && src[j] !== "\n") j++; continue; }
      if (src[j] === "/" && src[j + 1] === "*") { const e = src.indexOf("*/", j + 2); j = e < 0 ? n : e + 2; continue; }
      return src[j];
    }
  };
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '"') {
      let j = i + 1, inner = "";
      while (j < n && src[j] !== '"') {
        if (src[j] === "\\" && j + 1 < n) { inner += src[j] + src[j + 1]; j += 2; continue; }
        inner += src[j] === "\n" ? "\\n" : src[j] === "\r" ? "\\r" : src[j] === "\t" ? "\\t" : src[j];
        j++;
      }
      emit(`"${inner}"`);
      i = j + 1;
      continue;
    }
    if (c === "'") {
      let j = i + 1, inner = "";
      while (j < n && src[j] !== "'") {
        const ch = src[j];
        if (ch === "\\" && j + 1 < n) { const e = src[j + 1]; inner += e === "'" ? "'" : `\\${e}`; j += 2; continue; }
        inner += ch === '"' ? '\\"' : ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : ch;
        j++;
      }
      emit(`"${inner}"`);
      i = j + 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") { while (i < n && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") { const e = src.indexOf("*/", i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === "," ) {
      const next = nextSignificant(i + 1);
      if (next === "}" || next === "]") { i++; continue; }   // trailing comma
      emit(c); i++; continue;
    }
    if (isIdentStart(c) || (/\d/.test(c) && (last === "{" || last === ","))) {
      let j = i + 1;
      while (j < n && isIdentPart(src[j])) j++;
      const word = src.slice(i, j);
      const keyPosition = (last === "{" || last === ",") && nextSignificant(j) === ":";
      if (keyPosition && (isIdentStart(c) || /^\d+$/.test(word))) emit(JSON.stringify(word));
      else if (Object.prototype.hasOwnProperty.call(LOOSE_LITERALS, word)) emit(LOOSE_LITERALS[word]);
      else emit(word);
      i = j;
      continue;
    }
    emit(c);
    i++;
  }
  return out;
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

export const isImage = (v) => typeof v === "string" && (/^data:image\//.test(v) || /^https?:\/\/\S+\.(png|jpe?g|gif|webp|svg|avif)(\?\S*)?$/i.test(v));
export const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v));

// ---- hypermedia crosslinks (non-enumerable WeakMap, keeps row shape intact) -------

const ROW_LINKS = new WeakMap();

export function isLinkUrl(v) {
  if (typeof v !== "string") return false;
  const s = v.trim();
  if (!/^https?:\/\//i.test(s) || isImage(s)) return false;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function prettyFieldName(key) {
  return String(key || "")
    .replace(/^(?:properties|_links)\./, "")
    .replaceAll("_", " ")
    .trim();
}

function nonEmptyString(v) {
  return typeof v === "string" && v.trim() ? v.trim() : "";
}

function extractObjectLink(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const direct = isLinkUrl(item.url) ? item.url.trim() : isLinkUrl(item.href) ? item.href.trim() : null;
  if (direct) {
    return { url: direct, label: nonEmptyString(item.name) || nonEmptyString(item.title) || nonEmptyString(item.label) || "" };
  }
  // One-level wrapped reference (e.g. PokeAPI { ability: { name, url } }, { type: { name, url } }).
  for (const v of Object.values(item)) {
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const nested = isLinkUrl(v.url) ? v.url.trim() : isLinkUrl(v.href) ? v.href.trim() : null;
    if (nested) {
      return { url: nested, label: nonEmptyString(v.name) || nonEmptyString(v.title) || nonEmptyString(v.label) || "" };
    }
  }
  return null;
}

export function flatten(row) {
  const out = {};
  const links = {};
  const put = (k, v) => {
    if (Array.isArray(v)) {
      if (!v.length) out[k] = null;
      else if (v.every(isUrl)) {
        out[k] = v.length;                                     // links → a count
        if (v.every(isLinkUrl)) {
          links[k] = { field: k, type: "list", urls: v.map((u) => u.trim()), label: prettyFieldName(k) };
        }
      } else if (v.every((x) => x === null || typeof x !== "object")) out[k] = v.join(", ");
      else {
        out[k] = v.length;
        const items = v.map(extractObjectLink).filter(Boolean);
        if (items.length) {
          links[k] = { field: k, type: "list", urls: items.map((x) => x.url), items, label: prettyFieldName(k) };
        }
      }
    } else {
      out[k] = v;
      if (isLinkUrl(v)) {
        links[k] = { field: k, type: "single", url: v.trim(), label: prettyFieldName(k) };
      }
    }
  };
  for (const [k, v] of Object.entries(row || {})) {
    if (k === "_links" && v && typeof v === "object" && !Array.isArray(v)) {
      for (const [rel, target] of Object.entries(v)) {
        if (rel === "self") continue;
        if (target && typeof target === "object" && isLinkUrl(target.href)) {
          const field = `_links.${rel}`;
          links[field] = {
            field,
            type: "single",
            url: target.href.trim(),
            label: nonEmptyString(target.name) || nonEmptyString(target.title) || prettyFieldName(rel),
            relation: prettyFieldName(rel),
          };
        }
      }
      continue;
    }
    if (k.startsWith("_")) continue;                                                // _links, _meta
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(v)) if (!(v2 && typeof v2 === "object" && !Array.isArray(v2))) put(`${k}.${k2}`, v2);
      // Paired { name/title/label, url/href } reference (e.g. Rick & Morty origin/location, PokeAPI species),
      // never a full entity envelope like swapi.tech's `properties`.
      const nestedKeys = Object.keys(v);
      const urlProp = k !== "properties" && nestedKeys.length <= 3
        ? (isLinkUrl(v.url) ? "url" : isLinkUrl(v.href) ? "href" : null)
        : null;
      const labelProp = urlProp ? ["name", "title", "label"].find((p) => nonEmptyString(v[p])) : null;
      if (urlProp && labelProp) {
        const displayField = `${k}.${labelProp}`;
        const urlField = `${k}.${urlProp}`;
        const labelVal = v[labelProp].trim();
        links[displayField] = {
          field: displayField,
          type: "single",
          url: v[urlProp].trim(),
          label: labelVal,
          relation: prettyFieldName(k),
        };
        if (links[urlField]) {
          links[urlField].label = labelVal;
          links[urlField].pairedWith = displayField;
        }
      }
    } else put(k, v);
  }
  const nonLinkKeys = Object.keys(out).filter((k) => out[k] !== null && out[k] !== undefined && out[k] !== "" && !isLinkUrl(out[k]));
  for (const selfKey of ["url", "properties.url", "href"]) {
    if (!links[selfKey] || links[selfKey].pairedWith) continue;
    if (nonLinkKeys.length >= 4) {
      links[selfKey].selfLink = true;
    } else {
      // Summary row like PokeAPI { name, url }: attach the drill-down link onto the label field too.
      const labelField = ["name", "title", "label", "properties.name", "properties.title"].find((p) => nonEmptyString(out[p]));
      if (labelField && !links[labelField]) {
        links[labelField] = {
          field: labelField,
          type: "single",
          url: links[selfKey].url,
          label: out[labelField].trim(),
          relation: "open",
        };
        links[selfKey].label = out[labelField].trim();
        links[selfKey].pairedWith = labelField;
      }
    }
  }
  if (Object.keys(links).length) ROW_LINKS.set(out, links);
  return out;
}

export function rowLinks(row) {
  if (!row || typeof row !== "object") return null;
  if (ROW_LINKS.has(row)) return ROW_LINKS.get(row);
  // Fallback for rows passed directly to renderSpec() without prepare().
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (isLinkUrl(v)) {
      out[k] = { field: k, type: "single", url: v.trim(), label: prettyFieldName(k) };
    }
  }
  return Object.keys(out).length ? out : null;
}

// ---- crosslink resolver (fetches one or many linked JSON resources) ---------------

const COLLECTION_KEYS = ["results", "items", "data", "rows", "docs", "entries", "result"];

function isCollectionEnvelope(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  return COLLECTION_KEYS.some((k) => isRecordList(obj[k]));
}

function unwrapSingleRecord(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  // swapi.tech envelope: { message: "ok", result: { properties: { ... }, uid, description } }
  if (payload.result && typeof payload.result === "object" && !Array.isArray(payload.result)) {
    const r = payload.result;
    if (r.properties && typeof r.properties === "object" && !Array.isArray(r.properties)) {
      const merged = { ...r.properties };
      if (r.uid !== undefined && merged.uid === undefined) merged.uid = r.uid;
      if (r.description !== undefined && merged.description === undefined) merged.description = r.description;
      return merged;
    }
    return r;
  }
  // Generic single-object API envelope: { data: { ... } }
  if (payload.data && typeof payload.data === "object" && !Array.isArray(payload.data) && Object.keys(payload).length <= 3) {
    return payload.data;
  }
  return payload;
}

const isPlainRecord = (x) => !!x && typeof x === "object" && !Array.isArray(x);

// The records one fetched JSON value holds: an array of records, a collection
// envelope ({ results: [...] }, { data: [...] }, …) or a single (possibly
// enveloped) record. Used for single and batch resolution alike.
function extractRecords(val) {
  if (Array.isArray(val)) return val.filter(isPlainRecord);
  if (isCollectionEnvelope(val)) {
    const k = COLLECTION_KEYS.find((key) => isRecordList(val[key]));
    return val[k];
  }
  if (isPlainRecord(val)) return [unwrapSingleRecord(val)];
  return [];
}

function toHttpUrl(u, baseUrl) {
  if (typeof u !== "string" || !u.trim()) return null;
  let url;
  try { url = baseUrl ? new URL(u.trim(), baseUrl) : new URL(u.trim()); } catch { return null; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return isLinkUrl(url.href) ? url.href : null;
}

function extractTargetUrls(target, baseUrl) {
  let raw = [];
  if (typeof target === "string") raw = [target];
  else if (Array.isArray(target)) raw = target;
  else if (target && typeof target === "object") {
    if (Array.isArray(target.urls) && target.urls.length) raw = target.urls;
    else if (typeof target.url === "string") raw = [target.url];
  }
  const seen = new Set();
  const out = [];
  for (const u of raw) {
    // Absolute http(s) URLs keep their exact spelling (cache keys); relative
    // ones resolve against baseUrl and must still end up http(s).
    const clean = isLinkUrl(u) ? u.trim() : baseUrl ? toHttpUrl(u, baseUrl) : null;
    if (clean && !seen.has(clean)) { seen.add(clean); out.push(clean); }
  }
  return out;
}

// allowOrigins / allowUrl → one predicate over absolute URLs (null: allow all).
function urlPolicy({ allowOrigins, allowUrl } = {}) {
  const origins = allowOrigins == null ? null : new Set([].concat(allowOrigins).map((o) => {
    try { return new URL(String(o)).origin; } catch { return String(o); }
  }));
  if (!origins && typeof allowUrl !== "function") return null;
  return (href) => {
    let url;
    try { url = new URL(href); } catch { return false; }
    if (origins && !origins.has(url.origin)) return false;
    if (typeof allowUrl === "function") {
      try { return !!allowUrl(url); } catch { return false; }
    }
    return true;
  };
}

export async function resolveCrosslink(target, options = {}) {
  const {
    limit = 16,
    concurrency = 6,
    fetch: fetchImpl = globalThis.fetch,
    signal,
    cache,
    credentials = "omit",
    baseUrl,
    allowOrigins,
    allowUrl,
  } = options;
  if (typeof fetchImpl !== "function") throw new Error("fetch is not available");
  const valid = extractTargetUrls(target, baseUrl);
  if (!valid.length) throw new Error("No valid http(s) URLs to follow");
  const allowed = urlPolicy({ allowOrigins, allowUrl });
  const blocked = [];
  const urls = allowed ? valid.filter((u) => (allowed(u) ? true : (blocked.push({ url: u, error: `${safeHost(u)} is not an allowed origin` }), false))) : valid;
  if (!urls.length) throw new Error(`No allowed URLs to follow (${blocked.length} blocked by allowOrigins/allowUrl)`);

  async function fetchOne(url) {
    if (cache && typeof cache.has === "function" && cache.has(url)) return cache.get(url);
    const res = await fetchImpl(url, {
      signal,
      credentials,
      headers: { accept: "application/json, text/plain;q=0.9, */*;q=0.5" },
    });
    // A redirect may not leave the allowed origins either.
    if (allowed && typeof res?.url === "string" && res.url && !allowed(res.url)) {
      throw new Error(`${safeHost(url)} redirected to a disallowed URL`);
    }
    if (!res.ok) throw new Error(`${safeHost(url)} answered ${res.status}`);
    const ct = (res.headers?.get?.("content-type") || "").toLowerCase();
    const text = await res.text();
    if (ct.includes("text/html") || /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(text)) {
      const ext = { kind: "external", url, contentType: ct || "text/html" };
      if (cache && typeof cache.set === "function") cache.set(url, ext);
      return ext;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      if (ct && !ct.includes("json")) {
        const ext = { kind: "external", url, contentType: ct };
        if (cache && typeof cache.set === "function") cache.set(url, ext);
        return ext;
      }
      throw new Error(`Response from ${safeHost(url)} was not JSON`);
    }
    const entry = { kind: "json", value: parsed };
    if (cache && typeof cache.set === "function") cache.set(url, entry);
    return entry;
  }

  const total = valid.length;
  if (urls.length === 1) {
    const one = await fetchOne(urls[0]);
    if (one.kind === "external") {
      return { kind: "external", url: urls[0], contentType: one.contentType, urls, fetched: 0, fetchedUrls: 0, total, truncated: false, errors: blocked };
    }
    const records = extractRecords(one.value);
    // Primitive arrays / scalars: hand the value on as is (prepare() wraps them).
    const data = records.length ? records : Array.isArray(one.value) ? one.value : [one.value];
    return { kind: "data", data, urls, fetched: records.length || data.length, fetchedUrls: 1, total, truncated: false, errors: blocked };
  }

  const cap = Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 16);
  const batch = urls.slice(0, cap);
  const workers = Math.max(1, Math.min(batch.length, Number.isFinite(concurrency) ? Math.floor(concurrency) : 6));
  const slots = new Array(batch.length);
  const errors = [...blocked];
  let cursor = 0;

  async function worker() {
    while (cursor < batch.length) {
      if (signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      const idx = cursor++;
      const url = batch[idx];
      try {
        slots[idx] = await fetchOne(url);
      } catch (err) {
        if (err?.name === "AbortError" || signal?.aborted) throw err;
        errors.push({ url, error: err?.message || String(err) });
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, worker));

  const records = [];
  let external = null;
  let fetchedUrls = 0;
  for (const item of slots) {
    if (!item) continue;
    fetchedUrls++;
    if (item.kind === "external") { if (!external) external = item; continue; }
    records.push(...extractRecords(item.value));
  }

  const truncated = urls.length > batch.length;
  if (!records.length) {
    if (external) {
      return { kind: "external", url: external.url, contentType: external.contentType, urls: batch, fetched: 0, fetchedUrls, total, truncated, errors };
    }
    throw new Error(errors[0]?.error || "Could not load linked records");
  }

  return { kind: "data", data: records, urls: batch, fetched: records.length, fetchedUrls, total, truncated, errors };
}

function safeHost(u) {
  try { return new URL(u).host; } catch { return String(u); }
}

// ---- numbers from text ----------------------------------------------------------------

// Plain or comma-grouped (strictly 3-digit groups) decimals: "172", "-4.5",
// "1,358", "2.5e3". Never "12,34", ".5" or "+3".
const NUMERIC_TEXT = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e[+-]?\d+)?$/i;
const DIGITS_ONLY = /^[-+]?\d+$/;

// The number a string reads as, or null. Identifiers that only look numeric
// stay text: leading zeros ("0007", "02139") and integers past 2^53
// ("9007199254740993") would lose information as numbers.
export function parseNumericText(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!NUMERIC_TEXT.test(s)) return null;
  const intPart = s.replace(/^-/, "").split(/[.e]/i)[0].replace(/,/g, "");
  if (intPart.length > 1 && intPart[0] === "0") return null;
  if (intPart.length > 15) return null;
  const n = Number(s.replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  if (Number.isInteger(n) && !/[.e]/i.test(s) && !Number.isSafeInteger(n)) return null;
  return n;
}

// Digit strings that must stay text (zip codes, ids, big integers).
const looksLikeIdentifier = (s) => {
  const t = s.trim();
  return DIGITS_ONLY.test(t) && parseNumericText(t) === null;
};

const keepsText = (meta) => !!meta && (meta.kind === "short text" || meta.kind === "long text" || meta.type === "string" || meta.format === "id");

function nullishSet(nullish) {
  if (nullish == null) return NULLISH;
  const out = new Set();
  for (const v of typeof nullish === "string" ? [nullish] : nullish) out.add(String(v).trim().toLowerCase());
  return out;
}

export function normalize(rows, fixes, options = {}) {
  const fields = (options && options.fields) || {};
  const nulls = nullishSet(options && options.nullish);
  const isNullish = (v) => nulls.has(v.trim().toLowerCase());
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const count = { html: 0, nulls: 0, numbers: 0, missing: 0 };
  for (const k of keys) {
    const vals = rows.map((r) => r[k]);
    count.missing += vals.filter((v) => v === undefined).length;
    // "172", "1,358", " 4.5 " → numbers when most of the column reads as numbers,
    // unless the host says the field is text or a value only looks numeric
    // (one zero-padded zip code keeps the whole column as text).
    const strs = vals.filter((v) => typeof v === "string" && !isNullish(v));
    const numeric = strs.filter((s) => parseNumericText(s) !== null);
    const toNumber = !keepsText(fields[k]) && strs.length > 0 && numeric.length / strs.length >= 0.8
      && !strs.some(looksLikeIdentifier);
    for (const r of rows) {
      let v = r[k];
      if (v === undefined) { r[k] = null; continue; }
      if (typeof v !== "string") continue;
      if (isNullish(v)) { r[k] = null; count.nulls++; continue; }
      if (/<[a-z][^>]*>/i.test(v)) { v = stripHtml(v); count.html++; }
      const n = toNumber ? parseNumericText(v) : null;
      if (n !== null) {
        v = n; count.numbers++;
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

// ---- display formats (pure: never part of desc, the prompt or the signature) -------

const FORMAT_KEYS = {
  year: /year|founded|born|premiered|released/,
  id: /(^|[_.-])(id|uid|zip|postal|code|phone|isbn|sku)$|episode_id/,
  currency: /(^|[_.\s-])(price|cost|usd|eur|salary|revenue|budget|amount)s?($|[_.\s-])/,
  percent: /(^|[_.\s-])(pct|percent|percentage|rate|ratio|probability)($|[_.\s-])/,
  bytes: /(^|[_.\s-])(bytes|size_bytes|memory_bytes)$/,
  duration: /duration|runtime|_ms$|_sec$|_secs$|_seconds$|_minutes$|_mins$|elapsed/,
};

const toNum = (v) => (typeof v === "number" ? v : typeof v === "string" ? parseNumericText(v) : null);

/**
 * A display format for one column, from its key and values: "year", "id",
 * "currency", "percent", "bytes", "duration", "datetime", or null.
 */
export function inferFieldFormat(key, values) {
  const k = String(key ?? "").toLowerCase();
  const present = (Array.isArray(values) ? values : []).filter((v) => v !== null && v !== undefined && v !== "");
  const share = (pred) => (present.length ? present.filter(pred).length / present.length : 0);
  const nums = present.map(toNum);
  const numericShare = present.length ? nums.filter((n) => n !== null).length / present.length : 0;
  if (FORMAT_KEYS.year.test(k) && present.length && nums.every((n) => Number.isInteger(n) && n >= 1800 && n <= 2150)) return "year";
  if (FORMAT_KEYS.id.test(k)) return "id";
  if (!present.length) return null;
  if (numericShare >= 0.8) {
    if (FORMAT_KEYS.currency.test(k)) return "currency";
    if (FORMAT_KEYS.percent.test(k)) return "percent";
    if (FORMAT_KEYS.bytes.test(k)) return "bytes";
    if (FORMAT_KEYS.duration.test(k)) return "duration";
  } else if (FORMAT_KEYS.duration.test(k) && share((v) => typeof v === "string" && /^P(?:\d|T\d)/.test(v)) >= 0.8) {
    return "duration";                                                         // ISO 8601 "PT2H10M"
  }
  if (share(isDate) >= 0.75) return "datetime";
  return null;
}

/** Display formats for every column with one (host `format` overrides win). */
export function inferFormats(rows, fieldOverrides = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const keys = [...new Set(list.flatMap((r) => (r && typeof r === "object" ? Object.keys(r) : [])))];
  const out = {};
  for (const k of keys) {
    const forced = fieldOverrides && fieldOverrides[k] && fieldOverrides[k].format;
    const f = typeof forced === "string" && forced ? forced : inferFieldFormat(k, list.map((r) => r && r[k]));
    if (f) out[k] = f;
  }
  return out;
}

// ---- rows → what the model reads ------------------------------------------------

const FIELD_KINDS = new Set(["number", "boolean", "image", "date", "link", "long text", "short text"]);

export function describe(rows, fields = {}) {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return keys.map((key) => {
    const present = rows.map((r) => r[key]).filter((v) => v !== null && v !== undefined && v !== "");
    const share = (pred) => present.length ? present.filter(pred).length / present.length : 0;
    const meta = (fields && fields[key]) || null;
    const inferred = !present.length ? "empty"
      : share((v) => typeof v === "number") >= 0.9 ? "number"
      : share((v) => typeof v === "boolean") >= 0.9 ? "boolean"
      : share(isImage) >= 0.8 ? "image"
      : share(isDate) >= 0.75 ? "date"
      : share(isUrl) >= 0.8 ? "link"
      : present.some((v) => String(v).length > 80) ? "long text" : "short text";
    const kind = present.length && meta && FIELD_KINDS.has(meta.kind) ? meta.kind : inferred;
    const distinct = new Set(present.map(String)).size;
    // Data values reach the prompt: keep the example short and on one line.
    // Sensitive fields never show a value at all.
    const sample = meta && meta.sensitive ? "(redacted)"
      : kind === "image" ? "(image url)" : String(present[0] ?? "").replace(/\s+/g, " ").slice(0, 48);
    return { key, kind, distinct, filled: present.length, sample };
  }).filter((d) => d.kind !== "empty");
}

// What the model is shown: the best-filled fields, links last, at most `max`.
// The prompt and the schema both use this list, so every slot stays answerable.
// Host field options: `hidden` fields are never shown, a higher `priority`
// ranks a field ahead (and keeps it even when sparse).
export function forModel(desc, rows, max = 16, fields = {}) {
  const meta = (d) => (fields && fields[d.key]) || {};
  const prio = (d) => (Number.isFinite(meta(d).priority) ? meta(d).priority : 0);
  const rank = (d) => (d.kind === "link" ? 1 : 0) * 10 - d.filled / rows - prio(d) * 100;
  return desc.filter((d) => !meta(d).hidden && (d.filled / rows >= 0.5 || prio(d) > 0)).sort((a, b) => rank(a) - rank(b)).slice(0, max)
    .sort((a, b) => desc.indexOf(a) - desc.indexOf(b));
}

// ---- foreign-key link templates ------------------------------------------------------

// { author_id: "/api/users/{value}" } or "author_id:/api/users/{value}; org_id:https://…/{value}".
function parseLinkTemplates(links) {
  if (!links) return [];
  if (typeof links === "string") {
    return links.split(/[;\n]/).map((part) => {
      const at = part.indexOf(":");
      return at > 0 ? [part.slice(0, at).trim(), part.slice(at + 1).trim()] : null;
    }).filter((e) => e && e[0] && e[1]);
  }
  if (typeof links === "object") return Object.entries(links).filter(([k, v]) => k && typeof v === "string" && v.trim()).map(([k, v]) => [k, v.trim()]);
  return [];
}

/** Fill a `{value}` link template; null unless the result is an absolute http(s) URL. */
export function fillLinkTemplate(template, value, baseUrl) {
  if (value === null || value === undefined || value === "" || typeof value === "object") return null;
  const filled = String(template).replaceAll("{value}", encodeURIComponent(String(value)));
  let base = baseUrl;
  if (!base && typeof location !== "undefined" && location && location.href) base = location.href;
  let url;
  try { url = base ? new URL(filled, base) : new URL(filled); } catch { return null; }
  return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
}

function applyLinkTemplates(rows, links, { baseUrl, fields = {} } = {}) {
  const templates = parseLinkTemplates(links);
  if (!templates.length) return 0;
  let added = 0;
  for (const row of rows) {
    for (const [field, template] of templates) {
      if (!(field in row)) continue;
      const url = fillLinkTemplate(template, row[field], baseUrl);
      if (!url) continue;
      const map = ROW_LINKS.get(row) || {};
      const label = (fields[field] && typeof fields[field].label === "string" && fields[field].label) || prettyFieldName(field);
      map[field] = { field, type: "single", url, label, relation: label, template: true };
      ROW_LINKS.set(row, map);
      added++;
    }
  }
  return added;
}

// The whole pipeline: text or value in, rows + description + what was repaired out.
//   options.nullish   placeholder strings read as empty (default "unknown", "n/a", …; [] disables)
//   options.fields    per-field host semantics: { label, kind, format, hidden, sensitive, priority }
//   options.links     foreign-key templates, e.g. { author_id: "/api/users/{value}" }
//   options.baseUrl   base for relative link templates
export function prepare(input, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const fields = opts.fields && typeof opts.fields === "object" ? opts.fields : {};
  const fixes = [];
  const value = typeof input === "string" ? parseLoose(input, fixes) : input;
  const rows = normalize(findRows(value, fixes).map(flatten).filter((r) => Object.keys(r).length), fixes, { fields, nullish: opts.nullish });
  if (opts.links) {
    const n = applyLinkTemplates(rows, opts.links, { baseUrl: opts.baseUrl, fields });
    if (n) fixes.push(`${n} links built from link templates`);
  }
  const all = describe(rows, fields), desc = forModel(all, rows.length, 16, fields);
  if (desc.length < all.length) fixes.push(`model sees ${desc.length} of ${all.length} fields (sparse and link fields dropped)`);
  return { rows, desc, fixes, formats: inferFormats(rows, fields) };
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
