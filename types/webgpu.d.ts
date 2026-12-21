// Type declarations for "miniui-gen/webgpu" (src/webgpu/index.js): browser-local
// spec generation on WebGPU (WebLLM), the persistent spec cache, and remote /
// rules fallbacks.

/// <reference lib="dom" />

import type { FieldDesc, GenUISpec, JSONSchema, Policy, Registry, Row, SchemaMode } from "./core.js";

// ---- spec cache --------------------------------------------------------------------

export const CACHE_DB: "miniui-gen-spec-cache";
export const CACHE_STORE: "specs";
export const DEFAULT_TTL_MS: number;
export const DEFAULT_MAX_ENTRIES: number;
/** The cache's own cyrb53 variant (base36, unpadded). The root barrel exports core's hashString instead. */
export function hashString(str: string, seed?: number): string;

export interface SpecCacheOptions {
  dbName?: string;
  storeName?: string;
  /** Cap on stored specs (least recently used evicted first). */
  maxEntries?: number;
  /** Default time to live in ms. */
  ttlMs?: number;
  /** Skip IndexedDB entirely. */
  memoryOnly?: boolean;
  /** Optional app namespace isolating entries on a shared origin. */
  namespace?: string;
  /** Injectable IndexedDB factory; null forces the in-memory store. */
  indexedDB?: IDBFactory | null;
  /** Injectable clock (tests). */
  now?: () => number;
}

export interface SpecCacheKeyParts {
  namespace?: string;
  schemaSig?: string;
  policyHash?: string;
  hint?: string;
  modelId?: string;
  modelConfigHash?: string;
  schemaMode?: SchemaMode | (string & {});
  registryKey?: string;
}

export interface CachedSpec {
  spec: GenUISpec;
  source?: string;
  schemaMode?: SchemaMode;
  tokens?: number;
  tps?: number;
  [key: string]: unknown;
}

export interface SpecCacheStats {
  backend: "indexeddb" | "memory";
  dbName: string;
  storeName: string;
  entries: number;
  maxEntries: number;
  ttlMs: number;
  hits: number;
  misses: number;
  writes: number;
  fallbackReason: string | null;
}

export class SpecCache {
  constructor(options?: SpecCacheOptions);
  readonly dbName: string;
  readonly storeName: string;
  maxEntries: number;
  ttlMs: number;
  now: () => number;
  hits: number;
  misses: number;
  writes: number;
  /** Why the cache runs in memory (null while IndexedDB works). */
  fallbackReason: string | null;
  readonly backendName: "indexeddb" | "memory";
  /** Stable key for one generation request. */
  makeKey(parts?: SpecCacheKeyParts): string;
  get(key: string): Promise<CachedSpec | undefined>;
  set(key: string, value: CachedSpec, ttlMs?: number): Promise<true>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  /** Remove expired entries now; resolves to how many were removed. */
  prune(): Promise<number>;
  stats(): Promise<SpecCacheStats>;
}

// ---- engine --------------------------------------------------------------------------

export const WEBLLM_VERSION: string;
export const DEFAULT_WEBLLM_URL: string;
export const DEFAULT_TIMEOUT_MS: number;
export const DEFAULT_LOAD_TIMEOUT_MS: number;
export const FALLBACK_MODEL: string;
export const TRUSTED_WEBLLM_ORIGINS: readonly string[];

export function checkWebllmUrl(raw: string, opts?: { base?: string; allowUntrusted?: boolean }): string;
export function modelConfigHash(appConfig: Record<string, unknown> | null | undefined, modelId: string | null | undefined): string;
export function stableStringify(value: unknown): string;

export interface ModelDescriptor {
  id: string;
  label: string;
  sizeGB: number;
  /** Fine-tuned weights served from weightsBaseUrl. */
  local: boolean;
  base?: string;
  fallback?: string;
  schemaMode: SchemaMode;
  recommended?: boolean;
}

export const DEFAULT_MODELS: readonly ModelDescriptor[];

/** "exact" for the fine-tuned checkpoints, "positional" for everything else. */
export function defaultSchemaMode(modelId: string | null | undefined): SchemaMode;
export function localModelUrl(modelId: string, weightsBaseUrl?: string): string;
/** HEAD probe for locally hosted weights; memoized per URL. */
export function detectLocalModel(url: string, opts?: { fetch?: typeof fetch; timeoutMs?: number }): Promise<boolean>;
/** True for errors after which the worker is unusable; never for a QueueTimeoutError (a long shared-queue wait). */
export function isDeadWorkerError(error: unknown): boolean;
export function stripThink(text: unknown): string;
/**
 * Stable key for a registry's components (part of the cache key). With `desc`
 * (and `rows`) it also names the components whose `when(desc, rows)` accepts the data.
 */
export function registryKey(registry: Registry | null | undefined, desc?: FieldDesc[] | null, rows?: Row[] | null): string;

export interface RemoteFallbackRequest {
  desc: FieldDesc[];
  rows: Row[];
  hint: string;
  policy: Policy | null;
  /** The exact-mode JSON schema the answer must satisfy. */
  schema: JSONSchema;
}

/** Answers with a spec, `{ spec }`, or JSON text. */
export type RemoteFallback = (
  request: RemoteFallbackRequest,
) => Promise<Partial<GenUISpec> | { spec: Partial<GenUISpec> } | string> | Partial<GenUISpec> | { spec: Partial<GenUISpec> } | string;

export interface ProgressReport {
  progress?: number;
  text?: string;
  timeElapsed?: number;
  [key: string]: unknown;
}

export interface EngineOptions {
  /** Model to load (default: the best available). */
  model?: string | null;
  /** Where local fine-tuned weights live. */
  weightsBaseUrl?: string;
  /** WebLLM ESM build. */
  webllmUrl?: string;
  /** Allow loading WebLLM from an origin outside the built-in CDN allowlist. */
  allowUntrustedWebllmUrl?: boolean;
  preferSharedWorker?: boolean;
  /** Base models default to "positional"; fine-tuned checkpoints use "exact" unless set. */
  schemaMode?: SchemaMode | "auto";
  /** Spec cache; null disables caching (default: a new SpecCache). */
  cache?: SpecCache | null;
  /** App namespace for cache isolation on shared origins. */
  namespace?: string;
  /** Used when WebGPU is unavailable or the local model fails. */
  remoteFallback?: RemoteFallback | null;
  /** Explicit cache key to share remote fallback answers across engine instances. */
  remoteCacheKey?: string | null;
  /** Per answer, ms. */
  timeoutMs?: number;
  /**
   * Model load + worker initialization timeout, ms (default 180_000). Each
   * download/progress report restarts it, so only a load that stalls this long fails.
   */
  loadTimeoutMs?: number;
  /**
   * Max wait in the SharedWorker queue behind other tabs before giving up with a
   * QueueTimeoutError, ms (default 300_000). The `timeoutMs` answer clock starts once the request runs.
   */
  queueTimeoutMs?: number;
  onProgress?: ((report: ProgressReport) => void) | null;
  models?: readonly ModelDescriptor[];
  /** WebLLM appConfig (default: prebuilt + local). */
  appConfig?: Record<string, unknown> | null;
  /** Core functions (default: miniui-gen/core). */
  core?: Record<string, unknown> | null;
  /** Custom completion backend (tests, proxies). */
  backend?: unknown;
  /** Passed through by createGenUI(); stored on options. */
  registry?: Registry | null;
  contract?: Policy | null;
}

export type EngineState = "idle" | "loading" | "ready" | "error";

export interface EngineStatus {
  state: EngineState;
  modelId: string | null;
  backend: "worker" | "shared-worker" | (string & {}) | null;
  error: string | null;
  cache: "indexeddb" | "memory" | null;
}

export interface GenerateArgs {
  desc: FieldDesc[];
  rows?: Row[];
  hint?: string;
  policy?: Policy | null;
  registry?: Registry | null;
  schemaMode?: SchemaMode;
  /** "reload" skips the cached answer, asks again and overwrites the cache entry. */
  cache?: "default" | "reload";
  /** Same as cache: "reload". */
  bypassCache?: boolean;
}

export interface GenerateResult {
  spec: GenUISpec;
  /** "rules", "cache", "remote", or the id of the model that answered. */
  source: "rules" | "cache" | "remote" | (string & {});
  cached: boolean;
  ms: number;
  tokens?: number;
  promptTokens?: number;
  tps?: number;
  schemaMode?: SchemaMode;
  /** For cached results: what produced the stored spec. */
  model?: string;
  /** Set when the model (or remote) failed and a fallback answered. */
  error?: string;
}

export interface AvailableModel extends ModelDescriptor {
  available: boolean;
}

export class GenUIEngine extends EventTarget {
  constructor(options?: EngineOptions);
  readonly options: Required<Omit<EngineOptions, "cache" | "registry" | "contract">> & Pick<EngineOptions, "registry" | "contract">;
  cache: SpecCache | null;
  remoteFallback: RemoteFallback | null;
  /** The loaded model, or null. */
  modelId: string | null;
  lastResult: GenerateResult | null;
  readonly status: EngineStatus;
  readonly ready: boolean;
  readonly loaded: boolean;
  /** True when a remote fallback can answer without WebGPU. */
  readonly hasRemoteFallback: boolean;
  /** Monotonic lifecycle counter incremented on load/switch/reload/dispose. */
  readonly epoch: number;
  /** Safe WebGPU detection: false in Node, insecure contexts or without an adapter. */
  hasWebGPU(options?: { fresh?: boolean }): Promise<boolean>;
  availableModels(): Promise<AvailableModel[]>;
  defaultModel(): Promise<string>;
  configHashFor(modelId: string | null | undefined): Promise<string>;
  /** Load a model (default: defaultModel()). Rejects without WebGPU. */
  load(modelId?: string): Promise<EngineStatus>;
  /** Cache → WebGPU model → remote fallback → rules. */
  generate(args: GenerateArgs): Promise<GenerateResult>;
  /** Read-only cache lookup (no model needed). */
  peekCache(args: GenerateArgs): Promise<GenerateResult | null>;
  /** Detach the worker (a SharedWorker stays up for other tabs). */
  dispose(): void;
}

export function createEngine(options?: EngineOptions): GenUIEngine;
