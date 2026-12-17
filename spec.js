// The MiniUI + Design System spec schema, system-prompt contract injection,
// and instant heuristic rules: pure functions of the data description + active
// style policy, shared by the page (app.js) and training tools (train/).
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
export { LAYOUTS, AESTHETICS as STYLES };

function allowedLayoutsFor(desc, policy) {
  const hasImage = desc.some((d) => d.kind === "image");
  const hasDate = desc.some((d) => d.kind === "date");
  const hasCategory = desc.some((d) => (d.kind === "short text" || d.kind === "boolean") && d.distinct >= 2 && d.distinct <= 8);

  let layouts = LAYOUTS.filter((l) => {
    if (l === "gallery" && !hasImage) return false;
    if (l === "timeline" && !hasDate) return false;
    if ((l === "kanban" || l === "tabs") && !hasCategory) return false;
    return true;
  });

  const locks = policy?.locks || {};
  if (locks.allowedLayouts?.length) {
    const narrowed = layouts.filter((l) => locks.allowedLayouts.includes(l));
    if (narrowed.length) layouts = narrowed;
  }
  if (locks.forbiddenLayouts?.length) {
    const filtered = layouts.filter((l) => !locks.forbiddenLayouts.includes(l));
    if (filtered.length) layouts = filtered;
  }
  return layouts.length ? layouts : ["cards"];
}

// ---- the spec's schema: MiniUI components + 6-axis design system + data keys ----
export function layoutSchema(desc, policy = null) {
  const p = policy || compilePolicy("auto");
  const locks = p.locks || {};
  const keysOf = (pred) => desc.filter(pred).map((d) => d.key);
  const opt = (pred) => ({ type: "string", enum: [...keysOf(pred), NONE] });
  const pickEnum = (all, locked) => ({
    type: "string",
    enum: locked?.length ? locked.filter((x) => all.includes(x)) : all,
  });

  const primaryKeys = keysOf((d) => d.kind !== "image" && d.kind !== "link");
  const fallbackPrimary = primaryKeys.length ? primaryKeys : keysOf(() => true);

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
      layout: { type: "string", enum: allowedLayoutsFor(desc, p) },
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
      primary: { type: "string", enum: fallbackPrimary },
      secondary: opt((d) => d.kind !== "image" && d.kind !== "link"),
      badge: opt((d) => d.kind === "short text" || d.kind === "boolean"),
      image: opt((d) => d.kind === "image"),
      date: opt((d) => d.kind === "date"),
      metric_field: opt((d) => d.kind === "number"),
      columns: { type: "array", items: { type: "string", enum: keysOf(() => true) }, minItems: 1, maxItems: 6 },
      sort_by: opt((d) => d.kind !== "image" && d.kind !== "long text" && d.kind !== "link"),
      sort_desc: { type: "boolean" },
      group_by: opt((d) => d.kind === "short text" || d.kind === "boolean"),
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

export function prompt(desc, rows, hint, policy = null) {
  const p = policy || compilePolicy("auto");
  const role = (d) => (d.distinct === rows.length ? "unique per row" : d.distinct <= 5 ? "category" : "varies");
  const gaps = (d) => (d.filled < rows.length ? `, ${rows.length - d.filled} empty` : "");
  const fields = desc.map((d) => `- ${d.key}: ${d.kind}, ${role(d)}${gaps(d)}, e.g. "${d.sample}"`).join("\n");
  const has = (k) => desc.some((d) => d.kind === k);
  const hasCategory = desc.some((d) => (d.kind === "short text" || d.kind === "boolean") && d.distinct >= 2 && d.distinct <= 8);

  const facts = [
    has("image") && "Has images: carousel, gallery, bento, or split_panel shine here.",
    has("long text") && "Has long text: accordion, split_panel, bento, or cards keep prose readable.",
    has("date") && !has("image") && "Has dated events: timeline fits chronological stories.",
    hasCategory && "Has categorical groups: tabs or kanban organize records cleanly.",
    desc.some((d) => /^(f|col|field)_?\d+$/i.test(d.key)) && "Field names are codes: judge each field by its example value.",
  ].filter(Boolean).join(" ");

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
    "- gallery / cards: classic visual grid or card stack.\n" +
    "Companion chrome: summary_strip = KPI stat strip above view; filter_bar = interactive search + facet pills; " +
    "metric_field = key numeric field rendered as an inline proportional bar, or none.\n" +
    "Design system (6 independent axes in `design`): choose aesthetic, surface, density, corners, typography, and accent_mode " +
    "to fit the subject AND strictly obey any style contract below.\n" +
    "Field rules: primary = human-readable title/name (never an id); badge & group_by = low-cardinality category or none (never unique per row); " +
    "columns = 3-6 most useful fields, primary first; sort_by = ranking field or none; title = 2-5 words; reason = brief justification.";

  if (p.directive) {
    system += `\n\n=== MANDATORY STYLE & COMPONENT CONTRACT ===\n${p.directive}\nYou MUST follow every rule above.`;
  }

  return [
    { role: "system", content: system },
    {
      role: "user",
      content:
        `${rows.length} rows. Fields:\n${fields}` +
        (facts ? `\n${facts}` : "") +
        (hint ? `\nThe viewer asks: ${hint}` : ""),
    },
  ];
}

// Normalize & enforce post-model invariants (works for both new MiniUI specs
// and legacy v1 specs if any external caller passes one).
export function tidy(spec, desc, rows, policy = null) {
  const p = policy || compilePolicy("auto");
  const locks = p.locks || {};
  const unique = new Set(desc.filter((d) => d.distinct === rows.length).map((d) => d.key));
  const out = { ...spec };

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

  // Re-apply hard policy locks defensively
  for (const k of ["aesthetic", "surface", "density", "corners", "typography", "accent_mode"]) {
    if (locks[k]?.length && !locks[k].includes(out.design[k])) out.design[k] = locks[k][0];
  }
  if (typeof locks.summary_strip === "boolean") out.summary_strip = locks.summary_strip;
  if (typeof locks.filter_bar === "boolean") out.filter_bar = locks.filter_bar;

  const allowed = allowedLayoutsFor(desc, p);
  if (!allowed.includes(out.layout)) out.layout = allowed[0];

  if (unique.has(out.group_by)) out.group_by = NONE;
  if (unique.has(out.badge)) out.badge = NONE;

  // Tabs and kanban need a valid group_by category; auto-pick best category if missing
  if ((out.layout === "tabs" || out.layout === "kanban") && out.group_by === NONE) {
    const cat = desc.find(
      (d) => (d.kind === "short text" || d.kind === "boolean") && d.distinct >= 2 && d.distinct <= 8 && !unique.has(d.key),
    );
    if (cat) out.group_by = cat.key;
    else out.layout = allowed.find((l) => l !== "tabs" && l !== "kanban") || "cards";
  }

  // Deduplicate columns
  if (Array.isArray(out.columns)) {
    out.columns = [...new Set(out.columns)].slice(0, 6);
  }
  if (!out.metric_field) out.metric_field = NONE;
  if (typeof out.summary_strip !== "boolean") out.summary_strip = false;
  if (typeof out.filter_bar !== "boolean") out.filter_bar = rows.length >= 6;
  return out;
}

// ---- Instant deterministic heuristic (runs before/without a WebGPU model) ----
export function heuristic(desc, rows, policy = null) {
  const p = policy || compilePolicy("auto");
  const locks = p.locks || {};
  const rowCount = typeof rows === "number" ? rows : rows.length;
  const by = (k) => desc.find((d) => d.kind === k)?.key ?? NONE;
  const shortText = desc.filter((d) => d.kind === "short text");
  const primary =
    shortText.find((d) => /title|name|summary|question|headline|msg|script/i.test(d.key))?.key ??
    shortText[0]?.key ??
    desc[0].key;
  const nums = desc.filter((d) => d.kind === "number");
  const bools = desc.filter((d) => d.kind === "boolean");
  const category = desc.find(
    (d) =>
      (d.kind === "short text" || d.kind === "boolean") &&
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

  const allowed = allowedLayoutsFor(desc, p);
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
  );
}
