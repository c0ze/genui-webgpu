// The MiniUI + Design System spec: JSON schema (compiled by XGrammar), the
// system prompt with the style contract injected, post-model repair (tidy) and
// the instant rule-based spec (heuristic). Pure functions of the data
// description, the active style policy and an optional component registry.
//
// Two schema modes:
//   "positional" (default): field slots are the fixed ids f0…f15, whatever the
//      dataset's keys are. The schema depends only on the policy and the
//      registry, so the grammar compiles once per contract and is reused for
//      every dataset (no 8–12 s recompile, no grammar-compiler OOM). The model's
//      slot ids are mapped back to real keys by decodePositional().
//   "exact": every field slot is an enum of this dataset's own keys. This is
//      the v1/v2 format the fine-tuned checkpoints were trained on, so pass it
//      explicitly for those models. With no registry, its schema and prompt are
//      byte-identical to the original page's spec.js.
import {
  ACCENT_MODES,
  AESTHETICS,
  CORNERS,
  DEFAULT_DESIGN,
  DENSITIES,
  LAYOUTS,
  SURFACES,
  TYPOGRAPHIES,
  compilePolicy,
} from "./design-systems.js";

export const NONE = "none";
export const MAX_SLOTS = 16;
export const SLOT_IDS = Object.freeze(Array.from({ length: MAX_SLOTS }, (_, i) => `f${i}`));
export const SCHEMA_MODES = Object.freeze(["positional", "exact"]);
export { LAYOUTS, AESTHETICS as STYLES };

// A style contract whose layout locks leave nothing this dataset can use. A
// RangeError, so `instanceof RangeError` catches it too.
export class ContractError extends RangeError {
  constructor(message, details = {}) {
    super(message);
    this.name = "ContractError";
    Object.assign(this, details);
  }
}

// Marks a spec whose fields already hold real keys, so decoding twice is a no-op.
const DECODED = Symbol.for("miniui-gen.decoded");

function resolveMode(opts, fallback = "positional") {
  const mode = opts?.schemaMode ?? fallback;
  if (!SCHEMA_MODES.includes(mode)) throw new TypeError(`schemaMode must be "positional" or "exact" (got ${JSON.stringify(mode)})`);
  return mode;
}

// ---- which fields may fill which slot ----------------------------------------------

const isCategoryKind = (d) => d.kind === "short text" || d.kind === "boolean";
const FIELD_RULES = {
  primary: (d) => d.kind !== "image" && d.kind !== "link",
  secondary: (d) => d.kind !== "image" && d.kind !== "link",
  badge: isCategoryKind,
  image: (d) => d.kind === "image",
  date: (d) => d.kind === "date",
  metric_field: (d) => d.kind === "number",
  sort_by: (d) => d.kind !== "image" && d.kind !== "long text" && d.kind !== "link",
  group_by: isCategoryKind,
};
const OPTIONAL_FIELDS = ["secondary", "badge", "image", "date", "metric_field", "sort_by", "group_by"];
const KEY_FIELDS = ["primary", ...OPTIONAL_FIELDS];

// ---- layouts the schema offers ------------------------------------------------------

function dataLayouts(desc) {
  const hasImage = desc.some((d) => d.kind === "image");
  const hasDate = desc.some((d) => d.kind === "date");
  const hasCategory = desc.some((d) => isCategoryKind(d) && d.distinct >= 2 && d.distinct <= 8);
  return LAYOUTS.filter((l) => {
    if (l === "gallery" && !hasImage) return false;
    if (l === "timeline" && !hasDate) return false;
    if ((l === "kanban" || l === "tabs") && !hasCategory) return false;
    return true;
  });
}

// Built-in layouts (filtered by the data in "exact" mode, all of them in
// "positional" mode so the schema stays constant), plus custom registry
// components, narrowed by the policy's allowed/forbidden locks.
//   positional: every registered component (dataset-independent); `when` is
//               applied afterwards by tidy().
//   exact:      only components whose `when(desc, rows)` accepts this data.
export function layoutChoices(desc, policy = null, opts = {}) {
  const mode = resolveMode(opts, "exact");
  const registry = opts.registry || null;
  const builtins = mode === "positional" ? [...LAYOUTS] : dataLayouts(desc || []);
  const customs = registry
    ? (mode === "positional"
        ? (typeof registry.list === "function" ? registry.list() : [])
        : (typeof registry.availableFor === "function" ? registry.availableFor(desc || [], opts.rows) : [])
      ).filter((n) => !LAYOUTS.includes(n))
    : [];
  const eligible = [...builtins, ...customs];

  // Hard locks are hard: both apply, always. An empty result is an error, never
  // a silent fallback to layouts the contract did not allow.
  const locks = policy?.locks || {};
  const allowed = locks.allowedLayouts?.length ? locks.allowedLayouts : null;
  const forbidden = locks.forbiddenLayouts?.length ? locks.forbiddenLayouts : [];
  const layouts = eligible.filter((l) => (!allowed || allowed.includes(l)) && !forbidden.includes(l));
  if (!layouts.length) {
    const parts = [`eligible for this data: ${eligible.join(", ") || "none"}`];
    if (allowed) parts.push(`allowed: ${allowed.join(", ")}`);
    if (forbidden.length) parts.push(`forbidden: ${forbidden.join(", ")}`);
    throw new ContractError(
      `Style contract${policy?.id ? ` "${policy.id}"` : ""} leaves no eligible layouts for this dataset (${parts.join("; ")})`,
      { eligible, allowedLayouts: allowed ? [...allowed] : [], forbiddenLayouts: [...forbidden] },
    );
  }
  return layouts;
}

// ---- positional slots ↔ real keys ------------------------------------------------------

// desc[i].key ↔ "f" + i, for the first MAX_SLOTS fields (forModel() already caps
// the description at 16). slotDesc is the description as the model sees it.
export function encodePositional(desc) {
  const fields = (desc || []).slice(0, MAX_SLOTS);
  const pairs = fields.map((d, i) => [SLOT_IDS[i], d.key]);
  return {
    slotToKey: Object.fromEntries(pairs),
    keyToSlot: Object.fromEntries(pairs.map(([s, k]) => [k, s])),
    slotDesc: fields.map((d, i) => ({ ...d, key: SLOT_IDS[i], slot: SLOT_IDS[i], field: d.key })),
  };
}

// Make every key slot hold a field that exists and has the right kind: an
// unknown key or a kind mismatch (a text field in `image`) becomes "none", and
// `primary` falls back to the first readable field. Mutates and returns `out`.
function repairFields(out, desc) {
  const byKey = new Map(desc.map((d) => [d.key, d]));
  const fits = (field, key) => typeof key === "string" && byKey.has(key) && FIELD_RULES[field](byKey.get(key));
  if (!fits("primary", out.primary)) {
    out.primary = desc.find(FIELD_RULES.primary)?.key ?? desc[0]?.key ?? NONE;
  }
  for (const f of OPTIONAL_FIELDS) if (!fits(f, out[f])) out[f] = NONE;
  const cols = Array.isArray(out.columns) ? out.columns.filter((k) => typeof k === "string" && byKey.has(k)) : [];
  out.columns = [...new Set(cols)].slice(0, 6);
  if (!out.columns.length && byKey.has(out.primary)) out.columns = [out.primary];
  return out;
}

// Slot ids → real keys in primary, secondary, badge, image, date,
// metric_field, columns, sort_by and group_by, then repair: an out-of-range
// slot or a kind mismatch becomes "none" (primary falls back to a readable
// field; bad columns are dropped). A value that is already a real key and not
// a slot id is kept, so decoding is safe on mixed or legacy input.
export function decodePositional(spec, desc) {
  if (!spec || typeof spec !== "object") return spec;
  if (spec[DECODED]) return spec;
  const d = desc || [];
  const { slotToKey } = encodePositional(d);
  const realKeys = new Set(d.map((x) => x.key));
  // A slot id always decodes to its field, even a field literally named
  // "none"; only a literal "none" from the model means "no field".
  const map = (v) => {
    if (v == null) return NONE;
    if (typeof v !== "string") return undefined;
    if (Object.hasOwn(slotToKey, v)) return slotToKey[v];
    if (v === NONE) return NONE;
    return realKeys.has(v) ? v : undefined;
  };
  const out = { ...spec };
  for (const f of KEY_FIELDS) if (f in out) out[f] = map(out[f]);
  if (Array.isArray(out.columns)) out.columns = out.columns.map(map);
  repairFields(out, d);
  Object.defineProperty(out, DECODED, { value: true, enumerable: false });
  return out;
}

// Real keys → slot ids (the inverse of decodePositional): for turning stored
// or training specs into what a positional-mode model emits.
// `primary` and `columns` always name a field, so there "none" is the real key
// of a field called "none" when the data has one; in optional fields it means
// "no field".
export function toPositional(spec, desc) {
  const { keyToSlot } = encodePositional(desc);
  const map = (v, required) => {
    if (v == null) return NONE;
    if (v === NONE && !required) return NONE;
    return Object.hasOwn(keyToSlot, v) ? keyToSlot[v] : NONE;
  };
  const out = { ...spec };
  for (const f of KEY_FIELDS) if (f in out) out[f] = map(out[f], f === "primary");
  if (Array.isArray(out.columns)) out.columns = out.columns.map((v) => map(v, true)).filter((s) => s !== NONE);
  return out;
}

// ---- the spec's schema: MiniUI components + 6-axis design system + field slots ----

export function layoutSchema(desc, policy = null, opts = {}) {
  const mode = resolveMode(opts);
  const p = policy || compilePolicy("auto");
  const locks = p.locks || {};
  const d = desc || [];
  const pickEnum = (all, locked) => ({
    type: "string",
    enum: locked?.length ? locked.filter((x) => all.includes(x)) : all,
  });

  let primary, opt, columnItems;
  if (mode === "positional") {
    // Fixed slot ids: the schema never depends on the dataset's keys or kinds.
    primary = { type: "string", enum: [...SLOT_IDS] };
    opt = () => ({ type: "string", enum: [...SLOT_IDS, NONE] });
    columnItems = { type: "string", enum: [...SLOT_IDS] };
  } else {
    const keysOf = (pred) => d.filter(pred).map((x) => x.key);
    const primaryKeys = keysOf(FIELD_RULES.primary);
    primary = { type: "string", enum: primaryKeys.length ? primaryKeys : keysOf(() => true) };
    opt = (pred) => ({ type: "string", enum: [...keysOf(pred), NONE] });
    columnItems = { type: "string", enum: keysOf(() => true) };
  }

  // The positional schema offers layouts whatever the data, so it stays the
  // same for every dataset; still refuse a contract this dataset cannot meet.
  const layoutEnum = layoutChoices(d, p, { schemaMode: mode, registry: opts.registry, rows: opts.rows });
  if (mode === "positional" && d.length) layoutChoices(d, p, { schemaMode: "exact", registry: opts.registry, rows: opts.rows });

  const summaryProp =
    typeof locks.summary_strip === "boolean"
      ? { type: "boolean", enum: [locks.summary_strip] }
      : { type: "boolean" };
  const filterProp =
    typeof locks.filter_bar === "boolean"
      ? { type: "boolean", enum: [locks.filter_bar] }
      : { type: "boolean" };

  return {
    type: "object",
    properties: {
      layout: { type: "string", enum: layoutEnum },
      design: {
        type: "object",
        properties: {
          aesthetic: pickEnum(AESTHETICS, locks.aesthetic),
          surface: pickEnum(SURFACES, locks.surface),
          density: pickEnum(DENSITIES, locks.density),
          corners: pickEnum(CORNERS, locks.corners),
          typography: pickEnum(TYPOGRAPHIES, locks.typography),
          accent_mode: pickEnum(ACCENT_MODES, locks.accent_mode),
        },
        required: ["aesthetic", "surface", "density", "corners", "typography", "accent_mode"],
        additionalProperties: false,
      },
      summary_strip: summaryProp,
      filter_bar: filterProp,
      title: { type: "string", maxLength: 60 },
      primary,
      secondary: opt(FIELD_RULES.secondary),
      badge: opt(FIELD_RULES.badge),
      image: opt(FIELD_RULES.image),
      date: opt(FIELD_RULES.date),
      metric_field: opt(FIELD_RULES.metric_field),
      columns: { type: "array", items: columnItems, minItems: 1, maxItems: 6 },
      sort_by: opt(FIELD_RULES.sort_by),
      sort_desc: { type: "boolean" },
      group_by: opt(FIELD_RULES.group_by),
      reason: { type: "string", maxLength: 100 },
    },
    required: [
      "layout",
      "design",
      "summary_strip",
      "filter_bar",
      "title",
      "primary",
      "secondary",
      "badge",
      "image",
      "date",
      "metric_field",
      "columns",
      "sort_by",
      "sort_desc",
      "group_by",
      "reason",
    ],
    additionalProperties: false,
  };
}

// ---- the prompt ----------------------------------------------------------------------

export function prompt(desc, rows, hint, policy = null, opts = {}) {
  const mode = resolveMode(opts);
  const p = policy || compilePolicy("auto");
  const rowCount = typeof rows === "number" ? rows : rows.length;
  const shown = mode === "positional" ? (desc || []).slice(0, MAX_SLOTS) : desc || [];
  const role = (d) => (d.distinct === rowCount ? "unique per row" : d.distinct <= 5 ? "category" : "varies");
  const gaps = (d) => (d.filled < rowCount ? `, ${rowCount - d.filled} empty` : "");
  const label = (d, i) => (mode === "positional" ? `${SLOT_IDS[i]} (${String(d.key).replace(/\s+/g, " ").slice(0, 48)})` : d.key);
  const fields = shown.map((d, i) => `- ${label(d, i)}: ${d.kind}, ${role(d)}${gaps(d)}, e.g. "${d.sample}"`).join("\n");
  const has = (k) => shown.some((d) => d.kind === k);
  const hasCategory = shown.some((d) => isCategoryKind(d) && d.distinct >= 2 && d.distinct <= 8);

  const facts = [
    has("image") && "Has images: carousel, gallery, bento, or split_panel shine here.",
    has("long text") && "Has long text: accordion, split_panel, bento, or cards keep prose readable.",
    has("date") && !has("image") && "Has dated events: timeline fits chronological stories.",
    hasCategory && "Has categorical groups: tabs or kanban organize records cleanly.",
    shown.some((d) => /^(f|col|field)_?\d+$/i.test(d.key)) && "Field names are codes: judge each field by its example value.",
  ].filter(Boolean).join(" ");

  // Custom components this data qualifies for, minus any the contract rules
  // out. layoutChoices() also refuses a contract this data cannot meet.
  const registry = opts.registry || null;
  const rowList = Array.isArray(rows) ? rows : undefined;
  const allowed = new Set(layoutChoices(shown, p, { schemaMode: "exact", registry, rows: rowList }));
  let custom = "";
  if (registry && typeof registry.availableFor === "function") {
    const lines = registry.availableFor(shown, rowList)
      .filter((name) => allowed.has(name) && !LAYOUTS.includes(name))
      .map((name) => `- ${name}: ${registry.get(name).description} (custom)`);
    if (lines.length) custom = "\n" + lines.join("\n");
  }

  let system =
    "You are a MiniUI generative interface architect. Answer with the JSON UI spec only.\n" +
    "Components (layout):\n" +
    "- carousel: interactive slide showcase for visual items, posters, screenshots, or featured highlights\n" +
    "- accordion: expandable disclosure panels for detailed notes, FAQs, docs, or dense records\n" +
    "- tabs: category-segmented workspace panels (requires a good group_by category)\n" +
    "- split_panel: master-detail two-pane inspector for browsing rich records side by side\n" +
    "- kanban: grouped status/category board columns (requires a good group_by category)\n" +
    "- bento: asymmetric featured hero panel + secondary cards for curated highlights\n" +
    "- data_grid: sortable quantitative grid with inline metric bars for numeric/benchmark comparisons\n" +
    "- timeline: chronological vertical track for releases, logs, or dated milestones\n" +
    "- gallery / cards: classic visual grid or card stack." +
    custom + "\n" +
    "Companion chrome: summary_strip = KPI stat strip above view; filter_bar = interactive search + facet pills; " +
    "metric_field = key numeric field rendered as an inline proportional bar, or none.\n" +
    "Design system (6 independent axes in `design`): choose aesthetic, surface, density, corners, typography, and accent_mode " +
    "to fit the subject AND strictly obey any style contract below.\n" +
    "Field rules: primary = human-readable title/name (never an id); badge & group_by = low-cardinality category or none (never unique per row); " +
    "columns = 3-6 most useful fields, primary first; sort_by = ranking field or none; title = 2-5 words; reason = brief justification.";

  if (mode === "positional") {
    const last = SLOT_IDS[Math.max(0, shown.length - 1)];
    system +=
      `\nFields are numbered slots (f0…${last}); the real field name is shown in parentheses. ` +
      "Answer primary, secondary, badge, image, date, metric_field, columns, sort_by and group_by with slot ids " +
      `(f0, f1, …) only, never field names, and only slots listed in the request; use none for an empty optional slot. ` +
      "image must be an image slot, date a date slot, metric_field a number slot.";
  }

  if (p.directive) {
    system += `\n\n=== MANDATORY STYLE & COMPONENT CONTRACT ===\n${p.directive}\nYou MUST follow every rule above.`;
  }

  return [
    { role: "system", content: system },
    {
      role: "user",
      content:
        `${rowCount} rows. Fields:\n${fields}` +
        (facts ? `\n${facts}` : "") +
        (hint ? `\nThe viewer asks: ${hint}` : ""),
    },
  ];
}

// ---- post-model repair ------------------------------------------------------------------

// Normalize & enforce post-model invariants (works for MiniUI specs and legacy
// v1 specs). Pass { schemaMode: "positional" } to decode slot ids first; with
// no schemaMode the spec is taken to hold real keys (heuristic output, exact
// mode, stored specs). Pass { registry } so custom layouts survive.
export function tidy(spec, desc, rows, policy = null, opts = {}) {
  const p = policy || compilePolicy("auto");
  const locks = p.locks || {};
  const d = desc || [];
  const rowList = Array.isArray(rows) ? rows : Array.from({ length: rows || 0 });
  const unique = new Set(d.filter((x) => x.distinct === rowList.length).map((x) => x.key));
  const decoded = opts.schemaMode === "positional" ? decodePositional(spec || {}, d) : spec || {};
  const out = { ...decoded };

  // Upgrade legacy v1 { style: "terminal" } shape if encountered
  if (!out.design) {
    const legacyMap = {
      paper: { ...DEFAULT_DESIGN },
      terminal: { aesthetic: "cyber_terminal", surface: "recessed", density: "compact", corners: "sharp", typography: "technical_mono", accent_mode: "outline_signal" },
      workbench: { aesthetic: "retro_workbench", surface: "hard_shadow", density: "compact", corners: "sharp", typography: "technical_mono", accent_mode: "solid_chrome" },
      editorial: { aesthetic: "editorial_magazine", surface: "flat", density: "spacious", corners: "sharp", typography: "editorial_serif", accent_mode: "outline_signal" },
    };
    out.design = legacyMap[out.style] || { ...DEFAULT_DESIGN };
  }
  out.design = { ...DEFAULT_DESIGN, ...out.design };
  const axes = { aesthetic: AESTHETICS, surface: SURFACES, density: DENSITIES, corners: CORNERS, typography: TYPOGRAPHIES, accent_mode: ACCENT_MODES };
  for (const [k, all] of Object.entries(axes)) if (!all.includes(out.design[k])) out.design[k] = DEFAULT_DESIGN[k];

  // Re-apply hard policy locks defensively
  for (const k of Object.keys(axes)) {
    if (locks[k]?.length && !locks[k].includes(out.design[k])) out.design[k] = locks[k][0];
  }
  if (typeof locks.summary_strip === "boolean") out.summary_strip = locks.summary_strip;
  if (typeof locks.filter_bar === "boolean") out.filter_bar = locks.filter_bar;

  // Every key slot names a real field of the right kind.
  repairFields(out, d);

  // The data decides which layouts fit (a positional schema offers all of them,
  // and every custom component): fall back to what the rules would pick.
  const allowed = layoutChoices(d, p, { schemaMode: "exact", registry: opts.registry, rows: Array.isArray(rows) ? rows : undefined });
  if (!allowed.includes(out.layout)) {
    out.layout = opts._fallback ? allowed[0] : heuristic(d, rowList, p, { ...opts, schemaMode: undefined, _fallback: true }).layout;
    if (!allowed.includes(out.layout)) out.layout = allowed[0];
  }

  if (unique.has(out.group_by)) out.group_by = NONE;
  if (unique.has(out.badge)) out.badge = NONE;

  // Tabs and kanban need a valid group_by category; auto-pick best category if missing
  if ((out.layout === "tabs" || out.layout === "kanban") && out.group_by === NONE) {
    const cat = d.find((x) => isCategoryKind(x) && x.distinct >= 2 && x.distinct <= 8 && !unique.has(x.key));
    if (cat) out.group_by = cat.key;
    else {
      // Another layout the contract allows; if there is none, keep this one
      // (it renders as a single group) rather than break the contract.
      const other = allowed.find((l) => l !== "tabs" && l !== "kanban");
      if (other) out.layout = other;
    }
  }

  if (typeof out.title !== "string") out.title = "Interactive View";
  if (typeof out.sort_desc !== "boolean") out.sort_desc = false;
  if (typeof out.summary_strip !== "boolean") out.summary_strip = false;
  if (typeof out.filter_bar !== "boolean") out.filter_bar = rowList.length >= 6;
  return out;
}

// Model output → render-ready spec in one call. Unlike tidy(), schemaMode
// defaults to "positional" here, matching layoutSchema() and prompt().
export function finalizeSpec(raw, desc, rows, policy = null, opts = {}) {
  return tidy(raw, desc, rows, policy, { ...opts, schemaMode: resolveMode(opts) });
}

// ---- Instant deterministic heuristic (runs before/without a WebGPU model) ----
export function heuristic(desc, rows, policy = null, opts = {}) {
  const p = policy || compilePolicy("auto");
  const locks = p.locks || {};
  const rowCount = typeof rows === "number" ? rows : rows.length;
  const by = (k) => desc.find((d) => d.kind === k)?.key ?? NONE;
  const shortText = desc.filter((d) => d.kind === "short text");
  const primary =
    shortText.find((d) => /title|name|summary|question|headline|msg|script/i.test(d.key))?.key ??
    shortText[0]?.key ??
    desc[0]?.key ??
    NONE;
  const nums = desc.filter((d) => d.kind === "number");
  const bools = desc.filter((d) => d.kind === "boolean");
  const category = desc.find(
    (d) =>
      isCategoryKind(d) &&
      d.key !== primary &&
      d.distinct >= 2 &&
      d.distinct <= 6 &&
      d.distinct < rowCount &&
      !/(^|\.)id$/i.test(d.key),
  );
  const badge = category?.key ?? NONE;
  const metric =
    nums.find((d) => !/(^|\.)(id|year|founded|age|episode)$/i.test(d.key))?.key ??
    nums[0]?.key ??
    NONE;

  const allowed = layoutChoices(desc, p, { schemaMode: "exact", registry: opts.registry, rows: Array.isArray(rows) ? rows : undefined });
  const pick = (...prefs) => prefs.find((l) => allowed.includes(l)) || allowed[0];

  let layout;
  let group_by = NONE;
  if (locks.preferredLayouts?.length && allowed.some((l) => locks.preferredLayouts.includes(l))) {
    layout = pick(...locks.preferredLayouts);
  } else if (by("image") !== NONE) {
    layout = pick("carousel", "gallery", "bento", "split_panel");
  } else if (by("long text") !== NONE) {
    layout = rowCount >= 5 ? pick("accordion", "split_panel", "bento", "cards") : pick("split_panel", "accordion", "bento", "cards");
  } else if (nums.length + bools.length >= 3) {
    layout = pick("data_grid", "split_panel", "cards");
  } else if (category && /status|stage|state|priority|severity|game|column/i.test(category.key)) {
    layout = pick("kanban", "tabs", "split_panel");
    group_by = category.key;
  } else if (by("date") !== NONE) {
    layout = pick("timeline", "accordion", "data_grid");
  } else if (category) {
    layout = pick("tabs", "accordion", "split_panel");
    group_by = category.key;
  } else {
    layout = pick("split_panel", "bento", "cards");
  }

  if ((layout === "tabs" || layout === "kanban") && group_by === NONE && category) {
    group_by = category.key;
  }

  const design = {
    aesthetic: locks.aesthetic?.[0] || DEFAULT_DESIGN.aesthetic,
    surface: locks.surface?.[0] || DEFAULT_DESIGN.surface,
    density: locks.density?.[0] || DEFAULT_DESIGN.density,
    corners: locks.corners?.[0] || DEFAULT_DESIGN.corners,
    typography: locks.typography?.[0] || DEFAULT_DESIGN.typography,
    accent_mode: locks.accent_mode?.[0] || DEFAULT_DESIGN.accent_mode,
  };

  return tidy(
    {
      layout,
      design,
      summary_strip: typeof locks.summary_strip === "boolean" ? locks.summary_strip : nums.length >= 1 || rowCount >= 5,
      filter_bar: typeof locks.filter_bar === "boolean" ? locks.filter_bar : rowCount >= 5,
      title: "Interactive View",
      primary,
      secondary: by("long text"),
      badge,
      image: by("image"),
      date: by("date"),
      metric_field: metric,
      columns: desc.filter((d) => d.kind !== "image" && d.kind !== "long text").slice(0, 6).map((d) => d.key),
      sort_by: layout === "timeline" && by("date") !== NONE ? by("date") : NONE,
      sort_desc: false,
      group_by,
      reason: "instant MiniUI rules (replaced when model answers)",
    },
    desc,
    Array.isArray(rows) ? rows : Array.from({ length: rowCount }),
    p,
    { registry: opts.registry, _fallback: true },
  );
}
