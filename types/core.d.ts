// Type declarations for "miniui-gen/core" (src/core/index.js): data cleaning,
// design-system contracts, the component registry and the spec schema/prompt.
// Runs without a DOM or a GPU; only custom component render types use DOM types.

/// <reference lib="dom" />

// ---- data ------------------------------------------------------------------------

export type FieldKind = "number" | "boolean" | "image" | "date" | "link" | "long text" | "short text";

export interface FieldDesc {
  key: string;
  kind: FieldKind;
  /** Distinct non-empty values. */
  distinct: number;
  /** Rows where the field is non-empty. */
  filled: number;
  /** One short example value (images: "(image url)"). */
  sample: string;
}

export type Row = Record<string, unknown>;

/** Display formats inferFieldFormat() can detect (hosts may set any string via `fields[k].format`). */
export type FieldFormat = "year" | "id" | "currency" | "percent" | "bytes" | "duration" | "datetime";

/** Host-defined semantics for one field (prepare({ fields })). */
export interface FieldOptions {
  /** Display label (link labels; components may use it as a header). */
  label?: string;
  /** Overrides the inferred kind; "short text"/"long text" also stop numeric coercion. */
  kind?: FieldKind;
  /** Display format; "id" stops numeric coercion. */
  format?: FieldFormat | (string & {});
  /** "string" stops numeric coercion. */
  type?: "string" | (string & {});
  /** Never shown to the model (omitted by forModel()). */
  hidden?: boolean;
  /** The sample value in desc becomes "(redacted)", so it never reaches a prompt. */
  sensitive?: boolean;
  /** Higher = preferred for the model's 16 field slots (kept even when sparse). */
  priority?: number;
}

export type FieldOptionsMap = Record<string, FieldOptions>;

/** Foreign-key link templates: { author_id: "/api/users/{value}" } or "author_id:/api/users/{value}; org_id:https://…/{value}". */
export type LinkTemplates = Record<string, string> | string;

export interface PrepareOptions {
  /** Placeholder strings read as empty (default "unknown", "n/a", "na", "none", …); [] disables. */
  nullish?: Iterable<string> | null;
  fields?: FieldOptionsMap;
  /** `{value}` is replaced with encodeURIComponent(value); only http(s) results are kept. */
  links?: LinkTemplates;
  /** Base URL for relative link templates (default: location.href where available). */
  baseUrl?: string | URL;
}

export interface NormalizeOptions {
  fields?: FieldOptionsMap;
  nullish?: Iterable<string> | null;
}

export interface Prepared {
  rows: Row[];
  desc: FieldDesc[];
  /** What the cleaning step repaired, in plain words. */
  fixes: string[];
  /** Display formats per column (never part of desc, the prompt or the schema signature). */
  formats: Record<string, FieldFormat | (string & {})>;
}

export interface CrosslinkItem {
  url: string;
  label: string;
}

export interface Crosslink {
  field: string;
  type: "single" | "list";
  label: string;
  url?: string;
  urls?: string[];
  items?: CrosslinkItem[];
  relation?: string;
  pairedWith?: string;
  selfLink?: boolean;
  /** Built from a prepare({ links }) foreign-key template. */
  template?: boolean;
}

/** Detail emitted when a user clicks a hypermedia crosslink (onNavigate / genui:navigate). */
export interface NavigateDetail {
  field: string;
  label: string;
  type: "single" | "list";
  url: string;
  urls: string[];
  items?: CrosslinkItem[];
  relation?: string;
  row: Row;
  rowLabel: string;
  index: number;
}

export interface ResolveCrosslinkOptions {
  /** Max URLs fetched for a list crosslink (default 16). */
  limit?: number;
  /** Max parallel fetches for a list crosslink (default 6). */
  concurrency?: number;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
  /** Optional Map-like cache keyed by URL. */
  cache?: { has(k: string): boolean; get(k: string): unknown; set(k: string, v: unknown): unknown };
  /** fetch() credentials mode (default "omit"). */
  credentials?: "omit" | "same-origin" | "include";
  /** Resolves relative URLs; the result must still be http(s). */
  baseUrl?: string | URL;
  /** Only these origins are fetched, e.g. ["https://www.swapi.tech"]. */
  allowOrigins?: string[];
  /** Only URLs this predicate accepts are fetched. */
  allowUrl?: (url: URL) => boolean;
}

export type CrosslinkResult =
  | {
      kind: "data";
      data: unknown;
      urls: string[];
      /** Records extracted from the responses. */
      fetched: number;
      /** URLs that answered. */
      fetchedUrls: number;
      total: number;
      truncated: boolean;
      errors: Array<{ url: string; error: string }>;
    }
  | {
      kind: "external";
      url: string;
      contentType: string;
      urls: string[];
      /** Records extracted from the responses. */
      fetched: number;
      /** URLs that answered. */
      fetchedUrls: number;
      total: number;
      truncated: boolean;
      errors: Array<{ url: string; error: string }>;
    };

export function parseLoose(text: string, fixes: string[]): unknown;
export function findRows(data: unknown, fixes: string[]): Row[];
export function flatten(row: Row): Row;
export function normalize(rows: Row[], fixes: string[], options?: NormalizeOptions): Row[];
/** Loose JSON (comments, single quotes, unquoted keys, Python literals, trailing commas) → JSON text; strings untouched. */
export function repairLooseJson(text: string): string;
/** The number a string reads as, or null (leading zeros, > 2^53 integers and bad comma grouping stay text). */
export function parseNumericText(text: unknown): number | null;
/** A display format for a column from its key and values. */
export function inferFieldFormat(key: string, values: unknown[]): FieldFormat | null;
/** Display formats for every column with one; `fields[k].format` overrides win. */
export function inferFormats(rows: Row[], fieldOverrides?: FieldOptionsMap): Record<string, FieldFormat | (string & {})>;
/** Fill a `{value}` link template; null unless the result is an absolute http(s) URL. */
export function fillLinkTemplate(template: string, value: unknown, baseUrl?: string | URL): string | null;
export function isImage(v: unknown): boolean;
export function isDate(v: unknown): boolean;
export function isLinkUrl(v: unknown): boolean;
/** Non-enumerable hypermedia crosslinks captured for a row during flatten()/prepare(). */
export function rowLinks(row: Row | null | undefined): Record<string, Crosslink> | null;
/** Fetch one or many linked JSON API resources (unwrapping common API envelopes). */
export function resolveCrosslink(
  target: string | string[] | { url?: string; urls?: string[] },
  options?: ResolveCrosslinkOptions,
): Promise<CrosslinkResult>;
export function describe(rows: Row[], fields?: FieldOptionsMap): FieldDesc[];
export function forModel(desc: FieldDesc[], rows: number, max?: number, fields?: FieldOptionsMap): FieldDesc[];
export function prepare(input: string | unknown, options?: PrepareOptions): Prepared;
/** Split CSV/TSV text into trimmed cells per record; quoted cells may span lines. */
export function csvRecords(text: string, sep?: string): string[][];
export function stableStringify(value: unknown): string;
export function hashString(str: string, seed?: number): string;
export function cardinalityBucket(d: FieldDesc): "one" | "unique" | "few" | "many";
/** Deterministic fingerprint of keys + kinds + cardinality buckets, e.g. "sig_0abc…". */
export function schemaSignature(desc: FieldDesc[]): string;

// ---- design systems --------------------------------------------------------------

export type BuiltinLayout =
  | "carousel" | "accordion" | "tabs" | "split_panel" | "kanban"
  | "bento" | "data_grid" | "timeline" | "cards" | "gallery";
export type Aesthetic =
  | "swiss_grid" | "frosted_glass" | "neo_brutalist" | "editorial_magazine"
  | "retro_workbench" | "cyber_terminal" | "tactile_soft";
export type Surface = "flat" | "elevated" | "glass" | "bordered" | "hard_shadow" | "recessed";
export type Density = "compact" | "comfortable" | "spacious";
export type Corners = "sharp" | "subtle" | "rounded" | "pill";
export type Typography = "grotesk" | "editorial_serif" | "technical_mono" | "display_contrast";
export type AccentMode = "subtle_tint" | "solid_chrome" | "outline_signal" | "gradient_glow";

export interface Design {
  aesthetic: Aesthetic;
  surface: Surface;
  density: Density;
  corners: Corners;
  typography: Typography;
  accent_mode: AccentMode;
}

export interface ContractLocks {
  aesthetic?: Aesthetic[];
  surface?: Surface[];
  density?: Density[];
  corners?: Corners[];
  typography?: Typography[];
  accent_mode?: AccentMode[];
  /** Built-in or custom component names. */
  allowedLayouts?: string[];
  forbiddenLayouts?: string[];
  preferredLayouts?: string[];
  summary_strip?: boolean;
  filter_bar?: boolean;
}

/** CSS custom properties, e.g. { "--ds-accent": "#ff3366" }. Only `--ds-*` names. */
export type DesignTokens = Record<string, string>;

/** Known design tokens; any other `--ds-*` name takes a plain length, number, color or keyword. */
export type KnownDesignToken =
  | "--ds-accent" | "--ds-bg" | "--ds-border-w" | "--ds-blur" | "--ds-eyebrow-transform" | "--ds-zebra";

export interface StyleContract {
  id: string;
  label: string;
  directive: string;
  locks: ContractLocks;
  tokens: DesignTokens;
}

export interface Policy extends StyleContract {
  presetId: string;
  summary: string[];
}

export interface ContractConfig {
  id: string;
  label?: string;
  directive?: string;
  locks?: Partial<Record<keyof ContractLocks, unknown>>;
  tokens?: Record<string, string | number>;
}

export const LAYOUTS: BuiltinLayout[];
/** Alias of AESTHETICS. */
export const STYLES: Aesthetic[];
export const AESTHETICS: Aesthetic[];
export const SURFACES: Surface[];
export const DENSITIES: Density[];
export const CORNERS: Corners[];
export const TYPOGRAPHIES: Typography[];
export const ACCENT_MODES: AccentMode[];
export const DEFAULT_DESIGN: Design;
export const STYLE_CONTRACTS: Record<string, StyleContract>;
/** `preset` is a built-in contract id or a contract object (e.g. from defineContract). */
export function compilePolicy(preset?: string | StyleContract | Policy, customText?: string): Policy;
export function summarizeLocks(locks: ContractLocks, tokens?: DesignTokens): string[];
/**
 * The safe value for a design token, or null when the name is not `--ds-*` or
 * the value fails that token's grammar (colors: hex, rgb()/rgba()/hsl()/hsla()
 * or a color keyword; --ds-border-w/--ds-blur: px/rem/em length, numbers become
 * px; --ds-eyebrow-transform: none|uppercase|lowercase|capitalize; --ds-zebra:
 * "0"|"1"). `url(`, `expression(`, `@import`, `;`, braces and angle brackets never pass.
 */
export function sanitizeToken(name: KnownDesignToken | (string & {}), value: unknown): string | null;
/** The tokens that pass sanitizeToken(), with their sanitized values. */
export function sanitizeTokens(tokens: Record<string, unknown> | null | undefined): DesignTokens;
/** Validates locks/tokens against the known axes and returns a compiled policy. */
export function defineContract(config: ContractConfig): Policy;
/** Stable cache key for a policy, e.g. "pol_0abc…". */
export function hashPolicy(policy: Policy | null | undefined): string;

// ---- registry --------------------------------------------------------------------

/** A row action button rendered next to records. */
export interface RowAction {
  id: string | number;
  label?: string;
  variant?: "primary" | "danger" | (string & {});
  title?: string;
  /** Show the action for this row only (a throwing `when` hides it). */
  when?: (row: Row, index: number) => boolean;
  onClick?: (row: Row, index: number) => void;
}

/** Detail of an action click (onAction callback, genui:action event). */
export interface ActionDetail {
  action: RowAction["id"];
  row: Row;
  index: number;
}

/** Numeric extent of the spec's metric field over the visible rows. */
export interface MetricExtent {
  min: number;
  max: number;
  [key: string]: unknown;
}

/** What a custom component's render(ctx) receives. Every helper is DOM-safe (text only). */
export interface ComponentContext {
  spec: GenUISpec;
  /** Visible rows (after filtering, sorting and grouping). */
  rows: Row[];
  /** Every row, sorted, before the filter bar. */
  allRows: Row[];
  extent: MetricExtent | null;
  policy: Policy | null;
  actions: RowAction[];
  /** Report a selection; pass the row's node to paint the selection ring. */
  onSelect(row: Row, node?: Element | null): void;
  onAction(action: RowAction["id"] | { id?: RowAction["id"]; action?: RowAction["id"] }, row: Row): void;
  el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string | null, text?: unknown): HTMLElementTagNameMap[K];
  el(tag: string, cls?: string | null, text?: unknown): HTMLElement;
  fmt(value: unknown): string;
  format?: (key: string, value: unknown) => string;
  /** An <img> for a safe image URL (http(s) image or data:image), else null. */
  img(src: unknown, alt?: unknown, cls?: string): HTMLImageElement | null;
  rowLinks(row: Row | null | undefined): Record<string, Crosslink> | null;
  onNavigate: ((detail: NavigateDetail) => void) | null;
  viewState?: Record<string, unknown>;
  actionBar(row: Row): HTMLElement | null;
  /** Make a node select its row on click / Enter / Space. */
  selectable<T extends HTMLElement>(node: T, row: Row): T;
}

export interface ComponentDef {
  /** One line the model reads to decide when to pick this component. */
  description: string;
  /** Eligibility for a dataset; omitted means always eligible. */
  when?: (desc: FieldDesc[], rows?: Row[]) => boolean;
  render: (ctx: ComponentContext) => Node;
  /** The component groups rows itself (the renderer skips its own grouping). */
  selfGrouping?: boolean;
}

export interface RegisteredComponent extends Required<Omit<ComponentDef, "when">> {
  name: string;
  when: ComponentDef["when"] | null;
  builtin: boolean;
}

export interface Registry {
  register(name: string, def: ComponentDef, opts?: { override?: boolean }): Registry;
  unregister(name: string): boolean;
  get(name: string): RegisteredComponent | null;
  has(name: string): boolean;
  /** Registered names in registration order. */
  list(): string[];
  readonly size: number;
  /** Names whose `when` accepts this data. */
  availableFor(desc: FieldDesc[], rows?: Row[]): string[];
  /** "- name: description (custom)" lines for the eligible components. */
  promptLines(desc: FieldDesc[], rows?: Row[]): string[];
}

export const COMPONENT_NAME: RegExp;
export const BUILTIN_LAYOUTS: readonly BuiltinLayout[];
export function createRegistry(initial?: Record<string, ComponentDef & { override?: boolean }> | Registry): Registry;
export function isRegistry(r: unknown): r is Registry;

// ---- spec --------------------------------------------------------------------------

export type SchemaMode = "positional" | "exact";
export type SlotId =
  | "f0" | "f1" | "f2" | "f3" | "f4" | "f5" | "f6" | "f7"
  | "f8" | "f9" | "f10" | "f11" | "f12" | "f13" | "f14" | "f15";

export interface GenUISpec {
  layout: BuiltinLayout | (string & {});
  design: Design;
  summary_strip: boolean;
  filter_bar: boolean;
  title: string;
  primary: string;
  secondary: string;
  badge: string;
  image: string;
  date: string;
  metric_field: string;
  columns: string[];
  sort_by: string;
  sort_desc: boolean;
  group_by: string;
  reason: string;
}

export interface SpecOptions {
  /** Default "positional". Pass "exact" for the v1/v2 fine-tuned checkpoints. */
  schemaMode?: SchemaMode;
  registry?: Registry | null;
  /** Rows handed to registry `when` checks in exact mode. */
  rows?: Row[];
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export type JSONSchema = Record<string, unknown>;

export const NONE: "none";
export const MAX_SLOTS: 16;
export const SLOT_IDS: readonly SlotId[];
export const SCHEMA_MODES: readonly SchemaMode[];

/**
 * Thrown by layoutChoices/layoutSchema/prompt/tidy/heuristic when a contract's
 * allowedLayouts/forbiddenLayouts leave no layout this dataset can use.
 */
export class ContractError extends RangeError {
  constructor(message: string, details?: Partial<Pick<ContractError, "eligible" | "allowedLayouts" | "forbiddenLayouts">>);
  readonly name: "ContractError";
  /** Layouts the data (and registry) qualified for before the locks applied. */
  eligible?: string[];
  allowedLayouts?: string[];
  forbiddenLayouts?: string[];
  layout?: string;
}

/** @throws {ContractError} when the contract's layout locks leave nothing eligible. */
export function layoutChoices(desc: FieldDesc[], policy?: Policy | null, opts?: SpecOptions): string[];
export function encodePositional(desc: FieldDesc[]): {
  slotToKey: Record<string, string>;
  keyToSlot: Record<string, string>;
  slotDesc: Array<FieldDesc & { slot: SlotId; field: string }>;
};
export function decodePositional<T extends Partial<GenUISpec>>(spec: T, desc: FieldDesc[]): T;
export function toPositional<T extends Partial<GenUISpec>>(spec: T, desc: FieldDesc[]): T;
/** @throws {ContractError} when the contract's layout locks leave nothing eligible. */
export function layoutSchema(desc: FieldDesc[] | null, policy?: Policy | null, opts?: SpecOptions): JSONSchema;
export function prompt(desc: FieldDesc[], rows: Row[] | number, hint?: string, policy?: Policy | null, opts?: SpecOptions): ChatMessage[];
/** Repairs a spec. Decodes slot ids only when opts.schemaMode === "positional". */
export function tidy(spec: Partial<GenUISpec> & Record<string, unknown>, desc: FieldDesc[], rows: Row[] | number, policy?: Policy | null, opts?: SpecOptions): GenUISpec;
/** tidy() with schemaMode defaulting to "positional": raw model output → render-ready spec. */
export function finalizeSpec(raw: Partial<GenUISpec> & Record<string, unknown>, desc: FieldDesc[], rows: Row[] | number, policy?: Policy | null, opts?: SpecOptions): GenUISpec;
/** @throws {ContractError} when the contract's layout locks leave nothing eligible. */
export function heuristic(desc: FieldDesc[], rows: Row[] | number, policy?: Policy | null, opts?: { registry?: Registry | null }): GenUISpec;
