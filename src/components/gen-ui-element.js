// <gen-ui>: a custom element that turns JSON into an interactive MiniUI view.
//
//   <gen-ui src="/api/bugs.json" contract="swiss_brutalist" hint="group by game"></gen-ui>
//
// Frame 1 shows the instant rules spec (heuristic); if an engine is attached
// (ready, or `auto-load` set) the model's spec replaces it when it arrives.
// A monotonic run sequence drops replies that were overtaken by newer input,
// and a data sequence makes sure a run never renders data `src`/`data` no
// longer point at.
//
// Attributes: src, contract, custom-prompt, hint, model, layout, schema-mode,
//             auto-load, no-shadow, row-key, locale, hide-chrome, follow-links
// Properties: data, actions, registry, engine, policy, formats, rowKey,
//             specOverride, onSelect, onAction, onNavigate
// Methods:    refresh(), reload(), regenerate(), exportSpec(), getViewState(),
//             restoreViewState(), back(), jumpTo()
// Events (bubbling, composed): genui:spec, genui:select, genui:action,
//             genui:navigate (cancelable), genui:status, genui:error,
//             genui:statechange
import {
  ContractError,
  compilePolicy,
  hashPolicy,
  heuristic,
  layoutChoices,
  prepare,
  resolveCrosslink,
  schemaSignature,
  stableStringify,
  tidy,
} from "../core/index.js";
import { LAYOUTS, renderSpec } from "./render.js";

const ATTRIBUTES = [
  "src", "contract", "custom-prompt", "hint", "model", "layout", "schema-mode", "auto-load", "no-shadow",
  "row-key", "locale", "hide-chrome", "follow-links",
];

// What a change invalidates, from cheapest to most expensive.
const RENDER = 1;    // re-render the current spec (actions, formats, ...)
const GENERATE = 2;  // new heuristic + engine run (hint, layout, engine, ...)
const POLICY = 3;    // recompile the style policy, then generate
const DATA = 4;      // reload/re-prepare the data, then everything

const ATTR_LEVEL = {
  src: DATA,
  contract: POLICY,
  "custom-prompt": POLICY,
  hint: GENERATE,
  model: GENERATE,
  layout: POLICY,
  "schema-mode": GENERATE,
  "auto-load": GENERATE,
  "no-shadow": RENDER,
  "row-key": RENDER,
  locale: RENDER,
  "hide-chrome": RENDER,
  "follow-links": RENDER,
};

const LINK_CACHE_MAX = 64;

// Importing this module outside a browser (SSR, node --check, tooling) must not throw.
const Base = globalThis.HTMLElement ?? class {};

// One load per engine, however many elements share it.
const engineLoads = new WeakMap();

function engineState(engine) {
  if (!engine) return "none";
  let s = engine.status;
  if (typeof s === "function") {
    try { s = s.call(engine); } catch { s = null; }
  }
  if (s && typeof s === "object") s = s.state ?? s.status ?? (s.ready ? "ready" : null);
  if (engine.ready === true || engine.isReady === true) return "ready";
  return typeof s === "string" ? s : "unknown";
}

// Can the engine answer without a local model (a remote fallback is set)?
function hasRemoteFallback(engine) {
  if (!engine) return false;
  if (engine.hasRemoteFallback === true) return true;
  return typeof engine.options?.remoteFallback === "function" || typeof engine.remoteFallback === "function";
}

function loadEngine(engine, model) {
  if (typeof engine.load !== "function") return Promise.resolve();
  let p = engineLoads.get(engine);
  // A finished load is only worth reusing while the engine is still loaded: a
  // disposed or failed engine must be able to load again.
  if (p && p.settled) {
    const state = engineState(engine);
    if (state !== "ready" && state !== "loading") {
      engineLoads.delete(engine);
      p = null;
    }
  }
  if (!p || (model && p.model !== model)) {
    const load = Promise.resolve().then(() => engine.load(model));
    p = load.then(
      (v) => { p.settled = true; return v; },
      (err) => { if (engineLoads.get(engine) === p) engineLoads.delete(engine); throw err; },
    );
    p.model = model;
    p.settled = false;
    engineLoads.set(engine, p);
  }
  return p;
}

function statusFor(res) {
  if (!res) return { state: "rules", text: "rules" };
  if (res.source === "rules") {
    return res.error
      ? { state: "error", text: "rules · model failed" }
      : { state: "rules", text: "rules" };
  }
  if (res.cached) return { state: "cached", text: `cached ${Math.round(res.ms ?? 0)}ms` };
  const label = res.source === "remote" ? "remote" : "WebGPU";
  if (Number.isFinite(res.tps) && res.tps > 0) return { state: "model", text: `${label} ${Math.round(res.tps)} tok/s` };
  if (Number.isFinite(res.ms)) return { state: "model", text: `${label} ${Math.round(res.ms)}ms` };
  return { state: "model", text: label };
}

const clone = (v) => (v === null || v === undefined ? null : JSON.parse(JSON.stringify(v)));
const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

let cssSheet = null; // shared constructable sheet when cssText is provided
const registryIds = new WeakMap();
let registryUid = 0;
const identity = (obj) => {
  if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return 0;
  let id = registryIds.get(obj);
  if (!id) { id = ++registryUid; registryIds.set(obj, id); }
  return id;
};

export class GenUIElement extends Base {
  static get observedAttributes() { return ATTRIBUTES; }

  // Where the stylesheet lives; a bundler can point this elsewhere, or set
  // GenUIElement.cssText to inline the CSS (then a constructable sheet is used).
  static stylesUrl = new URL("./styles.css", import.meta.url).href;
  static cssText = null;

  #data = undefined;
  #actions = [];
  #registry = null;
  #engine = null;
  #policy = null;
  #formats = null;
  #rowKeyFn = null;
  #override = null;
  #onSelect = null;
  #onAction = null;
  #onNavigate = null;

  #mounted = false;
  #view = null;
  #renderHandle = null;
  #drawn = null;          // { prepared, policy, specText } of the view on screen
  #level = 0;
  #queued = false;
  #runSeq = 0;
  #dataSeq = 0;           // bumped whenever the data source changes
  #busy = false;
  #interrupted = false;
  #fetchAbort = null;
  #srcFlight = null;      // { url, promise } of the src fetch in flight
  #srcCache = { url: null, input: undefined };
  #prepared = null;       // { rows, desc, fixes, seq }
  #activePolicy = null;
  #spec = null;
  #specSource = null;
  #status = null;
  #viewState = {};
  #blockReuse = false;
  #fresh = false;
  #lastGen = null;        // { key, spec, source, status } of the last model/cache spec
  #lastRunAsked = false;
  #upgradeOnIdle = false;
  #engineListener = null;
  #engineSubscribed = null;
  #nav = [];              // followed crosslinks: [{ label, url, urls, data, returnView }]
  #navRootLabel = "";
  #navAbort = null;
  #navSeq = 0;
  #linkCache = new Map();

  // ---- properties ----------------------------------------------------------

  get data() { return this.#data; }
  set data(v) {
    this.#data = v;
    this.#resetNav();
    this.#invalidate(DATA);
  }

  get actions() { return this.#actions; }
  set actions(v) { this.#actions = Array.isArray(v) ? v : []; this.#invalidate(RENDER); }

  get registry() { return this.#registry; }
  set registry(v) { this.#registry = v || null; this.#invalidate(GENERATE); }

  get engine() { return this.#engine; }
  set engine(v) {
    const next = v || null;
    if (next === this.#engine) return;
    this.#unsubscribeEngine();
    this.#engine = next;
    if (this.isConnected) this.#subscribeEngine();
    this.#blockReuse = true;
    this.#invalidate(GENERATE);
  }

  get policy() { return this.#policy; }
  set policy(v) { this.#policy = v || null; this.#invalidate(POLICY); }

  // Per-field display formats: { field: "year" | "id" | "currency:EUR" | fn | Intl options }.
  get formats() { return this.#formats; }
  set formats(v) { this.#formats = isPlainObject(v) ? v : null; this.#invalidate(RENDER); }

  // A field name (mirrors the row-key attribute) or (row, index) => key.
  get rowKey() { return this.#rowKeyFn ?? this.getAttribute("row-key"); }
  set rowKey(v) {
    if (typeof v === "function") {
      this.#rowKeyFn = v;
      this.removeAttribute("row-key");
      this.#invalidate(RENDER);
    } else {
      this.#rowKeyFn = null;
      this.#setAttr("row-key", v);
      this.#invalidate(RENDER);
    }
  }

  // A spec (partial or full) that wins over rules and model; null clears it.
  get specOverride() { return this.#override; }
  set specOverride(v) {
    this.#override = isPlainObject(v) ? clone(v) : null;
    this.#invalidate(GENERATE);
  }

  // Callbacks are read when an event happens: setting one never re-renders.
  get onSelect() { return this.#onSelect; }
  set onSelect(fn) { this.#onSelect = typeof fn === "function" ? fn : null; }

  get onAction() { return this.#onAction; }
  set onAction(fn) { this.#onAction = typeof fn === "function" ? fn : null; }

  get onNavigate() { return this.#onNavigate; }
  set onNavigate(fn) { this.#onNavigate = typeof fn === "function" ? fn : null; }

  // Read-only state for hosts and tests.
  get spec() { return this.#spec; }
  get specSource() { return this.#specSource; }
  get status() { return this.#status; }
  get rows() { return this.#prepared?.rows ?? []; }
  get fixes() { return this.#prepared?.fixes ?? []; }
  get activePolicy() { return this.#activePolicy; }
  // Followed crosslinks, oldest first (empty at the root data).
  get navStack() {
    return this.#nav.map(({ label, url, urls }) => ({ label, url, urls: urls.slice() }));
  }

  // Attribute mirrors.
  get src() { return this.getAttribute("src"); }
  set src(v) { this.#setAttr("src", v); }
  get contract() { return this.getAttribute("contract"); }
  set contract(v) { this.#setAttr("contract", v); }
  get customPrompt() { return this.getAttribute("custom-prompt"); }
  set customPrompt(v) { this.#setAttr("custom-prompt", v); }
  get hint() { return this.getAttribute("hint"); }
  set hint(v) { this.#setAttr("hint", v); }
  get model() { return this.getAttribute("model"); }
  set model(v) { this.#setAttr("model", v); }
  get layout() { return this.getAttribute("layout"); }
  set layout(v) { this.#setAttr("layout", v); }
  get schemaMode() { return this.getAttribute("schema-mode"); }
  set schemaMode(v) { this.#setAttr("schema-mode", v); }
  get locale() { return this.getAttribute("locale"); }
  set locale(v) { this.#setAttr("locale", v); }
  get autoLoad() { return this.hasAttribute("auto-load"); }
  set autoLoad(v) { this.toggleAttribute("auto-load", !!v); }
  get hideChrome() { return this.hasAttribute("hide-chrome"); }
  set hideChrome(v) { this.toggleAttribute("hide-chrome", !!v); }
  get followLinks() { return this.hasAttribute("follow-links"); }
  set followLinks(v) { this.toggleAttribute("follow-links", !!v); }

  #setAttr(name, v) {
    if (v === null || v === undefined || v === false) this.removeAttribute(name);
    else this.setAttribute(name, String(v));
  }

  // ---- lifecycle --------------------------------------------------------------

  // Upgrade properties set before the element was defined (they shadow the accessors).
  #upgradeProps() {
    for (const p of ["data", "actions", "registry", "engine", "policy", "formats", "rowKey", "specOverride", "onSelect", "onAction", "onNavigate"]) {
      if (Object.prototype.hasOwnProperty.call(this, p)) {
        const v = this[p];
        delete this[p];
        this[p] = v;
      }
    }
  }

  connectedCallback() {
    if (!this.#mounted) {
      this.#upgradeProps();
      this.#mount();
    }
    this.#subscribeEngine();
    if (!this.#prepared) this.#invalidate(DATA);
    else if (this.#interrupted) this.#invalidate(GENERATE);
    else if (this.#level) this.#invalidate(this.#level);
    this.#interrupted = false;
  }

  disconnectedCallback() {
    // Drop in-flight work; reconnecting re-runs it. A finished view is kept as is.
    if (this.#busy) this.#interrupted = true;
    this.#runSeq++;
    this.#busy = false;
    this.#fetchAbort?.abort();
    this.#fetchAbort = null;
    this.#srcFlight = null;
    this.#navAbort?.abort();
    this.#navAbort = null;
    this.#unsubscribeEngine();
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue === newValue) return;
    if (name === "src") this.#resetNav();
    this.#invalidate(ATTR_LEVEL[name] ?? RENDER);
  }

  // Re-run rules + engine for the current data (e.g. after the engine finished loading).
  refresh() {
    this.#blockReuse = true;
    return this.#invalidate(GENERATE);
  }

  // Force a reload of `src` (cached input is dropped).
  reload() {
    this.#srcCache = { url: null, input: undefined };
    this.#blockReuse = true;
    return this.#invalidate(DATA);
  }

  // Ask the engine again, past its spec cache. An active specOverride stays on
  // screen; the fresh spec shows once the override is cleared.
  regenerate() {
    this.#fresh = true;
    this.#blockReuse = true;
    return this.#invalidate(GENERATE);
  }

  // A plain JSON copy of the spec on screen (or null).
  exportSpec() { return clone(this.#spec); }

  getViewState() {
    return this.#renderHandle?.getViewState?.() ?? { ...this.#viewState };
  }

  restoreViewState(state) {
    this.#viewState = isPlainObject(state) ? { ...state } : {};
    // The restored selection wins over the row selected on screen.
    this.#renderHandle = null;
    this.#emit("genui:statechange", { state: { ...this.#viewState }, restored: true });
    return this.#invalidate(RENDER);
  }

  // Crosslink navigation (follow-links): back one step, or to a depth (0 = root data).
  back() { return this.jumpTo(this.#nav.length - 1); }

  jumpTo(index) {
    const depth = Math.floor(Number(index));
    if (!Number.isFinite(depth) || depth < 0 || depth >= this.#nav.length) return Promise.resolve();
    this.#navAbort?.abort();
    this.#navAbort = null;
    this.#navSeq++;
    const returnView = this.#nav[depth].returnView;
    this.#nav = this.#nav.slice(0, depth);
    this.#viewState = returnView ? { ...returnView } : {};
    return this.#invalidate(DATA);
  }

  #mount() {
    this.#mounted = true;
    const shadow = !this.hasAttribute("no-shadow") && typeof this.attachShadow === "function";
    const host = shadow ? (this.shadowRoot ?? this.attachShadow({ mode: "open" })) : this;
    this.#installStyles(host, shadow);
    const view = document.createElement("div");
    view.setAttribute("part", "view");
    view.className = "miniui-root";
    view.setAttribute("data-miniui-root", "");
    if (shadow) host.replaceChildren(...[...host.childNodes].filter((n) => n.nodeName === "LINK" || n.nodeName === "STYLE"), view);
    else host.replaceChildren(view);
    this.#view = view;
  }

  #installStyles(host, shadow) {
    const cssText = this.constructor.cssText ?? GenUIElement.cssText;
    const url = this.constructor.stylesUrl ?? GenUIElement.stylesUrl;
    if (shadow) {
      if (cssText && "adoptedStyleSheets" in host && typeof CSSStyleSheet === "function") {
        try {
          if (!cssSheet || cssSheet.__text !== cssText) {
            cssSheet = new CSSStyleSheet();
            cssSheet.replaceSync(cssText);
            cssSheet.__text = cssText;
          }
          host.adoptedStyleSheets = [...host.adoptedStyleSheets.filter((s) => s !== cssSheet), cssSheet];
          return;
        } catch { /* fall through to <style>/<link> */ }
      }
      if (cssText) {
        const style = document.createElement("style");
        style.textContent = cssText;
        host.appendChild(style);
      } else {
        host.appendChild(this.#link(url));
      }
      return;
    }
    // Light DOM: one copy per document or enclosing shadow root.
    const root = this.getRootNode?.() ?? document;
    const target = root.nodeType === 9 ? (root.head ?? root.documentElement) : root;
    if (target.querySelector?.("[data-miniui-styles]")) return;
    if (cssText) {
      const style = document.createElement("style");
      style.setAttribute("data-miniui-styles", "");
      style.textContent = cssText;
      target.appendChild(style);
    } else {
      const link = this.#link(url);
      link.setAttribute("data-miniui-styles", "");
      target.appendChild(link);
    }
  }

  #link(url) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = url;
    return link;
  }

  // ---- engine readiness ---------------------------------------------------------

  // A rules view upgrades by itself when the attached engine becomes ready.
  #subscribeEngine() {
    const engine = this.#engine;
    if (!engine || typeof engine.addEventListener !== "function" || this.#engineSubscribed === engine) return;
    this.#unsubscribeEngine();
    const listener = (e) => {
      if (e?.detail?.state !== "ready" || !this.isConnected) return;
      if (this.#busy) { this.#upgradeOnIdle = true; return; }
      this.#maybeAutoUpgrade();
    };
    try {
      engine.addEventListener("status", listener);
      this.#engineListener = listener;
      this.#engineSubscribed = engine;
    } catch { /* not an EventTarget after all */ }
  }

  #unsubscribeEngine() {
    const engine = this.#engineSubscribed;
    if (engine && this.#engineListener && typeof engine.removeEventListener === "function") {
      try { engine.removeEventListener("status", this.#engineListener); } catch { /* ignore */ }
    }
    this.#engineSubscribed = null;
    this.#engineListener = null;
    this.#upgradeOnIdle = false;
  }

  #maybeAutoUpgrade() {
    this.#upgradeOnIdle = false;
    if (!this.#engine || this.#busy || this.#lastRunAsked || this.#override) return;
    if (!this.#prepared || this.#specSource !== "rules") return;
    this.#blockReuse = true;
    this.#invalidate(GENERATE);
  }

  // ---- update scheduling ------------------------------------------------------

  #invalidate(level) {
    if (level >= DATA) this.#dataSeq++;
    this.#level = Math.max(this.#level, level);
    if (this.#queued) return this.#pending;
    this.#queued = true;
    this.#pending = Promise.resolve().then(() => {
      this.#queued = false;
      // Not in the document yet: keep the level for connectedCallback.
      if (!this.#mounted || !this.isConnected) return undefined;
      const lvl = this.#level;
      this.#level = 0;
      return this.#update(lvl);
    });
    return this.#pending;
  }

  #pending = Promise.resolve();

  // Everything a generated spec depends on besides the data values.
  #genKey(desc, policy, hint, schemaMode) {
    return stableStringify({
      sig: schemaSignature(desc),
      policy: hashPolicy(policy),
      hint,
      schemaMode: schemaMode || null,
      layout: this.getAttribute("layout") || null,
      model: this.getAttribute("model") || null,
      registry: identity(this.#registry),
      engine: identity(this.#engine),
    });
  }

  async #update(level) {
    if (level <= RENDER) {
      this.#draw();
      return;
    }
    const seq = ++this.#runSeq;
    const stale = () => seq !== this.#runSeq;
    const allowReuse = !this.#blockReuse;
    this.#blockReuse = false;
    const fresh = this.#fresh;
    this.#fresh = false;
    this.#busy = true;
    let phase = "prepare";
    try {
      // Data the screen does not show yet (src/data changed, maybe while an
      // earlier run was in flight) is always loaded first, whatever else changed.
      if (!this.#prepared || this.#prepared.seq !== this.#dataSeq) {
        const top = this.#nav.at(-1);
        if (top?.external) {
          // A followed link that is a web page: keep offering to open it.
          this.#clearView();
          this.#prepared = null;
          this.#showExternal(top.external);
          return;
        }
        const dataSeq = this.#dataSeq;
        const input = await this.#input();
        if (stale()) return;
        if (input === undefined) {
          this.#clearView();
          this.#prepared = null;
          this.#showState("mini-empty", "No data", "Set the src attribute or the data property.");
          return;
        }
        const prepared = prepare(input);
        this.#prepared = { ...prepared, seq: dataSeq };
      }
      const { rows, desc } = this.#prepared;
      if (!rows.length || !desc.length) {
        this.#clearView();
        this.#showState("mini-empty", "No records found", "The data has no rows this view can show.");
        this.#setStatus({ state: "rules", text: "no rows" });
        return;
      }

      const registry = this.#registry;
      const engine = this.#engine;
      const hint = this.getAttribute("hint") || "";
      const schemaMode = this.getAttribute("schema-mode") || undefined;
      const state = engineState(engine);
      const autoLoad = this.hasAttribute("auto-load");
      const remote = hasRemoteFallback(engine);
      const willAsk = !!engine && (state === "ready" || autoLoad || remote);
      this.#lastRunAsked = willAsk;

      // A contract the data (or the layout pin) cannot meet is an error state,
      // never a silent fallback to layouts the contract did not allow.
      phase = "contract";
      let policy, rulesSpec;
      try {
        if (level >= POLICY || !this.#activePolicy) this.#activePolicy = this.#compilePolicy(desc, rows);
        policy = this.#activePolicy;
        // Frame 1: instant rules, never blocked on a model.
        rulesSpec = this.#forceLayout(heuristic(desc, rows, policy, { registry }));
      } catch (error) {
        this.#activePolicy = null;
        this.#spec = null;
        throw error;
      }
      const genKey = this.#genKey(desc, policy, hint, schemaMode);

      // A controlled spec wins over rules and model.
      if (this.#override) {
        phase = "override";
        const base = this.#lastGen?.key === genKey ? this.#lastGen.spec : rulesSpec;
        const merged = { ...base, ...this.#override, design: { ...(base.design || {}), ...(this.#override.design || {}) } };
        const spec = this.#forceLayout(tidy(merged, desc, rows, policy, { registry }));
        this.#show(spec, "override", { state: "override", text: "override" });
        this.#emit("genui:spec", { spec, source: "override", cached: false, ms: 0 });
        if (fresh && willAsk) {
          // regenerate() under an override: refresh the model spec underneath.
          phase = "generate";
          const res = await this.#generate(engine, { desc, rows, hint, policy, registry, schemaMode }, true, autoLoad, state, remote, stale);
          if (!res || stale()) return;
          const next = this.#forceLayout(tidy(res.spec, desc, rows, policy, { registry }));
          this.#lastGen = { key: genKey, spec: next, source: res.source === "rules" ? "rules" : res.cached ? "cache" : "model", status: statusFor(res) };
        }
        return;
      }

      // Same data shape, contract, hint and engine as the spec on screen came
      // from (a data refresh): keep that spec instead of flashing back to rules.
      if (allowReuse && !fresh && this.#lastGen?.key === genKey) {
        phase = "generate";
        const spec = this.#forceLayout(tidy(this.#lastGen.spec, desc, rows, policy, { registry }));
        this.#show(spec, this.#lastGen.source, this.#lastGen.status);
        this.#emit("genui:spec", { spec, source: this.#lastGen.source, cached: true, ms: 0, reused: true });
        this.#lastRunAsked = true;
        return;
      }

      const askText = state === "ready" ? "rules · upgrading…"
        : autoLoad ? "rules · loading model…"
        : "rules · asking remote…";
      this.#show(rulesSpec, "rules", willAsk
        ? { state: "upgrading", text: askText }
        : { state: "rules", text: engine ? "rules · model idle" : "rules" });
      this.#emit("genui:spec", { spec: rulesSpec, source: "rules", cached: false, ms: 0 });
      phase = "generate";
      if (!willAsk) {
        if (engine && typeof engine.peekCache === "function") {
          const hit = await engine.peekCache({ desc, rows, hint, policy, registry, schemaMode });
          if (!stale() && hit?.spec) {
            const spec = this.#forceLayout(tidy(hit.spec, desc, rows, policy, { registry }));
            this.#lastGen = { key: genKey, spec, source: "cache", status: statusFor(hit) };
            this.#show(spec, "cache", statusFor(hit));
            this.#emit("genui:spec", { spec, source: "cache", cached: true, ms: 0, raw: hit.model || hit.source });
          }
        }
        return;
      }

      const res = await this.#generate(engine, { desc, rows, hint, policy, registry, schemaMode }, fresh, autoLoad, state, remote, stale);
      if (!res || stale()) return;
      const spec = this.#forceLayout(tidy(res.spec, desc, rows, policy, { registry }));
      const specSource = res.source === "rules" ? "rules" : res.cached ? "cache" : "model";
      const status = statusFor(res);
      if (specSource !== "rules") this.#lastGen = { key: genKey, spec, source: specSource, status };
      this.#show(spec, specSource, status);
      this.#emit("genui:spec", {
        spec,
        source: specSource,
        cached: !!res.cached,
        ms: res.ms,
        tokens: res.tokens,
        tps: res.tps,
        raw: res.source,
      });
    } catch (error) {
      if (stale()) return;
      const contract = error instanceof ContractError || error?.name === "ContractError";
      if (contract) phase = "contract";
      if (phase === "prepare") {
        // Never leave the old rows on screen under a new source.
        this.#clearView();
        this.#prepared = null;
        this.#setStatus({ state: "error", text: "error" });
        this.#showState("mini-error", "Could not load this data", error?.message || String(error));
      } else {
        this.#setStatus({ state: "error", text: this.#spec ? "rules · model failed" : contract ? "contract error" : "error" });
        if (!this.#spec) {
          this.#showState("mini-error", contract ? "This style contract cannot show this data" : "Could not build this view", error?.message || String(error));
        }
      }
      this.#emit("genui:error", { error, phase });
    } finally {
      if (!stale()) {
        this.#busy = false;
        if (this.#upgradeOnIdle) this.#maybeAutoUpgrade();
      }
    }
  }

  // Load the engine when needed, then ask it. Null when the run went stale.
  async #generate(engine, args, fresh, autoLoad, state, remote, stale) {
    if (state !== "ready" && autoLoad) {
      try {
        await loadEngine(engine, this.getAttribute("model") || undefined);
      } catch (error) {
        // No WebGPU (or the load failed): a remote fallback can still answer.
        if (!remote) throw error;
        if (stale()) return null;
        this.#emit("genui:error", { error, phase: "load" });
      }
      if (stale()) return null;
      if (this.#specSource !== "override") {
        this.#setStatus({ state: "upgrading", text: engineState(engine) === "ready" ? "rules · upgrading…" : "rules · asking remote…" });
      }
    }
    const res = await engine.generate(fresh ? { ...args, cache: "reload", bypassCache: true } : args);
    if (stale()) return null;
    if (!res || !res.spec || typeof res.spec !== "object") throw new Error("engine returned no spec");
    return res;
  }

  #clearView() {
    this.#spec = null;
    this.#specSource = null;
    this.#renderHandle = null;
    this.#drawn = null;
  }

  async #input() {
    const top = this.#nav.at(-1);
    if (top) return top.data;
    if (this.#data !== undefined && this.#data !== null) return this.#data;
    const src = this.getAttribute("src");
    if (!src) return undefined;
    const url = new URL(src, document.baseURI).href;
    if (this.#srcCache.url === url) return this.#srcCache.input;
    // A run for the same URL joins the fetch in flight instead of restarting it.
    if (this.#srcFlight?.url === url) return this.#srcFlight.promise;
    this.#fetchAbort?.abort();
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    this.#fetchAbort = ctl;
    this.#setStatus({ state: "loading", text: "fetching…" });
    const promise = (async () => {
      const res = await fetch(url, { signal: ctl?.signal, headers: { accept: "application/json, text/plain;q=0.9, */*;q=0.5" } });
      if (!res.ok) throw new Error(`${new URL(url).host || "src"} answered ${res.status}`);
      // Text, not res.json(): prepare() repairs loose JSON, JSON lines and CSV.
      return res.text();
    })();
    const flight = { url, promise };
    this.#srcFlight = flight;
    try {
      const input = await promise;
      if (this.#srcFlight === flight) this.#srcCache = { url, input };
      return input;
    } finally {
      if (this.#srcFlight === flight) this.#srcFlight = null;
      if (this.#fetchAbort === ctl) this.#fetchAbort = null;
    }
  }

  // The contract's policy, with a `layout` pin applied. A pin the contract
  // forbids (or leaves out of its allowed layouts) is a contract error, not an
  // override. A built-in pin the data can use becomes a schema lock, so rules
  // and model both obey it; any other pin is forced onto the spec afterwards.
  #compilePolicy(desc, rows) {
    let policy = this.#policy || compilePolicy(this.getAttribute("contract") || "auto", this.getAttribute("custom-prompt") || "");
    const layout = this.getAttribute("layout");
    if (!layout) return policy;
    this.#checkPin(policy, layout);
    if (LAYOUTS.includes(layout)) {
      const eligible = layoutChoices(desc, policy, { schemaMode: "exact", registry: this.#registry, rows });
      if (eligible.includes(layout)) {
        policy = { ...policy, locks: { ...(policy.locks || {}), allowedLayouts: [layout] } };
      }
    }
    return policy;
  }

  #checkPin(policy, layout) {
    const locks = policy?.locks || {};
    const forbidden = locks.forbiddenLayouts || [];
    const allowed = locks.allowedLayouts || [];
    if (forbidden.includes(layout) || (allowed.length && !allowed.includes(layout))) {
      throw new ContractError(
        `layout="${layout}" is ${forbidden.includes(layout) ? "forbidden by" : "not allowed by"} the style contract` +
          `${policy?.id ? ` "${policy.id}"` : ""}`,
        { layout, allowedLayouts: [...allowed], forbiddenLayouts: [...forbidden] },
      );
    }
  }

  // A pinned layout wins over the model and the data, never over the contract
  // (#compilePolicy already rejected a pin the contract rules out).
  #forceLayout(spec) {
    const layout = this.getAttribute("layout");
    if (!layout || spec.layout === layout) return spec;
    const custom = this.#registry && typeof this.#registry.get === "function" && this.#registry.get(layout);
    return LAYOUTS.includes(layout) || custom ? { ...spec, layout } : spec;
  }

  // ---- crosslink navigation (follow-links) ---------------------------------------

  #resetNav() {
    if (!this.#nav.length && !this.#navAbort) return;
    this.#navAbort?.abort();
    this.#navAbort = null;
    this.#navSeq++;
    const rootView = this.#nav[0]?.returnView;
    this.#nav = [];
    if (rootView) this.#viewState = { ...rootView };
  }

  // A crosslink was clicked. Returns true when the click is handled in-app
  // (a host listener, onNavigate or follow-links), so an <a href> must not open.
  #navigate(detail) {
    try { this.#onNavigate?.(detail); } catch (error) { this.#emit("genui:error", { error, phase: "navigate" }); }
    const ev = new CustomEvent("genui:navigate", { detail, bubbles: true, composed: true, cancelable: true });
    this.dispatchEvent(ev);
    const follow = this.hasAttribute("follow-links");
    if (follow && !ev.defaultPrevented) this.#follow(detail);
    return follow || ev.defaultPrevented || !!this.#onNavigate;
  }

  async #follow(detail) {
    this.#navAbort?.abort();
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    this.#navAbort = ctl;
    const seq = ++this.#navSeq;
    const label = [detail.rowLabel, detail.label].filter(Boolean).join(" · ") || detail.url || "link";
    this.#setStatus({ state: "loading", text: "following link…" });
    try {
      const res = await resolveCrosslink(detail, { signal: ctl?.signal, cache: this.#cacheView(), limit: 16 });
      if (seq !== this.#navSeq) return;
      if (!this.#nav.length) this.#navRootLabel = this.#spec?.title || "Start";
      const frame = { label, url: detail.url, urls: (detail.urls || [detail.url]).slice(), returnView: this.getViewState() };
      if (res.kind === "external") {
        frame.data = null;
        frame.external = res.url;
        this.#nav = [...this.#nav, frame];
        this.#clearView();
        this.#prepared = null;
        this.#showExternal(res.url);
        this.#setStatus({ state: "rules", text: "external page" });
        return;
      }
      frame.data = res.data;
      this.#nav = [...this.#nav, frame];
      this.#viewState = {};
      await this.#invalidate(DATA);
    } catch (error) {
      if (seq !== this.#navSeq || error?.name === "AbortError") return;
      this.#setStatus({ state: "error", text: "link failed" });
      this.#emit("genui:error", { error, phase: "navigate", url: detail.url });
    } finally {
      if (this.#navAbort === ctl) this.#navAbort = null;
    }
  }

  // A size-capped Map view for resolveCrosslink()'s URL cache.
  #cacheView() {
    const map = this.#linkCache;
    return {
      has: (k) => map.has(k),
      get: (k) => map.get(k),
      set: (k, v) => {
        map.delete(k);
        map.set(k, v);
        while (map.size > LINK_CACHE_MAX) map.delete(map.keys().next().value);
      },
    };
  }

  #breadcrumbs() {
    if (!this.#nav.length) return null;
    const nav = document.createElement("nav");
    nav.className = "mini-breadcrumbs";
    nav.setAttribute("part", "breadcrumbs");
    nav.setAttribute("aria-label", "Breadcrumbs");
    const back = document.createElement("button");
    back.type = "button";
    back.className = "mini-btn mini-btn-sm mini-crumb-back";
    back.textContent = "← Back";
    back.addEventListener("click", () => this.back());
    nav.appendChild(back);
    const ol = document.createElement("ol");
    ol.className = "mini-crumbs";
    const labels = [this.#navRootLabel || "Start", ...this.#nav.map((f) => f.label)];
    labels.forEach((text, i) => {
      const li = document.createElement("li");
      li.className = "mini-crumb";
      if (i === labels.length - 1) {
        const cur = document.createElement("span");
        cur.setAttribute("aria-current", "page");
        cur.textContent = text;
        li.appendChild(cur);
      } else {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "mini-crumb-btn";
        b.textContent = text;
        b.addEventListener("click", () => this.jumpTo(i));
        li.appendChild(b);
      }
      ol.appendChild(li);
    });
    nav.appendChild(ol);
    return nav;
  }

  #showExternal(url) {
    this.#showState("mini-empty", "This link is a web page, not data", url);
    const box = this.#view?.querySelector(".mini-empty");
    if (!box) return;
    const a = document.createElement("a");
    a.className = "mini-xref";
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = "Open in a new tab ↗";
    box.appendChild(a);
  }

  // ---- drawing ----------------------------------------------------------------

  #show(spec, source, status) {
    const specText = stableStringify(spec);
    const same = this.#renderHandle && this.#drawn
      && this.#drawn.prepared === this.#prepared
      && this.#drawn.policy === this.#activePolicy
      && this.#drawn.specText === specText;
    this.#spec = spec;
    this.#specSource = source;
    this.#status = status;
    if (same) this.#renderHandle.setStatus(status);
    else this.#draw(specText);
    this.#emit("genui:status", { ...status, source });
  }

  #setStatus(status) {
    this.#status = status;
    if (this.#renderHandle) this.#renderHandle.setStatus(status);
    this.#emit("genui:status", { ...status, source: this.#specSource });
  }

  #draw(specText) {
    if (!this.#view) return;
    if (!this.#spec || !this.#prepared) {
      // A state panel is on screen: keep its breadcrumbs current.
      const crumbs = this.#breadcrumbs();
      this.#view.querySelector(":scope > .mini-breadcrumbs")?.remove();
      if (crumbs) this.#view.prepend(crumbs);
      return;
    }
    const rows = this.#prepared.rows;
    const prevSelected = this.#renderHandle?.selected;
    const view = { ...this.#viewState };
    // An index-based selection key only means something for the same rows.
    if (typeof view.selectedKey === "string" && /^#\d+$/.test(view.selectedKey) && this.#drawn && this.#drawn.prepared !== this.#prepared) {
      view.selectedKey = null;
    }
    const rowKey = this.#rowKeyFn ?? this.getAttribute("row-key") ?? undefined;
    this.#renderHandle = renderSpec(this.#spec, rows, this.#view, {
      selected: prevSelected && rows.includes(prevSelected) ? prevSelected : null,
      viewState: view,
      rowKey,
      locale: this.getAttribute("locale") || undefined,
      formats: this.#formats || undefined,
      // Formats the data pipeline inferred rank below explicit ones and below
      // the renderer's own confident year/id/date detection.
      inferredFormats: isPlainObject(this.#prepared.formats) ? this.#prepared.formats : undefined,
      hideChrome: this.hasAttribute("hide-chrome"),
      hrefLinks: true,
      policy: this.#activePolicy,
      registry: this.#registry,
      actions: this.#actions,
      statusBadge: this.#status,
      onSelect: (row, index) => {
        this.#onSelect?.(row, index);
        this.#emit("genui:select", { row, index });
      },
      onAction: (detail) => {
        this.#onAction?.(detail);
        this.#emit("genui:action", detail);
      },
      onNavigate: (detail) => this.#navigate(detail),
      onStateChange: (state) => {
        this.#viewState = { ...state };
        this.#emit("genui:statechange", { state: { ...state } });
      },
      onError: (error, info) => this.#emit("genui:error", { error, phase: "render", ...info }),
    });
    this.#viewState = this.#renderHandle.getViewState();
    this.#drawn = { prepared: this.#prepared, policy: this.#activePolicy, specText: specText ?? stableStringify(this.#spec) };
    const crumbs = this.#breadcrumbs();
    if (crumbs) this.#view.prepend(crumbs);
  }

  #showState(cls, title, detail) {
    if (!this.#view) return;
    this.#renderHandle = null;
    this.#drawn = null;
    const view = this.#view;
    view.replaceChildren();
    const crumbs = this.#breadcrumbs();
    if (crumbs) view.appendChild(crumbs);
    const box = document.createElement("div");
    box.className = `${cls} mini-panel`;
    box.setAttribute("role", cls === "mini-error" ? "alert" : "status");
    const t = document.createElement("strong");
    t.className = "mini-state-title";
    t.textContent = title;
    box.appendChild(t);
    if (detail) {
      const p = document.createElement("p");
      p.className = "mini-state-detail";
      p.textContent = detail;
      box.appendChild(p);
    }
    view.appendChild(box);
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }
}

const definedWith = new Set();

// Define <gen-ui> (or another tag). Safe to call more than once.
export function registerGenUIElement(tag = "gen-ui") {
  const registry = globalThis.customElements;
  if (!registry) return null;
  const existing = registry.get(tag);
  if (existing) return existing;
  // A constructor can back only one tag; extra tags get a subclass.
  const cls = definedWith.has(GenUIElement) ? class extends GenUIElement {} : GenUIElement;
  registry.define(tag, cls);
  definedWith.add(GenUIElement);
  return cls;
}
