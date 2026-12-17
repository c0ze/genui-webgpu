// Type declarations for the "miniui-gen" barrel (src/index.js): everything in
// "miniui-gen/core", the components and the WebGPU layer, plus createGenUI().
// Each subpath has its own declaration file: core.d.ts, components.d.ts,
// webgpu.d.ts and react.d.ts.

import type {
  ChatMessage,
  ComponentDef,
  FieldDesc,
  GenUISpec,
  JSONSchema,
  Policy,
  Registry,
  Row,
  SchemaMode,
  SpecOptions,
  StyleContract,
  prepare,
} from "./core.js";
import type { RenderHandle, RenderOptions, GenUIElement } from "./components.js";
import type { EngineOptions, GenUIEngine } from "./webgpu.js";

// Core first; NONE, LAYOUTS, STYLES and hashString are core's.
export * from "./core.js";
export { GenUIElement, registerGenUIElement, renderSpec } from "./components.js";
export type {
  RenderHandle,
  RenderOptions,
  StatusBadge,
  GenUIEngineLike,
  GenUISource,
  GenUIStatus,
  GenUISpecEventDetail,
  GenUISelectDetail,
  GenUIErrorDetail,
  GenUIEventMap,
} from "./components.js";
export {
  SpecCache,
  CACHE_DB,
  CACHE_STORE,
  DEFAULT_TTL_MS,
  DEFAULT_MAX_ENTRIES,
  GenUIEngine,
  createEngine,
  DEFAULT_MODELS,
  DEFAULT_WEBLLM_URL,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_LOAD_TIMEOUT_MS,
  FALLBACK_MODEL,
  WEBLLM_VERSION,
  TRUSTED_WEBLLM_ORIGINS,
  checkWebllmUrl,
  modelConfigHash,
  defaultSchemaMode,
  detectLocalModel,
  localModelUrl,
  isDeadWorkerError,
  registryKey,
  stripThink,
} from "./webgpu.js";
export type {
  SpecCacheOptions,
  SpecCacheKeyParts,
  SpecCacheStats,
  CachedSpec,
  EngineOptions,
  EngineState,
  EngineStatus,
  GenerateArgs,
  GenerateResult,
  RemoteFallback,
  RemoteFallbackRequest,
  ProgressReport,
  ModelDescriptor,
  AvailableModel,
} from "./webgpu.js";

export interface GenUIConfig {
  /** Custom components, or a registry from createRegistry(). */
  components?: Record<string, ComponentDef & { override?: boolean }> | Registry;
  registry?: Registry;
  /** A built-in contract id, a defineContract() result, or a contract object. */
  contract?: string | StyleContract | Policy;
  customPrompt?: string;
  schemaMode?: SchemaMode;
  /** An engine, options for createEngine(), or false for no engine. */
  engine?: GenUIEngine | EngineOptions | false;
  model?: string;
}

export interface GenUIInstance {
  registry: Registry;
  contract: Policy;
  schemaMode: SchemaMode;
  policyKey: string;
  /** Built on first access (null when config.engine === false). */
  readonly engine: GenUIEngine | null;
  prepare: typeof prepare;
  schema(desc: FieldDesc[], extra?: SpecOptions): JSONSchema;
  prompt(desc: FieldDesc[], rows: Row[] | number, hint?: string, extra?: SpecOptions): ChatMessage[];
  heuristic(desc: FieldDesc[], rows: Row[] | number): GenUISpec;
  finalize(raw: Partial<GenUISpec> & Record<string, unknown>, desc: FieldDesc[], rows: Row[] | number, extra?: SpecOptions): GenUISpec;
  render(spec: GenUISpec, rows: Row[], target: HTMLElement, extra?: RenderOptions): RenderHandle;
  defineElement(tagName?: string): typeof GenUIElement | null;
}

export function createGenUI(config?: GenUIConfig): GenUIInstance;
