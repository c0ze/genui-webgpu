// miniui-gen/webgpu: browser-local spec generation on WebGPU (WebLLM), with a
// persistent IndexedDB spec cache, a SharedWorker engine shared across tabs,
// and remote / rules fallbacks.
export { SpecCache, CACHE_DB, CACHE_STORE, DEFAULT_TTL_MS, DEFAULT_MAX_ENTRIES, hashString } from "./cache.js";
export {
  GenUIEngine,
  createEngine,
  DEFAULT_MODELS,
  DEFAULT_WEBLLM_URL,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_LOAD_TIMEOUT_MS,
  FALLBACK_MODEL,
  WEBLLM_VERSION,
  defaultSchemaMode,
  detectLocalModel,
  localModelUrl,
  isDeadWorkerError,
  registryKey,
  stripThink,
} from "./engine.js";
export { TRUSTED_WEBLLM_ORIGINS, checkWebllmUrl, modelConfigHash, stableStringify } from "./config.js";
