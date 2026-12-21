// Type declarations for "miniui-gen/react" (src/react/index.js): a thin React
// binding for <gen-ui>. Needs React's types (@types/react) in the consumer.

/// <reference lib="dom" />

import type { ForwardRefExoticComponent, HTMLAttributes, RefAttributes, RefCallback } from "react";
import type { ActionDetail, GenUISpec, NavigateDetail, Policy, Registry, RowAction, SchemaMode, StyleContract } from "./core.js";
import type {
  FieldFormat,
  GenUIElement,
  GenUIEngineLike,
  GenUISource,
  GenUISpecEventDetail,
  GenUIStateChangeDetail,
  GenUIStatus,
} from "./components.js";
import type { GenUIEngine } from "./webgpu.js";

export interface GenUISelectDetail {
  row: Record<string, unknown>;
  index: number;
}

export type GenUIStatusDetail = GenUIStatus & { source: GenUISource | null };

/** Element properties; every one is set as a JS property, never stringified. */
export interface GenUIOptions {
  data?: unknown;
  src?: string;
  /** A built-in contract id, or a contract object (defineContract()), which becomes the element's `policy`. */
  contract?: string | StyleContract | Policy;
  /** A compiled policy; wins over an object `contract`. */
  policy?: Policy;
  customPrompt?: string;
  hint?: string;
  model?: string;
  layout?: string;
  schemaMode?: SchemaMode;
  actions?: RowAction[];
  registry?: Registry;
  engine?: GenUIEngine | GenUIEngineLike;
  /** A controlled spec (partial or full); null/undefined clears it. */
  specOverride?: Partial<GenUISpec> | null;
  /** Row identity for selections that survive data refreshes. */
  rowKey?: string | ((row: Record<string, unknown>, index: number) => unknown);
  locale?: string;
  formats?: Record<string, FieldFormat>;
  /** Hide the layout/aesthetic chips and the status pill. */
  hideChrome?: boolean;
  /** Follow crosslinks in place with breadcrumbs. */
  followLinks?: boolean;
  /** Custom element tag (default "gen-ui"); defined on first use. */
  tagName?: string;
  onSelect?: (detail: GenUISelectDetail, event: Event) => void;
  onAction?: (detail: ActionDetail, event: Event) => void;
  /**
   * Crosslink clicks. Unless followLinks is set, the wrapper calls
   * event.preventDefault() so an <a href> link stays in the app.
   */
  onNavigate?: (detail: NavigateDetail, event: Event) => void;
  onSpec?: (detail: GenUISpecEventDetail, event: Event) => void;
  onStatus?: (detail: GenUIStatusDetail, event: Event) => void;
  /** View state changes (query, facet, sort, tab, slide, page, selection). */
  onStateChange?: (detail: GenUIStateChangeDetail, event: Event) => void;
}

/** <GenUI /> props: the element options plus ordinary DOM attributes (className, style, id, …). */
export interface GenUIProps
  extends GenUIOptions,
    Omit<HTMLAttributes<GenUIElement>, keyof GenUIOptions | "onError"> {}

export interface UseGenUIResult {
  /** Callback ref for the <gen-ui> element you render. */
  ref: RefCallback<GenUIElement>;
  element: GenUIElement | null;
  /** The custom element for this tag is defined. */
  ready: boolean;
  /** The latest spec the element rendered. */
  spec: GenUISpec | null;
  status: GenUIStatusDetail | null;
  /** Defining the element failed. */
  error: unknown;
}

export const DEFAULT_TAG: "gen-ui";
export const GENUI_PROPS: readonly (
  | "data" | "src" | "contract" | "customPrompt" | "hint" | "model" | "layout"
  | "schemaMode" | "actions" | "registry" | "engine" | "policy"
  | "specOverride" | "rowKey" | "locale" | "formats" | "hideChrome" | "followLinks"
)[];
export const GENUI_EVENTS: Readonly<Record<"onSelect" | "onAction" | "onNavigate" | "onSpec" | "onStatus" | "onStateChange", readonly string[]>>;
/** Lazily import the element and define `tagName` once. Resolves false outside a browser. */
export function ensureGenUIElement(tagName?: string): Promise<boolean>;
/** Wire properties and events to a <gen-ui> element you render yourself. */
export function useGenUI(options?: GenUIOptions): UseGenUIResult;
/** <GenUI data={…} contract="swiss_brutalist" onSelect={…} />; the ref is the <gen-ui> element. */
export const GenUI: ForwardRefExoticComponent<GenUIProps & RefAttributes<GenUIElement>>;
export default GenUI;
