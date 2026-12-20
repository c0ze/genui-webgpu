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

/** The new-style 4th argument of renderSpec(). */
export interface RenderOptions {
  policy?: Policy | null;
  registry?: Registry | null;
  actions?: RowAction[];
  onSelect?: (row: Row, index: number) => void;
  onAction?: (detail: ActionDetail) => void;
  onNavigate?: (detail: NavigateDetail) => void;
  statusBadge?: StatusBadge;
  /** A row to start selected (kept across filter/sort redraws). */
  selected?: Row | null;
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

export type GenUISource = "rules" | "cache" | "model";

export interface GenUIStatus {
  state: "rules" | "upgrading" | "model" | "cached" | "error" | "loading" | (string & {});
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
}

export interface GenUISelectDetail {
  row: Row;
  index: number;
}

export interface GenUIErrorDetail {
  error: unknown;
  phase: "prepare" | "contract" | "load" | "generate" | "render";
  layout?: string;
}

export interface GenUIEventMap {
  "genui:spec": CustomEvent<GenUISpecEventDetail>;
  "genui:select": CustomEvent<GenUISelectDetail>;
  "genui:action": CustomEvent<ActionDetail>;
  "genui:navigate": CustomEvent<NavigateDetail>;
  "genui:status": CustomEvent<GenUIStatus & { source: GenUISource | null }>;
  "genui:error": CustomEvent<GenUIErrorDetail>;
}

/**
 * <gen-ui>: JSON in, interactive MiniUI view out.
 * Attributes: src, contract, custom-prompt, hint, model, layout, schema-mode, auto-load, no-shadow.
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
  onSelect: ((row: Row, index: number) => void) | null;
  onAction: ((detail: ActionDetail) => void) | null;
  onNavigate: ((detail: NavigateDetail) => void) | null;

  readonly spec: GenUISpec | null;
  readonly specSource: GenUISource | null;
  readonly status: GenUIStatus | null;
  readonly rows: Row[];
  readonly fixes: string[];
  readonly activePolicy: Policy | null;

  /** Attribute mirrors; null removes the attribute. */
  src: string | null;
  contract: string | null;
  customPrompt: string | null;
  hint: string | null;
  model: string | null;
  layout: string | null;
  schemaMode: SchemaMode | (string & {}) | null;
  autoLoad: boolean;

  /** Re-run rules + engine for the current data. */
  refresh(): Promise<void>;
  /** Drop the cached `src` response and load it again. */
  reload(): Promise<void>;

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
