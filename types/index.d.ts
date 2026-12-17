// Type declarations for miniui-gen. One file serves every subpath export
// ("miniui-gen", "/core", "/components", "/webgpu", "/react"); each subpath's
// runtime module exports the subset of these names that belongs to it.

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

export interface Prepared {
  rows: Row[];
  desc: FieldDesc[];
  /** What the cleaning step repaired, in plain words. */
  fixes: string[];
}

export function parseLoose(text: string, fixes: string[]): unknown;
export function findRows(data: unknown, fixes: string[]): Row[];
export function flatten(row: Row): Row;
export function normalize(rows: Row[], fixes: string[]): Row[];
export function isImage(v: unknown): boolean;
export function isDate(v: unknown): boolean;
export function describe(rows: Row[]): FieldDesc[];
export function forModel(desc: FieldDesc[], rows: number, max?: number): FieldDesc[];
export function prepare(input: string | unknown): Prepared;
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

/** CSS custom properties, e.g. { "--ds-accent": "#ff3366" }. */
export type DesignTokens = Record<string, string>;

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
/** Validates locks/tokens against the known axes and returns a compiled policy. */
export function defineContract(config: ContractConfig): Policy;
/** Stable cache key for a policy, e.g. "pol_0abc…". */
export function hashPolicy(policy: Policy | null | undefined): string;

// ---- registry --------------------------------------------------------------------

export interface ComponentContext {
  spec: GenUISpec;
  rows: Row[];
  desc?: FieldDesc[];
  design?: Design;
  policy?: Policy;
  [key: string]: unknown;
}

export interface ComponentDef {
  /** One line the model reads to decide when to pick this component. */
  description: string;
  /** Eligibility for a dataset; omitted means always eligible. */
  when?: (desc: FieldDesc[], rows?: Row[]) => boolean;
  render: (ctx: ComponentContext) => HTMLElement;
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

export function layoutChoices(desc: FieldDesc[], policy?: Policy | null, opts?: SpecOptions): string[];
export function encodePositional(desc: FieldDesc[]): {
  slotToKey: Record<string, string>;
  keyToSlot: Record<string, string>;
  slotDesc: Array<FieldDesc & { slot: SlotId; field: string }>;
};
export function decodePositional<T extends Partial<GenUISpec>>(spec: T, desc: FieldDesc[]): T;
export function toPositional<T extends Partial<GenUISpec>>(spec: T, desc: FieldDesc[]): T;
export function layoutSchema(desc: FieldDesc[] | null, policy?: Policy | null, opts?: SpecOptions): JSONSchema;
export function prompt(desc: FieldDesc[], rows: Row[] | number, hint?: string, policy?: Policy | null, opts?: SpecOptions): ChatMessage[];
/** Repairs a spec. Decodes slot ids only when opts.schemaMode === "positional". */
export function tidy(spec: Partial<GenUISpec> & Record<string, unknown>, desc: FieldDesc[], rows: Row[] | number, policy?: Policy | null, opts?: SpecOptions): GenUISpec;
/** tidy() with schemaMode defaulting to "positional": raw model output → render-ready spec. */
export function finalizeSpec(raw: Partial<GenUISpec> & Record<string, unknown>, desc: FieldDesc[], rows: Row[] | number, policy?: Policy | null, opts?: SpecOptions): GenUISpec;
export function heuristic(desc: FieldDesc[], rows: Row[] | number, policy?: Policy | null, opts?: { registry?: Registry | null }): GenUISpec;

// ---- components (miniui-gen/components) ---------------------------------------------

export function renderSpec(spec: GenUISpec, rows: Row[], target: HTMLElement, policy?: Policy | null, opts?: Record<string, unknown>): unknown;
export class GenUIElement extends HTMLElement {
  data: unknown;
  src: string | null;
  contract: string | StyleContract | Policy | null;
  customPrompt: string;
  hint: string;
  model: string | null;
  layout: string | null;
  schemaMode: SchemaMode;
  actions: unknown;
  registry: Registry | null;
  engine: unknown;
  [key: string]: unknown;
}
export function registerGenUIElement(tagName?: string): unknown;

// ---- webgpu (miniui-gen/webgpu) ------------------------------------------------------

export interface EngineOptions {
  model?: string;
  schemaMode?: SchemaMode;
  registry?: Registry | null;
  contract?: Policy | null;
  [key: string]: unknown;
}
export class GenUIEngine {
  constructor(options?: EngineOptions);
  [key: string]: unknown;
}
export function createEngine(options?: EngineOptions): GenUIEngine;
export class SpecCache {
  constructor(options?: Record<string, unknown>);
  [key: string]: unknown;
}

// ---- package barrel -------------------------------------------------------------------

export interface GenUIConfig {
  components?: Record<string, ComponentDef & { override?: boolean }> | Registry;
  registry?: Registry;
  contract?: string | StyleContract | Policy;
  customPrompt?: string;
  schemaMode?: SchemaMode;
  engine?: GenUIEngine | EngineOptions | false;
  model?: string;
}

export interface GenUIInstance {
  registry: Registry;
  contract: Policy;
  schemaMode: SchemaMode;
  policyKey: string;
  readonly engine: GenUIEngine | null;
  prepare: typeof prepare;
  schema(desc: FieldDesc[], extra?: SpecOptions): JSONSchema;
  prompt(desc: FieldDesc[], rows: Row[] | number, hint?: string, extra?: SpecOptions): ChatMessage[];
  heuristic(desc: FieldDesc[], rows: Row[] | number): GenUISpec;
  finalize(raw: Record<string, unknown>, desc: FieldDesc[], rows: Row[] | number, extra?: SpecOptions): GenUISpec;
  render(spec: GenUISpec, rows: Row[], target: HTMLElement, extra?: Record<string, unknown>): unknown;
  defineElement(tagName?: string): unknown;
}

export function createGenUI(config?: GenUIConfig): GenUIInstance;

// ---- react (miniui-gen/react) ---------------------------------------------------------

export interface GenUIProps {
  data?: unknown;
  src?: string;
  contract?: string | StyleContract | Policy;
  customPrompt?: string;
  hint?: string;
  model?: string;
  layout?: string;
  schemaMode?: SchemaMode;
  actions?: unknown;
  registry?: Registry;
  engine?: unknown;
  tagName?: string;
  onSelect?: (detail: any, event: Event) => void;
  onAction?: (detail: any, event: Event) => void;
  onSpec?: (detail: any, event: Event) => void;
  onStatus?: (detail: any, event: Event) => void;
  className?: string;
  style?: Record<string, string | number>;
  id?: string;
  children?: unknown;
  [key: string]: unknown;
}

export interface UseGenUIResult {
  ref: (node: HTMLElement | null) => void;
  element: HTMLElement | null;
  ready: boolean;
  spec: GenUISpec | null;
  status: unknown;
  error: unknown;
}

export const DEFAULT_TAG: "gen-ui";
export const GENUI_PROPS: readonly string[];
export const GENUI_EVENTS: Readonly<Record<"onSelect" | "onAction" | "onSpec" | "onStatus", readonly string[]>>;
export function ensureGenUIElement(tagName?: string): Promise<boolean>;
export function useGenUI(options?: GenUIProps): UseGenUIResult;
/** React component rendering <gen-ui>; typed loosely so React's types stay optional. */
export const GenUI: (props: GenUIProps & { ref?: unknown }) => unknown;
