// <gen-ui>: a custom element that turns JSON into an interactive MiniUI view.
//
//   <gen-ui src="/api/bugs.json" contract="swiss_brutalist" hint="group by game"></gen-ui>
//
// Frame 1 shows the instant rules spec (heuristic); if an engine is attached
// (ready, or `auto-load` set) the model's spec replaces it when it arrives.
// A monotonic run sequence drops replies that were overtaken by newer input.
//
// Attributes: src, contract, custom-prompt, hint, model, layout, schema-mode,
//             auto-load, no-shadow
// Properties: data, actions, registry, engine, policy, onSelect, onAction, onNavigate
// Events (bubbling, composed): genui:spec, genui:select, genui:action,
//             genui:navigate, genui:status, genui:error
import { ContractError, compilePolicy, heuristic, layoutChoices, prepare, tidy } from "../core/index.js";
import { LAYOUTS, renderSpec } from "./render.js";

const ATTRIBUTES = ["src", "contract", "custom-prompt", "hint", "model", "layout", "schema-mode", "auto-load", "no-shadow"];

// What a change invalidates, from cheapest to most expensive.
const RENDER = 1;    // re-render the current spec (actions, callbacks)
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
};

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

let cssSheet = null; // shared constructable sheet when cssText is provided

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
  #onSelect = null;
  #onAction = null;
  #onNavigate = null;

  #mounted = false;
  #view = null;
  #renderHandle = null;
  #level = 0;
  #queued = false;
  #runSeq = 0;
  #busy = false;
  #interrupted = false;
  #fetchAbort = null;
  #srcCache = { url: null, input: undefined };
  #prepared = null;
  #activePolicy = null;
  #spec = null;
  #specSource = null;
  #status = null;

  // ---- properties ----------------------------------------------------------

  get data() { return this.#data; }
  set data(v) { this.#data = v; this.#invalidate(DATA); }

  get actions() { return this.#actions; }
  set actions(v) { this.#actions = Array.isArray(v) ? v : []; this.#invalidate(RENDER); }

  get registry() { return this.#registry; }
  set registry(v) { this.#registry = v || null; this.#invalidate(GENERATE); }

  get engine() { return this.#engine; }
  set engine(v) { this.#engine = v || null; this.#invalidate(GENERATE); }

  get policy() { return this.#policy; }
  set policy(v) { this.#policy = v || null; this.#invalidate(POLICY); }

  get onSelect() { return this.#onSelect; }
  set onSelect(fn) { this.#onSelect = typeof fn === "function" ? fn : null; this.#invalidate(RENDER); }

  get onAction() { return this.#onAction; }
  set onAction(fn) { this.#onAction = typeof fn === "function" ? fn : null; this.#invalidate(RENDER); }

  get onNavigate() { return this.#onNavigate; }
  set onNavigate(fn) { this.#onNavigate = typeof fn === "function" ? fn : null; this.#invalidate(RENDER); }

  // Read-only state for hosts and tests.
  get spec() { return this.#spec; }
  get specSource() { return this.#specSource; }
  get status() { return this.#status; }
  get rows() { return this.#prepared?.rows ?? []; }
  get fixes() { return this.#prepared?.fixes ?? []; }
  get activePolicy() { return this.#activePolicy; }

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
  get autoLoad() { return this.hasAttribute("auto-load"); }
  set autoLoad(v) { this.toggleAttribute("auto-load", !!v); }

  #setAttr(name, v) {
    if (v === null || v === undefined || v === false) this.removeAttribute(name);
    else this.setAttribute(name, String(v));
  }

  // ---- lifecycle --------------------------------------------------------------

  // Upgrade properties set before the element was defined (they shadow the accessors).
  #upgradeProps() {
    for (const p of ["data", "actions", "registry", "engine", "policy", "onSelect", "onAction", "onNavigate"]) {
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
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue === newValue) return;
    this.#invalidate(ATTR_LEVEL[name] ?? RENDER);
  }

  // Re-run rules + engine for the current data (e.g. after the engine finished loading).
  refresh() { return this.#invalidate(GENERATE); }

  // Force a reload of `src` (cached input is dropped).
  reload() {
    this.#srcCache = { url: null, input: undefined };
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

  // ---- update scheduling ------------------------------------------------------

  #invalidate(level) {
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

  async #update(level) {
    if (level <= RENDER) {
      this.#draw();
      return;
    }
    const seq = ++this.#runSeq;
    const stale = () => seq !== this.#runSeq;
    this.#busy = true;
    try {
      if (level >= DATA || !this.#prepared) {
        const input = await this.#input();
        if (stale()) return;
        if (input === undefined) {
          this.#prepared = null;
          this.#spec = null;
          this.#showState("mini-empty", "No data", "Set the src attribute or the data property.");
          return;
        }
        this.#prepared = prepare(input);
      }
      const { rows, desc } = this.#prepared;
      if (!rows.length || !desc.length) {
        this.#spec = null;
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

      // A contract the data (or the layout pin) cannot meet is an error state,
      // never a silent fallback to layouts the contract did not allow.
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
      const askText = state === "ready" ? "rules · upgrading…"
        : autoLoad ? "rules · loading model…"
        : "rules · asking remote…";
      this.#show(rulesSpec, "rules", willAsk
        ? { state: "upgrading", text: askText }
        : { state: "rules", text: engine ? "rules · model idle" : "rules" });
      this.#emit("genui:spec", { spec: rulesSpec, source: "rules", cached: false, ms: 0 });
      if (!willAsk) {
        if (engine && typeof engine.peekCache === "function") {
          const hit = await engine.peekCache({ desc, rows, hint, policy, registry, schemaMode });
          if (!stale() && hit?.spec) {
            const spec = this.#forceLayout(tidy(hit.spec, desc, rows, policy, { registry }));
            this.#show(spec, "cache", statusFor(hit));
            this.#emit("genui:spec", { spec, source: "cache", cached: true, ms: 0, raw: hit.model || hit.source });
          }
        }
        return;
      }

      if (state !== "ready" && autoLoad) {
        try {
          await loadEngine(engine, this.getAttribute("model") || undefined);
        } catch (error) {
          // No WebGPU (or the load failed): a remote fallback can still answer.
          if (!remote) throw error;
          if (stale()) return;
          this.#emit("genui:error", { error, phase: "load" });
        }
        if (stale()) return;
        this.#setStatus({ state: "upgrading", text: engineState(engine) === "ready" ? "rules · upgrading…" : "rules · asking remote…" });
      }

      const res = await engine.generate({ desc, rows, hint, policy, registry, schemaMode });
      if (stale()) return;
      if (!res || !res.spec || typeof res.spec !== "object") throw new Error("engine returned no spec");
      const spec = this.#forceLayout(tidy(res.spec, desc, rows, policy, { registry }));
      const specSource = res.source === "rules" ? "rules" : res.cached ? "cache" : "model";
      this.#show(spec, specSource, statusFor(res));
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
      this.#setStatus({ state: "error", text: this.#spec ? "rules · model failed" : contract ? "contract error" : "error" });
      if (!this.#spec) {
        this.#showState("mini-error", contract ? "This style contract cannot show this data" : "Could not build this view", error?.message || String(error));
      }
      this.#emit("genui:error", { error, phase: contract ? "contract" : this.#spec ? "generate" : "prepare" });
    } finally {
      if (!stale()) this.#busy = false;
    }
  }

  async #input() {
    if (this.#data !== undefined && this.#data !== null) return this.#data;
    const src = this.getAttribute("src");
    if (!src) return undefined;
    const url = new URL(src, document.baseURI).href;
    if (this.#srcCache.url === url) return this.#srcCache.input;
    this.#fetchAbort?.abort();
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    this.#fetchAbort = ctl;
    this.#setStatus({ state: "loading", text: "fetching…" });
    const res = await fetch(url, { signal: ctl?.signal, headers: { accept: "application/json, text/plain;q=0.9, */*;q=0.5" } });
    if (!res.ok) throw new Error(`${new URL(url).host || "src"} answered ${res.status}`);
    // Text, not res.json(): prepare() repairs loose JSON, JSON lines and CSV.
    const input = await res.text();
    if (this.#fetchAbort === ctl) this.#fetchAbort = null;
    this.#srcCache = { url, input };
    return input;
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

  // ---- drawing ----------------------------------------------------------------

  #show(spec, source, status) {
    this.#spec = spec;
    this.#specSource = source;
    this.#status = status;
    this.#draw();
    this.#emit("genui:status", { ...status, source });
  }

  #setStatus(status) {
    this.#status = status;
    if (this.#renderHandle) this.#renderHandle.setStatus(status);
    this.#emit("genui:status", { ...status, source: this.#specSource });
  }

  #draw() {
    if (!this.#view) return;
    if (!this.#spec || !this.#prepared) return;
    const rows = this.#prepared.rows;
    const prevSelected = this.#renderHandle?.selected;
    this.#renderHandle = renderSpec(this.#spec, rows, this.#view, {
      selected: prevSelected && rows.includes(prevSelected) ? prevSelected : null,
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
      onNavigate: (detail) => {
        this.#onNavigate?.(detail);
        this.#emit("genui:navigate", detail);
      },
      onError: (error, info) => this.#emit("genui:error", { error, phase: "render", ...info }),
    });
  }

  #showState(cls, title, detail) {
    if (!this.#view) return;
    this.#renderHandle = null;
    const view = this.#view;
    view.replaceChildren();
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
