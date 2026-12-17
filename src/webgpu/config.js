// Shared by the page-side engine and the workers: which WebLLM builds may be
// imported, and a stable identity for a model's effective configuration.
//
// Both run before any import(), in the page and again in the worker, so a page
// (or a stale tab) cannot make a shared engine execute code from an arbitrary
// origin, and a SharedWorker never keeps serving weights loaded under an older
// appConfig entry for the same model id.

import { hashString } from "./cache.js";

/** Origins a WebLLM build may be imported from without opting out of the check. */
export const TRUSTED_WEBLLM_ORIGINS = Object.freeze([
  "https://cdn.jsdelivr.net",
  "https://esm.sh",
  "https://unpkg.com",
]);

const originOf = (href) => {
  try {
    const o = new URL(href).origin;
    return o && o !== "null" ? o : null;
  } catch {
    return null;
  }
};

/**
 * Resolve and validate a WebLLM ESM URL. Allowed: same origin as `base`, or
 * https on one of TRUSTED_WEBLLM_ORIGINS. `allowUntrusted` lifts the origin
 * check (never the http(s) one). Returns the absolute URL; throws otherwise.
 */
export function checkWebllmUrl(raw, { base, allowUntrusted = false } = {}) {
  let url;
  try {
    url = base ? new URL(String(raw), base) : new URL(String(raw));
  } catch {
    throw new TypeError(`invalid webllm URL: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new TypeError(`webllm URL must be http(s): ${url.href}`);
  }
  if (allowUntrusted) return url.href;
  const sameOrigin = !!base && originOf(base) === url.origin;
  const cdn = url.protocol === "https:" && TRUSTED_WEBLLM_ORIGINS.includes(url.origin);
  if (!sameOrigin && !cdn) {
    const err = new Error(
      `untrusted webllm URL ${url.href}: use this page's origin or ${TRUSTED_WEBLLM_ORIGINS.join(", ")}, ` +
        "or pass allowUntrustedWebllmUrl: true",
    );
    err.name = "SecurityError";
    throw err;
  }
  return url.href;
}

/** JSON.stringify with sorted object keys, so equal configs hash equally. */
export function stableStringify(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined && typeof value[k] !== "function").sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

/**
 * Hash of the effective appConfig entry for `modelId` (weights URL, model
 * library, overrides). Different weights or library for the same id give a
 * different hash. Without an appConfig or a matching entry: hash of the id.
 */
export function modelConfigHash(appConfig, modelId) {
  const list = appConfig && Array.isArray(appConfig.model_list) ? appConfig.model_list : null;
  const entry = list ? list.find((m) => m && m.model_id === modelId) : null;
  return hashString(stableStringify({ modelId: modelId ?? null, entry: entry ?? null }));
}
