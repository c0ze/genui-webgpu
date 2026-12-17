// SpecCache: a persistent cache of generated MiniUI specs.
//
// A spec depends only on the shape of the data (schemaSignature), the style
// contract (hashPolicy), the viewer's hint, the model (and the hash of its
// effective configuration, so new weights under an old id miss), the schema
// mode and the registered custom components. A `namespace` separates apps
// that share one origin (several projects on one GitHub Pages user site). Once one is generated, the same view can be
// drawn on the next visit in 0 ms without touching the GPU.
//
// Storage is IndexedDB (db "miniui-gen-spec-cache", store "specs") in the
// browser. In Node, SSR, private windows or any context where IndexedDB is
// missing or refuses to open, the cache falls back to an in-memory Map with the
// same behaviour. Entries expire after their TTL and the store is capped at
// `maxEntries`, evicting the least recently used first.

export const CACHE_DB = "miniui-gen-spec-cache";
export const CACHE_STORE = "specs";
export const DEFAULT_TTL_MS = 7 * 86_400_000;
export const DEFAULT_MAX_ENTRIES = 500;
const KEY_VERSION = "v2";

// cyrb53: a fast, well-distributed 53-bit string hash (public domain).
export function hashString(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const clone = (v) => {
  if (v === undefined) return v;
  try { return structuredClone(v); } catch { return JSON.parse(JSON.stringify(v)); }
};

const normHint = (hint) => String(hint ?? "").trim().replace(/\s+/g, " ").toLowerCase();

// ---- backends ------------------------------------------------------------------

class MemoryBackend {
  constructor() { this.name = "memory"; this.map = new Map(); }
  async get(key) { return clone(this.map.get(key)); }
  async put(record) { this.map.set(record.key, clone(record)); }
  async touch(key, access) { const r = this.map.get(key); if (r) r.access = access; }
  async delete(key) { this.map.delete(key); }
  async clear() { this.map.clear(); }
  async count() { return this.map.size; }
  async evict(now, maxEntries) {
    let removed = 0;
    for (const [k, r] of this.map) if (r.expires <= now) { this.map.delete(k); removed++; }
    const over = this.map.size - maxEntries;
    if (over > 0) {
      const oldest = [...this.map.values()].sort((a, b) => a.access - b.access).slice(0, over);
      for (const r of oldest) { this.map.delete(r.key); removed++; }
    }
    return removed;
  }
}

const req = (r) => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

class IndexedDBBackend {
  constructor(idb, dbName, storeName) {
    this.name = "indexeddb";
    this.idb = idb;
    this.dbName = dbName;
    this.storeName = storeName;
    this.db = null;
  }

  async open() {
    if (this.db) return this.db;
    const open = this.idb.open(this.dbName, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(this.storeName)) {
        const store = db.createObjectStore(this.storeName, { keyPath: "key" });
        store.createIndex("access", "access");
      }
    };
    this.db = await new Promise((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error || new Error("IndexedDB open failed"));
      open.onblocked = () => reject(new Error("IndexedDB open blocked"));
    });
    // Another tab upgrading the schema: let go so it can proceed.
    this.db.onversionchange = () => { this.db.close(); this.db = null; };
    return this.db;
  }

  async tx(mode, fn) {
    const db = await this.open();
    const t = db.transaction(this.storeName, mode);
    const done = new Promise((resolve, reject) => {
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error("IndexedDB transaction aborted"));
    });
    const out = await fn(t.objectStore(this.storeName));
    await done;
    return out;
  }

  get(key) { return this.tx("readonly", (s) => req(s.get(key))); }
  put(record) { return this.tx("readwrite", (s) => req(s.put(record))); }
  delete(key) { return this.tx("readwrite", (s) => req(s.delete(key))); }
  clear() { return this.tx("readwrite", (s) => req(s.clear())); }
  count() { return this.tx("readonly", (s) => req(s.count())); }
  touch(key, access) {
    return this.tx("readwrite", async (s) => {
      const r = await req(s.get(key));
      if (r) { r.access = access; await req(s.put(r)); }
    });
  }

  evict(now, maxEntries) {
    return this.tx("readwrite", async (s) => {
      let removed = 0;
      const all = await req(s.getAll());
      const live = [];
      for (const r of all) {
        if (r.expires <= now) { s.delete(r.key); removed++; } else live.push(r);
      }
      const over = live.length - maxEntries;
      if (over > 0) {
        live.sort((a, b) => a.access - b.access);
        for (const r of live.slice(0, over)) { s.delete(r.key); removed++; }
      }
      return removed;
    });
  }
}

// ---- the cache -------------------------------------------------------------------

export class SpecCache {
  /**
   * @param {object} [options]
   * @param {string} [options.dbName]
   * @param {string} [options.storeName]
   * @param {number} [options.maxEntries]  cap on stored specs (LRU eviction)
   * @param {number} [options.ttlMs]       default time to live
   * @param {boolean} [options.memoryOnly] skip IndexedDB entirely
   * @param {IDBFactory|null} [options.indexedDB] injectable factory
   * @param {() => number} [options.now]   injectable clock (tests)
   * @param {string} [options.namespace]   prefix for every key (apps sharing an origin)
   */
  constructor(options = {}) {
    this.namespace = options.namespace ? String(options.namespace) : "";
    this.dbName = options.dbName || CACHE_DB;
    this.storeName = options.storeName || CACHE_STORE;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.now = options.now || (() => Date.now());
    this.hits = 0;
    this.misses = 0;
    this.writes = 0;
    const idb = options.memoryOnly ? null : (options.indexedDB !== undefined ? options.indexedDB : globalThis.indexedDB);
    this.backend = idb ? new IndexedDBBackend(idb, this.dbName, this.storeName) : new MemoryBackend();
    this.fallbackReason = idb ? null : "IndexedDB unavailable";
  }

  get backendName() { return this.backend.name; }

  // Any IndexedDB failure (private mode, quota, blocked) moves the cache to
  // memory for the rest of the session instead of breaking generation.
  async run(op) {
    try {
      return await op(this.backend);
    } catch (err) {
      if (this.backend.name === "memory") throw err;
      this.fallbackReason = String(err && err.message ? err.message : err);
      this.backend = new MemoryBackend();
      return op(this.backend);
    }
  }

  /**
   * Stable cache key for one generation request. `namespace` is joined to the
   * cache's own namespace; `modelConfigHash` identifies the model's weights and
   * library (see modelConfigHash() in config.js).
   */
  makeKey({
    schemaSig = "",
    policyHash = "auto",
    hint = "",
    modelId = "rules",
    schemaMode = "positional",
    registryKey = "",
    namespace = "",
    modelConfigHash = "",
  } = {}) {
    const ns = [this.namespace, namespace ? String(namespace) : ""].filter(Boolean).join("/");
    const parts = [KEY_VERSION, ns, modelId, modelConfigHash, schemaMode, schemaSig, policyHash, registryKey, normHint(hint)];
    return `${KEY_VERSION}:${ns ? `${encodeURIComponent(ns)}:` : ""}${modelId}:${schemaMode}:${hashString(JSON.stringify(parts))}`;
  }

  async get(key) {
    const now = this.now();
    const rec = await this.run((b) => b.get(key));
    if (!rec) { this.misses++; return undefined; }
    if (rec.expires <= now) {
      this.misses++;
      await this.run((b) => b.delete(key));
      return undefined;
    }
    this.hits++;
    this.run((b) => b.touch(key, now)).catch(() => {});
    return rec.value;
  }

  async set(key, value, ttlMs = this.ttlMs) {
    const now = this.now();
    const record = { key, value: clone(value), created: now, access: now, expires: now + Math.max(0, ttlMs) };
    await this.run((b) => b.put(record));
    this.writes++;
    await this.run((b) => b.evict(now, this.maxEntries));
    return true;
  }

  async delete(key) { await this.run((b) => b.delete(key)); }

  async clear() {
    await this.run((b) => b.clear());
    this.hits = 0;
    this.misses = 0;
    this.writes = 0;
  }

  /** Remove expired entries now; returns how many were removed. */
  async prune() { return this.run((b) => b.evict(this.now(), this.maxEntries)); }

  async stats() {
    const entries = await this.run((b) => b.count());
    return {
      backend: this.backend.name,
      dbName: this.dbName,
      storeName: this.storeName,
      namespace: this.namespace,
      entries,
      maxEntries: this.maxEntries,
      ttlMs: this.ttlMs,
      hits: this.hits,
      misses: this.misses,
      writes: this.writes,
      fallbackReason: this.fallbackReason,
    };
  }
}
