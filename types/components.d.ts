// Type declarations for "miniui-gen/components" (src/components/index.js): the
// safe DOM renderer and the <gen-ui> custom element.

/// <reference lib="dom" />

import type {
  ActionDetail,
  FieldDesc,
  GenUISpec,
  NavigateDetail,
  Policy,
  Registry,
  Row,
  RowAction,
  SchemaMode,
} from "./core.js";
import type { GenerateResult, GenUIEngine } from "./webgpu.js";

export { NONE, LAYOUTS, STYLES } from "./core.js";

/** A status pill: plain text, or text plus a state ("rules", "upgrading", "model", "cached", "error", …). */
export type StatusBadge = string | { text: string; state?: string } | null | false;

/**
 * What a viewer changed in a rendered view. Every field is optional on input;
 * getViewState() returns all of them.
 */
export interface ViewState {
  /** Filter-bar search text (applies only when the spec has a filter bar). */
  query?: string;
  /** Active facet value (formatted, as on the pill), or null for "All". */
  facet?: string | null;
  /** Filter-bar "Reverse" toggle. */
  reversed?: boolean;
  /** User column sort (data_grid headers); null falls back to spec.sort_by. */
  sortKey?: string | null;
  sortDesc?: boolean;
  /** Tabs layout: the active tab's name. */
  activeTab?: string | null;
  /** Carousel layout: the slide shown (index into the filtered rows). */
  slideIndex?: number | null;
  /** Page index, 0-based (see RenderOptions.pageSize). */
  page?: number;
  /** Selected row: its rowKey value, or "#<index>" without a rowKey. */
  selectedKey?: string | null;
}

/**
 * A field's display format: a kind ("year", "id", "integer", "number",
 * "number:<digits>", "percent", "currency:<ISO code>", "date", "datetime",
 * "text", "raw"), an object { kind, currency? }, Intl.NumberFormat options, or
 * a function returning the text.
 */
export type FieldFormat =
  | "year" | "id" | "integer" | "number" | "percent" | "date" | "datetime" | "text" | "raw"
  | `number:${number}` | `currency:${string}`
  | (string & {})
  | { kind?: string; type?: string; format?: string; currency?: string }
  | Intl.NumberFormatOptions
  | ((value: unknown) => string | null | undefined);

export interface ExportDetail {
  format: "csv" | "json";
  /** The filtered rows (every page). */
  rows: Row[];
  text: string;
  filename: string;
}

/** The new-style 4th argument of renderSpec(). */
export interface RenderOptions {
  policy?: Policy | null;
  registry?: Registry | null;
  actions?: RowAction[];
  onSelect?: (row: Row, index: number) => void;
  onAction?: (detail: ActionDetail) => void;
  /**
   * Crosslink clicks. Without it, single http(s) links render as real
   * <a href target="_blank"> links and link lists as plain counts. With it,
   * crosslinks are buttons (or anchors with `hrefLinks`; then returning false
   * lets the browser follow the href).
   */
  onNavigate?: (detail: NavigateDetail) => boolean | void;
  /** Render single http(s) crosslinks as <a href> even when onNavigate is set. */
  hrefLinks?: boolean;
  statusBadge?: StatusBadge;
  /** A row to start selected (kept across filter/sort redraws); wins over viewState.selectedKey. */
  selected?: Row | null;
  /** View state to start from (query, facet, sort, tab, slide, page, selection). */
  viewState?: ViewState | null;
  /** Row identity for viewState.selectedKey: a field name or (row, index) => key. */
  rowKey?: string | ((row: Row, index: number) => unknown);
  /** Called with the whole view state after every viewer change. */
  onStateChange?: (state: Required<ViewState>) => void;
  /** BCP 47 locale for numbers and dates (default: "en" numbers, browser dates). */
  locale?: string;
  /** Per-field display formats; years, ids and ISO dates are inferred. */
  formats?: Record<string, FieldFormat>;
  /** Lower-priority formats (e.g. inferred by the data pipeline); explicit `formats` and year/id/date detection win. */
  inferredFormats?: Record<string, FieldFormat>;
  /** Hide the layout/aesthetic chips and the status pill. */
  hideChrome?: boolean;
  /** Rows per page when the filtered rows exceed it (default 60; 0 disables paging). */
  pageSize?: number;
  /** Filter-bar CSV/JSON export; return false to skip the browser download. */
  onExport?: (detail: ExportDetail) => boolean | void;
  /** Custom component render failures. */
  onError?: (error: unknown, info: { layout: string }) => void;
}

/** What renderSpec() returns. */
export interface RenderHandle {
  root: HTMLElement;
  /** The spec as rendered (missing key slots filled with "none"). */
  spec: GenUISpec;
  /** Re-run filtering, sorting and the layout with the current state. */
  redraw(): void;
  setStatus(status: StatusBadge): void;
  readonly selected: Row | null;
  /** A copy of the current view state (pass it back as `viewState` to restore). */
  getViewState(): Required<ViewState>;
  /** The rows the filter bar currently lets through (every page). */
  readonly filteredRows: Row[];
}

/**
 * Render a spec into `into`. The 4th argument is RenderOptions, or (legacy) a
 * bare Policy, recognised by its `locks`. Design tokens are sanitized, and the
 * `--ds-*` properties an earlier render set on `into` are removed first.
 */
export function renderSpec(spec: GenUISpec, rows: Row[], into: HTMLElement, options?: RenderOptions | Policy | null): RenderHandle;

/** Engines <gen-ui> can drive: a GenUIEngine, or any object with the same shape. */
export interface GenUIEngineLike {
  status?: unknown;
  ready?: boolean;
  hasRemoteFallback?: boolean;
  options?: { remoteFallback?: unknown; [key: string]: unknown };
  load?(modelId?: string): unknown;
  generate(args: {
    desc: FieldDesc[];
    rows: Row[];
    hint: string;
    policy: Policy;
    registry: Registry | null;
    schemaMode?: string;
  }): Promise<GenerateResult | null | undefined> | GenerateResult | null | undefined;
  peekCache?(args: {
    desc: FieldDesc[];
    rows: Row[];
    hint: string;
    policy: Policy;
    registry: Registry | null;
    schemaMode?: string;
  }): Promise<GenerateResult | null | undefined>;
}

export type GenUISource = "rules" | "cache" | "model" | "override";

export interface GenUIStatus {
  state: "rules" | "upgrading" | "model" | "cached" | "override" | "error" | "loading" | (string & {});
  text: string;
}

export interface GenUISpecEventDetail {
  spec: GenUISpec;
  source: GenUISource;
  cached: boolean;
  ms?: number;
  tokens?: number;
  tps?: number;
  raw?: unknown;
  /** A same-shape data refresh kept the previous model spec. */
  reused?: boolean;
}

export interface GenUISelectDetail {
  row: Row;
  index: number;
}

export interface GenUIErrorDetail {
  error: unknown;
  /** prepare: loading/parsing data (the old view is cleared); navigate: following a crosslink. */
  phase: "prepare" | "contract" | "override" | "load" | "generate" | "render" | "navigate";
  layout?: string;
  url?: string;
}

export interface GenUIStateChangeDetail {
  state: ViewState;
  /** Set when the change came from restoreViewState(). */
  restored?: boolean;
}

/** One followed crosslink in <gen-ui follow-links>. */
export interface GenUINavEntry {
  label: string;
  url: string;
  urls: string[];
}

export interface GenUIEventMap {
  "genui:spec": CustomEvent<GenUISpecEventDetail>;
  "genui:select": CustomEvent<GenUISelectDetail>;
  "genui:action": CustomEvent<ActionDetail>;
  /** Cancelable: preventDefault() keeps follow-links from following and an <a href> from opening. */
  "genui:navigate": CustomEvent<NavigateDetail>;
  "genui:status": CustomEvent<GenUIStatus & { source: GenUISource | null }>;
  "genui:error": CustomEvent<GenUIErrorDetail>;
  "genui:statechange": CustomEvent<GenUIStateChangeDetail>;
}

/**
 * <gen-ui>: JSON in, interactive MiniUI view out.
 * Attributes: src, contract, custom-prompt, hint, model, layout, schema-mode, auto-load, no-shadow,
 * row-key, locale, hide-chrome, follow-links.
 */
export class GenUIElement extends HTMLElement {
  static readonly observedAttributes: string[];
  /** Where the stylesheet is loaded from (shadow root <link>, or one per document). */
  static stylesUrl: string;
  /** Inline CSS instead of stylesUrl (a constructable stylesheet when supported). */
  static cssText: string | null;

  /** Input data: rows, a JSON value, or JSON/NDJSON/CSV text. Wins over `src`. */
  data: unknown;
  actions: RowAction[];
  registry: Registry | null;
  engine: GenUIEngine | GenUIEngineLike | null;
  /** A compiled policy (e.g. defineContract()); wins over the contract attribute. */
  policy: Policy | null;
  /** Per-field display formats (merged over formats the data carries). */
  formats: Record<string, FieldFormat> | null;
  /** Row identity for a selection that survives data refreshes: a field (mirrors row-key) or a function. */
  rowKey: string | ((row: Row, index: number) => unknown) | null;
  /**
   * A controlled spec (partial or full), validated by tidy() against the active
   * contract and shown with source "override"; model replies never replace it.
   * null clears it.
   */
  specOverride: Partial<GenUISpec> | null;
  /** Called at event time; setting a callback never re-renders. */
  onSelect: ((row: Row, index: number) => void) | null;
  onAction: ((detail: ActionDetail) => void) | null;
  /** Setting it keeps crosslink <a href> clicks in-app (the browser default is prevented). */
  onNavigate: ((detail: NavigateDetail) => void) | null;

  readonly spec: GenUISpec | null;
  readonly specSource: GenUISource | null;
  readonly status: GenUIStatus | null;
  readonly rows: Row[];
  readonly fixes: string[];
  readonly activePolicy: Policy | null;
  /** Followed crosslinks, oldest first (empty at the root data). A copy. */
  readonly navStack: GenUINavEntry[];

  /** Attribute mirrors; null removes the attribute. */
  src: string | null;
  contract: string | null;
  customPrompt: string | null;
  hint: string | null;
  model: string | null;
  layout: string | null;
  schemaMode: SchemaMode | (string & {}) | null;
  autoLoad: boolean;
  /** BCP 47 locale for numbers and dates. */
  locale: string | null;
  /** Hide the layout/aesthetic chips and the status pill (production embeds). */
  hideChrome: boolean;
  /** Follow crosslinks in place (fetch, breadcrumbs, back()) unless genui:navigate is cancelled. */
  followLinks: boolean;

  /** Re-run rules + engine for the current data. */
  refresh(): Promise<void>;
  /** Drop the cached `src` response and load it again. */
  reload(): Promise<void>;
  /**
   * Ask the engine again past its spec cache (generate({ ..., cache: "reload", bypassCache: true })).
   * An active specOverride stays on screen; the fresh spec shows once it is cleared.
   */
  regenerate(): Promise<void>;
  /** A deep plain-JSON copy of the spec on screen, or null. */
  exportSpec(): GenUISpec | null;
  /** The current view state (query, facet, sort, tab, slide, page, selection). */
  getViewState(): ViewState;
  /** Apply a view state (emits genui:statechange). */
  restoreViewState(state: ViewState | null): Promise<void>;
  /** follow-links: one step back. */
  back(): Promise<void>;
  /** follow-links: keep the first `depth` followed links (0 = back to the root data). */
  jumpTo(depth: number): Promise<void>;

  connectedCallback(): void;
  disconnectedCallback(): void;
  attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void;

  addEventListener<K extends keyof GenUIEventMap>(type: K, listener: (this: GenUIElement, ev: GenUIEventMap[K]) => unknown, options?: boolean | AddEventListenerOptions): void;
  addEventListener<K extends keyof HTMLElementEventMap>(type: K, listener: (this: GenUIElement, ev: HTMLElementEventMap[K]) => unknown, options?: boolean | AddEventListenerOptions): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
  removeEventListener<K extends keyof GenUIEventMap>(type: K, listener: (this: GenUIElement, ev: GenUIEventMap[K]) => unknown, options?: boolean | EventListenerOptions): void;
  removeEventListener<K extends keyof HTMLElementEventMap>(type: K, listener: (this: GenUIElement, ev: HTMLElementEventMap[K]) => unknown, options?: boolean | EventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
}

/**
 * Define <gen-ui> (or another tag). Returns the class registered for the tag,
 * the existing one when already defined, or null outside a browser.
 */
export function registerGenUIElement(tag?: string): typeof GenUIElement | null;

declare global {
  interface HTMLElementTagNameMap {
    "gen-ui": GenUIElement;
  }
}
