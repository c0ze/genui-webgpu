// Design System Contracts & System-Prompt Style Enforcement.
//
// Rather than simple color themes, a style contract defines structural, visual,
// typographic, surface-physics, and component-composition rules. Policies are
// enforced at three layers simultaneously:
//   1. Injected into the model's system prompt as an explicit contract.
//   2. Compiled into hard JSON-schema enum/const locks (so XGrammar makes
//      violations mathematically impossible, even for a 0.6B/1.7B model).
//   3. Applied deterministically by the renderer as multi-axis design tokens
//      and scoped CSS custom properties (no raw HTML/JS injection).

import { hashString, stableStringify } from "./data.js";

export const LAYOUTS = [
  "carousel",
  "accordion",
  "tabs",
  "split_panel",
  "kanban",
  "bento",
  "data_grid",
  "timeline",
  "cards",
  "gallery",
];

export const AESTHETICS = [
  "swiss_grid",
  "frosted_glass",
  "neo_brutalist",
  "editorial_magazine",
  "retro_workbench",
  "cyber_terminal",
  "tactile_soft",
];

export const SURFACES = [
  "flat",
  "elevated",
  "glass",
  "bordered",
  "hard_shadow",
  "recessed",
];

export const DENSITIES = ["compact", "comfortable", "spacious"];
export const CORNERS = ["sharp", "subtle", "rounded", "pill"];
export const TYPOGRAPHIES = ["grotesk", "editorial_serif", "technical_mono", "display_contrast"];
export const ACCENT_MODES = ["subtle_tint", "solid_chrome", "outline_signal", "gradient_glow"];

export const DEFAULT_DESIGN = {
  aesthetic: "tactile_soft",
  surface: "elevated",
  density: "comfortable",
  corners: "rounded",
  typography: "grotesk",
  accent_mode: "subtle_tint",
};

// Built-in Design System Contracts. Each preset combines a rich natural-language
// system-prompt directive with structured schema locks and optional token overrides.
export const STYLE_CONTRACTS = {
  auto: {
    id: "auto",
    label: "Auto (model decides design & components)",
    directive: "",
    locks: {},
    tokens: {},
  },

  swiss_brutalist: {
    id: "swiss_brutalist",
    label: "Swiss Brutalist Utility (grid, 0px, hard shadow, mono labels)",
    directive:
      "ENFORCE SWISS BRUTALIST DESIGN SYSTEM: Use stark architectural geometry with sharp 0px corners, " +
      "2px solid borders with hard offset shadows, technical monospace metadata labels, compact information density, " +
      "and solid-chrome or outline-signal accents. Prefer data_grid, split_panel, accordion, or kanban. " +
      "NEVER use carousel or glassmorphism. Always show summary_strip for quantitative clarity.",
    locks: {
      aesthetic: ["neo_brutalist", "swiss_grid"],
      surface: ["hard_shadow", "bordered"],
      corners: ["sharp"],
      density: ["compact", "comfortable"],
      typography: ["technical_mono", "grotesk"],
      accent_mode: ["solid_chrome", "outline_signal"],
      forbiddenLayouts: ["carousel"],
      summary_strip: true,
    },
    tokens: {
      "--ds-border-w": "2px",
      "--ds-eyebrow-transform": "uppercase",
    },
  },

  spatial_glass: {
    id: "spatial_glass",
    label: "Spatial Frosted Studio (glassmorphism, spacious, glow, KPI + carousel/bento)",
    directive:
      "ENFORCE SPATIAL FROSTED STUDIO DESIGN SYSTEM: Use translucent frosted glass panels with backdrop blur, " +
      "generous spacious rhythm, rounded corners, crisp grotesk or display typography, and gradient glow accents. " +
      "Prefer carousel, bento, tabs, or split_panel for modern showcase workflows. " +
      "Always include summary_strip and filter_bar when there are multiple items.",
    locks: {
      aesthetic: ["frosted_glass"],
      surface: ["glass"],
      corners: ["rounded", "pill"],
      density: ["spacious", "comfortable"],
      accent_mode: ["gradient_glow", "subtle_tint"],
      preferredLayouts: ["carousel", "bento", "tabs", "split_panel", "gallery"],
      summary_strip: true,
    },
    tokens: {
      "--ds-blur": "18px",
    },
  },

  editorial_broadsheet: {
    id: "editorial_broadsheet",
    label: "Editorial Print Broadsheet (serif display, hairlines, zero shadows)",
    directive:
      "ENFORCE EDITORIAL BROADSHEET DESIGN SYSTEM: Emulate an authoritative print magazine. " +
      "Use editorial serif or display contrast typography, flat hairline borders with zero box-shadows, " +
      "sharp corners, spacious reading rhythm, and restrained outline or subtle tint accents. " +
      "Prefer bento, accordion, timeline, split_panel, or cards. NEVER use kanban.",
    locks: {
      aesthetic: ["editorial_magazine"],
      surface: ["flat", "bordered"],
      corners: ["sharp"],
      density: ["spacious", "comfortable"],
      typography: ["editorial_serif", "display_contrast"],
      accent_mode: ["outline_signal", "subtle_tint"],
      forbiddenLayouts: ["kanban"],
    },
    tokens: {
      "--ds-border-w": "1px",
      "--ds-eyebrow-transform": "uppercase",
    },
  },

  workbench_retro: {
    id: "workbench_retro",
    label: "Amiga Workbench 1.3 Chrome (window titlebars, bevels, 0px, mono)",
    directive:
      "ENFORCE AMIGA WORKBENCH 1.3 CHROME: Classic cobalt-blue/white/amber retro workstation UI. " +
      "Sharp 0px corners, 2px borders with hard black drop shadows, inverted white window titlebars on every " +
      "panel, accordion header, tab, and modal inspector, technical monospace typography, solid chrome badges.",
    locks: {
      aesthetic: ["retro_workbench"],
      surface: ["hard_shadow"],
      corners: ["sharp"],
      typography: ["technical_mono"],
      accent_mode: ["solid_chrome"],
    },
    tokens: {
      "--ds-border-w": "2px",
    },
  },

  mission_control: {
    id: "mission_control",
    label: "Mission Control Console (CRT dark, dashed panels, KPI + filter bar)",
    directive:
      "ENFORCE MISSION CONTROL OPERATIONS CONSOLE: Dark high-contrast phosphor terminal aesthetic, " +
      "recessed or bordered dashed panels, sharp corners, compact telemetry density, technical monospace throughout, " +
      "outline signal badges. ALWAYS enable both summary_strip and filter_bar. " +
      "Prefer data_grid, split_panel, timeline, or accordion.",
    locks: {
      aesthetic: ["cyber_terminal"],
      surface: ["recessed", "bordered"],
      corners: ["sharp"],
      density: ["compact"],
      typography: ["technical_mono"],
      accent_mode: ["outline_signal"],
      summary_strip: true,
      filter_bar: true,
    },
    tokens: {
      "--ds-eyebrow-transform": "uppercase",
    },
  },

  tactile_workspace: {
    id: "tactile_workspace",
    label: "Tactile MiniUI Workspace (elevated panels, pill chrome, filterable)",
    directive:
      "ENFORCE TACTILE MINIUI WORKSPACE: Warm neutral elevated surfaces with subtle depth, " +
      "rounded corners, comfortable interactive density, clean grotesk typography, subtle tint badges. " +
      "Always include filter_bar for rapid exploration. Prefer split_panel, tabs, kanban, accordion, or carousel.",
    locks: {
      aesthetic: ["tactile_soft"],
      surface: ["elevated"],
      corners: ["rounded"],
      density: ["comfortable"],
      typography: ["grotesk"],
      accent_mode: ["subtle_tint", "solid_chrome"],
      filter_bar: true,
    },
    tokens: {},
  },
};

// ---- Design-token sanitization ------------------------------------------------
// Tokens become CSS custom properties on the render root. Each known token
// accepts only its own value grammar; any other --ds-* token accepts a plain
// length, number, color or keyword. Nothing that can call a CSS function other
// than a color function, close the declaration or open a block gets through.

const TOKEN_NAME = /^--ds-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NUM = String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)`;
const FN_COLOR = new RegExp(
  String.raw`^(?:rgba?|hsla?)\(\s*${NUM}(?:deg|rad|grad|turn|%)?(?:\s*[,\s/]\s*${NUM}%?){2,3}\s*\)$`,
  "i",
);
const COLOR_KEYWORDS = new Set([
  "transparent", "currentcolor", "black", "white", "gray", "grey", "silver", "red", "maroon", "orange", "gold",
  "yellow", "olive", "lime", "green", "teal", "aqua", "cyan", "blue", "navy", "purple", "fuchsia", "magenta",
  "pink", "brown", "tan", "beige", "ivory", "coral", "salmon", "crimson", "indigo", "violet", "orchid", "khaki",
  "lavender", "turquoise", "tomato", "chocolate", "slategray", "slategrey", "darkgray", "darkgrey", "lightgray",
  "lightgrey", "whitesmoke", "gainsboro", "dimgray", "dimgrey", "steelblue", "skyblue", "royalblue", "midnightblue",
  "seagreen", "forestgreen", "darkgreen", "darkred", "darkblue", "darkorange", "hotpink", "deeppink", "plum",
]);
const LENGTH = new RegExp(String.raw`^(?:0|${NUM.replace("[+-]?", "")}(?:px|rem|em))$`, "i");
const GENERIC_LENGTH = new RegExp(String.raw`^${NUM}(?:px|rem|em|%|ch|ex|vh|vw|vmin|vmax|ms|s|deg)?$`, "i");
const KEYWORD = /^[a-z][a-z-]{0,31}$/i;
// Defence in depth: whatever the grammar, these never pass.
const FORBIDDEN_VALUE = /[;{}<>\\"'`]|url\s*\(|expression\s*\(|@import|javascript:|var\s*\(|attr\s*\(|image\s*\(|\/\*/i;

const isColor = (v) => HEX_COLOR.test(v) || FN_COLOR.test(v) || COLOR_KEYWORDS.has(v.toLowerCase());

const TOKEN_RULES = {
  "--ds-accent": isColor,
  "--ds-bg": isColor,
  "--ds-border-w": (v) => LENGTH.test(v),
  "--ds-blur": (v) => LENGTH.test(v),
  "--ds-eyebrow-transform": (v) => ["none", "uppercase", "lowercase", "capitalize"].includes(v),
  "--ds-zebra": (v) => v === "0" || v === "1",
};
const LENGTH_TOKENS = new Set(["--ds-border-w", "--ds-blur"]);

// The value to set for a design token, or null when the name or value is not
// allowed. Numbers are accepted for length tokens (2 → "2px").
export function sanitizeToken(name, value) {
  if (typeof name !== "string" || !TOKEN_NAME.test(name)) return null;
  if (value === null || value === undefined || typeof value === "object" || typeof value === "function") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    value = LENGTH_TOKENS.has(name) ? (value === 0 ? "0" : `${value}px`) : String(value);
  }
  const v = String(value).trim();
  if (!v || v.length > 64 || FORBIDDEN_VALUE.test(v)) return null;
  const rule = TOKEN_RULES[name];
  if (rule) return rule(v) ? v : null;
  return isColor(v) || GENERIC_LENGTH.test(v) || KEYWORD.test(v) ? v : null;
}

// Only the tokens that pass sanitizeToken(), with their sanitized values.
export function sanitizeTokens(tokens) {
  const out = {};
  if (!tokens || typeof tokens !== "object") return out;
  for (const [k, v] of Object.entries(tokens)) {
    const safe = sanitizeToken(k, v);
    if (safe !== null) out[k] = safe;
  }
  return out;
}

// ---- Free-text System-Prompt Policy Compiler --------------------------------
// Extracts explicit structural & visual constraints from a custom user/host
// system prompt so that XGrammar enforces them in addition to prompt guidance.

const LAYOUT_ALIASES = {
  carousel: /\b(carousel|slider|slideshow|slide\s*deck)\b/i,
  accordion: /\b(accordion|collapsible|disclosure|faq)\b/i,
  tabs: /\b(tabs?|tabbed)\b/i,
  split_panel: /\b(split[\s_-]?panel|master[\s_-]?detail|inspector|side[\s_-]?panel)\b/i,
  kanban: /\b(kanban|board|columns?\s+board)\b/i,
  bento: /\b(bento|spotlight|hero\s+grid)\b/i,
  data_grid: /\b(data[\s_-]?grid|table|spreadsheet|matrix)\b/i,
  timeline: /\b(timeline|chronolog\w+|changelog)\b/i,
  cards: /\b(cards?|card\s+grid)\b/i,
  gallery: /\b(gallery|posters?|thumbnails?)\b/i,
};

function intersectOrSet(current, values) {
  if (!values || !values.length) return current;
  if (!current || !current.length) return [...values];
  const hit = current.filter((v) => values.includes(v));
  return hit.length ? hit : [...values];
}

// `preset` is a built-in contract id ("swiss_brutalist", …) or a contract
// object ({ id, label, directive, locks, tokens }, e.g. from defineContract).
export function compilePolicy(preset = "auto", customText = "") {
  const base = (preset && typeof preset === "object")
    ? { id: preset.presetId || preset.id || "custom", label: preset.label || preset.id || "Custom contract",
        directive: preset.directive || "", locks: preset.locks || {}, tokens: preset.tokens || {} }
    : STYLE_CONTRACTS[preset] || STYLE_CONTRACTS.auto;
  const text = (customText || "").trim();
  const locks = structuredClone(base.locks || {});
  const tokens = sanitizeTokens(base.tokens);

  const directives = [];
  if (base.directive) directives.push(base.directive);
  if (text) directives.push(`HOST CUSTOM STYLE CONTRACT:\n${text}`);

  if (text) {
    // 1. Forbidden / mandatory layouts ("never use carousel", "no kanban", "must use accordion")
    const forbidden = new Set(locks.forbiddenLayouts || []);
    const requiredLayouts = [];
    for (const [layout, rx] of Object.entries(LAYOUT_ALIASES)) {
      const negRx = new RegExp(`\\b(?:never|no|avoid|forbid|disallow|don't|do not|without)\\b[^.;\\n]{0,36}${rx.source}`, "i");
      const reqRx = new RegExp(`\\b(?:must|always|only|force|use|render\\s+as)\\b[^.;\\n]{0,28}${rx.source}`, "i");
      if (negRx.test(text)) forbidden.add(layout);
      else if (reqRx.test(text)) requiredLayouts.push(layout);
    }
    if (forbidden.size) locks.forbiddenLayouts = [...forbidden];
    if (requiredLayouts.length) locks.allowedLayouts = requiredLayouts;

    // 2. Aesthetic signals
    if (/\b(brutalist|neo[\s-]?brutalist)\b/i.test(text)) locks.aesthetic = ["neo_brutalist"];
    else if (/\b(swiss|international\s+grid|bauhaus)\b/i.test(text)) locks.aesthetic = ["swiss_grid"];
    else if (/\b(glass|glassmorph\w*|frosted|translucent|spatial)\b/i.test(text)) locks.aesthetic = ["frosted_glass"];
    else if (/\b(editorial|magazine|broadsheet|newspaper|print)\b/i.test(text)) locks.aesthetic = ["editorial_magazine"];
    else if (/\b(workbench|amiga|retro\s+os|window\s+chrome)\b/i.test(text)) locks.aesthetic = ["retro_workbench"];
    else if (/\b(terminal|crt|phosphor|hacker|mission\s+control|console)\b/i.test(text)) locks.aesthetic = ["cyber_terminal"];
    else if (/\b(tactile|soft\s+ui|minimal\s+saas|warm\s+workspace)\b/i.test(text)) locks.aesthetic = ["tactile_soft"];

    // 3. Surface physics
    if (/\b(glass|frosted|backdrop\s*blur|translucent)\b/i.test(text)) locks.surface = ["glass"];
    else if (/\b(hard\s+shadow|offset\s+shadow|brutalist\s+shadow|drop\s+shadow)\b/i.test(text)) locks.surface = ["hard_shadow"];
    else if (/\b(recessed|inset|sunken)\b/i.test(text)) locks.surface = ["recessed"];
    else if (/\b(flat|no\s+shadow|zero\s+shadow|hairline)\b/i.test(text)) locks.surface = intersectOrSet(locks.surface, ["flat", "bordered"]);
    else if (/\b(elevated|soft\s+shadow|floating)\b/i.test(text)) locks.surface = ["elevated"];
    else if (/\b(bordered|wireframe|outlined)\b/i.test(text)) locks.surface = ["bordered"];

    // 4. Corners
    if (/\b(sharp|0px|square\s+corners?|no\s+radius|zero\s+radius|unrounded)\b/i.test(text)) locks.corners = ["sharp"];
    else if (/\b(pill|fully\s+rounded|capsule)\b/i.test(text)) locks.corners = ["pill"];
    else if (/\b(rounded|soft\s+corners?)\b/i.test(text)) locks.corners = ["rounded"];
    else if (/\b(subtle\s+radius|slightly\s+rounded)\b/i.test(text)) locks.corners = ["subtle"];

    // 5. Density
    if (/\b(compact|dense|high[\s-]?density|tight)\b/i.test(text)) locks.density = ["compact"];
    else if (/\b(spacious|airy|generous|roomy|editorial\s+spacing)\b/i.test(text)) locks.density = ["spacious"];
    else if (/\b(comfortable|balanced)\b/i.test(text)) locks.density = ["comfortable"];

    // 6. Typography
    if (/\b(monospace|mono\b|code\s+font|tabular\s+mono)\b/i.test(text)) locks.typography = ["technical_mono"];
    else if (/\b(serif|editorial\s+type|georgia|palatino)\b/i.test(text)) locks.typography = ["editorial_serif"];
    else if (/\b(display\s+contrast|bold\s+headline|editorial\s+headline)\b/i.test(text)) locks.typography = ["display_contrast"];
    else if (/\b(sans[\s-]?serif|grotesk|clean\s+sans)\b/i.test(text)) locks.typography = ["grotesk"];

    // 7. Accent treatment
    if (/\b(gradient\s+glow|neon\s+glow|luminous|glow\s+accent)\b/i.test(text)) locks.accent_mode = ["gradient_glow"];
    else if (/\b(solid\s+chrome|inverted\s+header|heavy\s+accent|filled\s+badges?)\b/i.test(text)) locks.accent_mode = ["solid_chrome"];
    else if (/\b(outline\s+signal|wireframe\s+badges?|outlined\s+badges?)\b/i.test(text)) locks.accent_mode = ["outline_signal"];
    else if (/\b(subtle\s+tint|muted\s+accent|pastel\s+tint)\b/i.test(text)) locks.accent_mode = ["subtle_tint"];

    // 8. Companion MiniUI panels (KPI summary strip & interactive filter bar)
    if (/\b(no|without|hide|never)\b[^.;\n]{0,28}\b(kpi|summary[\s_-]?strip|stats?\s+bar|metrics?\s+strip)\b/i.test(text)) {
      locks.summary_strip = false;
    } else if (/\b(kpi|summary[\s_-]?strip|stats?\s+bar|metrics?\s+strip|summary\s+panel)\b/i.test(text)) {
      locks.summary_strip = true;
    }

    if (/\b(no|without|hide|never)\b[^.;\n]{0,28}\b(filter[\s_-]?bar|search\s+bar|facet)\b/i.test(text)) {
      locks.filter_bar = false;
    } else if (/\b(filter[\s_-]?bar|search\s+bar|filterable|facet\s+pills?)\b/i.test(text)) {
      locks.filter_bar = true;
    }

    // 9. Explicit safe CSS token directives in custom system prompt
    // Supports e.g. "accent: #ff3366", "border: 3px", "uppercase headers", "striped rows"
    const hexMatch = text.match(/\baccent(?:\s*color)?\s*[:=]\s*(#[0-9a-fA-F]{3,8})\b/i);
    if (hexMatch) tokens["--ds-accent"] = hexMatch[1];
    const bgMatch = text.match(/\b(?:bg|background)(?:\s*color)?\s*[:=]\s*(#[0-9a-fA-F]{3,8})\b/i);
    if (bgMatch) tokens["--ds-bg"] = bgMatch[1];
    const borderW = text.match(/\b([1-4])px\s+borders?\b/i);
    if (borderW) tokens["--ds-border-w"] = `${borderW[1]}px`;
    if (/\buppercase\s+(?:headers?|labels?|eyebrows?|titles?)\b/i.test(text)) {
      tokens["--ds-eyebrow-transform"] = "uppercase";
    }
    if (/\b(?:zebra|striped)\s+rows?\b/i.test(text)) {
      tokens["--ds-zebra"] = "1";
    }
  }
  // Every value, preset or parsed, passes the same property-specific check.
  const safeTokens = sanitizeTokens(tokens);

  return {
    id: text ? `${base.id}+custom` : base.id,
    presetId: base.id,
    label: text ? (base.id === "auto" ? "Custom System Prompt" : `${base.label} + custom`) : base.label,
    directive: directives.join("\n\n"),
    locks,
    tokens: safeTokens,
    summary: summarizeLocks(locks, safeTokens),
  };
}

export function summarizeLocks(locks, tokens) {
  const pills = [];
  if (locks.allowedLayouts?.length) pills.push(`layouts=${locks.allowedLayouts.join("|")}`);
  if (locks.forbiddenLayouts?.length) pills.push(`forbid=${locks.forbiddenLayouts.join(",")}`);
  for (const k of ["aesthetic", "surface", "density", "corners", "typography", "accent_mode"]) {
    if (locks[k]?.length) pills.push(`${k}=${locks[k].join("|")}`);
  }
  if (typeof locks.summary_strip === "boolean") pills.push(`kpi=${locks.summary_strip ? "on" : "off"}`);
  if (typeof locks.filter_bar === "boolean") pills.push(`filter=${locks.filter_bar ? "on" : "off"}`);
  for (const [k, v] of Object.entries(tokens || {})) {
    pills.push(`${k.replace(/^--ds-/, "")}=${v}`);
  }
  return pills;
}


// ---- Bring-your-own contracts -------------------------------------------------

const AXES = { aesthetic: AESTHETICS, surface: SURFACES, density: DENSITIES, corners: CORNERS, typography: TYPOGRAPHIES, accent_mode: ACCENT_MODES };
const CONTRACT_ID = /^[a-z][a-z0-9_-]{0,47}$/;

// Keep only lock values the schema knows. A typo in a lock would otherwise
// compile into an empty enum, which no grammar can satisfy.
function cleanLocks(locks = {}) {
  const out = {};
  for (const [axis, allowed] of Object.entries(AXES)) {
    if (locks[axis] == null) continue;
    const values = (Array.isArray(locks[axis]) ? locks[axis] : [locks[axis]]).filter((v) => allowed.includes(v));
    if (values.length) out[axis] = [...new Set(values)];
  }
  // Layout lists may name custom registry components, so any valid name passes.
  for (const k of ["allowedLayouts", "forbiddenLayouts", "preferredLayouts"]) {
    if (locks[k] == null) continue;
    const values = (Array.isArray(locks[k]) ? locks[k] : [locks[k]]).filter((v) => typeof v === "string" && v);
    if (values.length) out[k] = [...new Set(values)];
  }
  for (const k of ["summary_strip", "filter_bar"]) if (typeof locks[k] === "boolean") out[k] = locks[k];
  return out;
}

// Define a host design-system contract. Returns a compiled policy, the same
// shape compilePolicy() returns, ready for layoutSchema/prompt/tidy/heuristic.
// Pass it back to compilePolicy(contract, customText) to layer free text on top.
export function defineContract(config = {}) {
  const { id, label, directive = "", locks = {}, tokens = {} } = config;
  if (typeof id !== "string" || !CONTRACT_ID.test(id)) {
    throw new TypeError(`defineContract: id must match ${CONTRACT_ID} (got ${JSON.stringify(id)})`);
  }
  const clean = cleanLocks(locks), toks = sanitizeTokens(tokens);
  return {
    id,
    presetId: id,
    label: label || id,
    directive: String(directive || ""),
    locks: clean,
    tokens: toks,
    summary: summarizeLocks(clean, toks),
  };
}

// Stable cache key for a compiled policy: same rules → same key, whatever the
// key order or label. Everything that changes the schema or the prompt counts.
export function hashPolicy(policy) {
  const p = policy || compilePolicy("auto");
  return `pol_${hashString(stableStringify({ directive: p.directive || "", locks: p.locks || {}, tokens: p.tokens || {} }))}`;
}
