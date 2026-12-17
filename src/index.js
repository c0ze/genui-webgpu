// miniui-gen: browser-local WebGPU generative MiniUI with XGrammar-enforced
// design-system contracts. This barrel re-exports every layer; import a
// subpath ("miniui-gen/core", "/components", "/webgpu", "/react") to load less.
import { prepare } from "./core/data.js";
import { compilePolicy, hashPolicy } from "./core/design-systems.js";
import { createRegistry, isRegistry } from "./core/registry.js";
import { finalizeSpec, heuristic, layoutSchema, prompt } from "./core/spec.js";
import { registerGenUIElement, renderSpec } from "./components/index.js";
import { GenUIEngine, createEngine } from "./webgpu/index.js";

// Core is the single source of the shared names. The components and webgpu
// layers are re-exported by name so nothing is ambiguous: NONE, LAYOUTS and
// STYLES come from core (components re-exports the same values), and
// hashString is core's (the one schemaSignature and hashPolicy use; the cache
// keeps its own internal variant, available from "miniui-gen/webgpu").
export * from "./core/index.js";
export { NONE, LAYOUTS, STYLES, hashString } from "./core/index.js";
export { GenUIElement, registerGenUIElement, renderSpec } from "./components/index.js";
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
} from "./webgpu/index.js";

// One object that carries a registry, a compiled contract and (lazily) an
// engine, with the core functions bound to them.
//
//   const ui = createGenUI({ contract: "swiss_brutalist", components: { … } });
//   const { desc, rows } = ui.prepare(json);
//   ui.render(ui.heuristic(desc, rows), rows, el);
//
// config:
//   components   { name: def } or a registry from createRegistry()
//   contract     built-in contract id, a defineContract() result, or a contract object
//   customPrompt free-text style rules layered on the contract
//   schemaMode   "positional" (default) or "exact" (fine-tuned checkpoints)
//   engine       an engine instance, engine options for createEngine(), or false
//   model        model id handed to createEngine() when it builds one
export function createGenUI(config = {}) {
  const registry = isRegistry(config.registry || config.components)
    ? config.registry || config.components
    : createRegistry(config.components || config.registry || {});
  const contract = compilePolicy(config.contract ?? "auto", config.customPrompt || "");
  const schemaMode = config.schemaMode ?? "positional";
  const opts = { registry, schemaMode };

  let engine = config.engine && typeof config.engine === "object" && !isEngineOptions(config.engine) ? config.engine : null;
  const engineOptions = isEngineOptions(config.engine) ? config.engine : {};

  return {
    registry,
    contract,
    schemaMode,
    policyKey: hashPolicy(contract),
    // Built on first use, so pages that only render never load WebLLM.
    get engine() {
      if (!engine && config.engine !== false) {
        const modeOpt = config.schemaMode ? { schemaMode: config.schemaMode } : {};
        engine = createEngine({ model: config.model, ...modeOpt, registry, contract, ...engineOptions });
      }
      return engine;
    },
    prepare,
    schema: (desc, extra = {}) => layoutSchema(desc, contract, { ...opts, ...extra }),
    prompt: (desc, rows, hint = "", extra = {}) => prompt(desc, rows, hint, contract, { ...opts, ...extra }),
    heuristic: (desc, rows) => heuristic(desc, rows, contract, { registry }),
    finalize: (raw, desc, rows, extra = {}) => finalizeSpec(raw, desc, rows, contract, { ...opts, ...extra }),
    render: (spec, rows, target, extra = {}) => renderSpec(spec, rows, target, { policy: contract, registry, ...extra }),
    defineElement: (tagName) => registerGenUIElement(tagName),
  };
}

// A plain options bag (not an engine) is passed to createEngine(). Callbacks
// such as onProgress may sit in it; an engine has generate/load/run methods.
function isEngineOptions(v) {
  if (!v || typeof v !== "object") return false;
  if (typeof GenUIEngine === "function" && v instanceof GenUIEngine) return false;
  if (Object.getPrototypeOf(v) !== Object.prototype) return false;
  return !["generate", "load", "run", "plan", "chat"].some((m) => typeof v[m] === "function");
}
