// Bring-Your-Own-Components. A registry holds host-defined layout components
// next to the built-in ones. Registered names join the spec schema's `layout`
// enum (so XGrammar lets the model pick them) and the prompt's component list
// (so the model knows what they are for); the renderer calls `render(ctx)`.
import { LAYOUTS } from "./design-systems.js";

export const COMPONENT_NAME = /^[a-z][a-z0-9_-]{1,31}$/;
export const BUILTIN_LAYOUTS = Object.freeze([...LAYOUTS]);

function validate(name, def) {
  if (typeof name !== "string" || !COMPONENT_NAME.test(name)) {
    throw new TypeError(`component name must match ${COMPONENT_NAME} (got ${JSON.stringify(name)})`);
  }
  if (name === "none") throw new TypeError(`"none" is reserved`);
  if (!def || typeof def !== "object") throw new TypeError(`component "${name}" needs a definition object`);
  if (typeof def.description !== "string" || !def.description.trim()) {
    throw new TypeError(`component "${name}" needs a description: the model reads it to decide when to use it`);
  }
  if (typeof def.render !== "function") throw new TypeError(`component "${name}" needs a render(ctx) function`);
  if (def.when != null && typeof def.when !== "function") throw new TypeError(`component "${name}": when must be a function`);
}

// The description reaches the system prompt: one line, bounded.
const oneLine = (s) => String(s).replace(/\s+/g, " ").trim().slice(0, 200);

export function createRegistry(initial = {}) {
  const defs = new Map();

  const api = {
    // register(name, { description, when?, render, selfGrouping? }, { override? })
    // Built-in layout names are protected unless { override: true }.
    register(name, def, opts = {}) {
      validate(name, def);
      if (BUILTIN_LAYOUTS.includes(name) && !opts.override) {
        throw new Error(`"${name}" is a built-in layout; pass { override: true } to replace its renderer`);
      }
      defs.set(name, Object.freeze({
        name,
        description: oneLine(def.description),
        when: def.when || null,
        render: def.render,
        selfGrouping: !!def.selfGrouping,
        builtin: BUILTIN_LAYOUTS.includes(name),
      }));
      return api;
    },
    unregister(name) { return defs.delete(name); },
    get(name) { return defs.get(name) || null; },
    has(name) { return defs.has(name); },
    // Registered names, in registration order.
    list() { return [...defs.keys()]; },
    get size() { return defs.size; },
    // Names whose `when(desc, rows)` accepts this data (no `when` = always).
    // A throwing `when` counts as "no": a host bug must not break generation.
    availableFor(desc, rows) {
      const out = [];
      for (const [name, def] of defs) {
        if (!def.when) { out.push(name); continue; }
        try { if (def.when(desc || [], rows)) out.push(name); } catch { /* not eligible */ }
      }
      return out;
    },
    // Prompt lines for the eligible components, in the built-in list's format.
    promptLines(desc, rows) {
      return api.availableFor(desc, rows).map((name) => {
        const def = defs.get(name);
        return `- ${name}: ${def.description}${def.builtin ? "" : " (custom)"}`;
      });
    },
  };

  const entries = initial && typeof initial.list === "function" && typeof initial.get === "function"
    ? initial.list().map((n) => [n, initial.get(n), { override: initial.get(n).builtin }])
    : Object.entries(initial || {}).map(([n, d]) => [n, d, { override: !!d?.override }]);
  for (const [name, def, opts] of entries) api.register(name, def, opts);
  return api;
}

export const isRegistry = (r) => !!r && typeof r.availableFor === "function" && typeof r.list === "function";
