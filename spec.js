// The spec's schema, the prompt and the rules' spec: pure functions of the
// data's description, shared by the page (app.js) and the training tools
// (train/), so the fine-tune sees exactly the prompt and schema the page sends.
import { LAYOUTS, NONE, STYLES } from "./render.js";

// ---- the spec's schema: our layouts and styles, the data's keys by kind ------

// Each slot offers only the fields of a fitting kind, and a layout is offered
// only when the data has what it needs, so the grammar itself rules out a
// gallery without images or a badge that is a paragraph.
export function layoutSchema(desc) {
  const keysOf = (pred) => desc.filter(pred).map((d) => d.key);
  const opt = (pred) => ({ type: "string", enum: [...keysOf(pred), NONE] });
  const images = keysOf((d) => d.kind === "image"), dates = keysOf((d) => d.kind === "date");
  const layouts = LAYOUTS.filter((l) => (l !== "gallery" || images.length) && (l !== "timeline" || dates.length));
  return {
    type: "object",
    properties: {
      layout: { type: "string", enum: layouts },
      style: { type: "string", enum: STYLES },
      title: { type: "string", maxLength: 60 },
      primary: { type: "string", enum: keysOf((d) => d.kind !== "image" && d.kind !== "link") },
      secondary: opt((d) => d.kind !== "image" && d.kind !== "link"),
      badge: opt((d) => d.kind === "short text" || d.kind === "boolean"),
      // (links fill columns only: they are no title, badge or body)
      image: opt((d) => d.kind === "image"),
      date: opt((d) => d.kind === "date"),
      columns: { type: "array", items: { type: "string", enum: keysOf(() => true) }, minItems: 1, maxItems: 6 },
      sort_by: opt((d) => d.kind !== "image" && d.kind !== "long text" && d.kind !== "link"),
      sort_desc: { type: "boolean" },
      group_by: opt((d) => d.kind === "short text" || d.kind === "boolean"),
      reason: { type: "string", maxLength: 90 },
    },
    required: ["layout", "style", "title", "primary", "secondary", "badge", "image", "date",
               "columns", "sort_by", "sort_desc", "group_by", "reason"],
    additionalProperties: false,
  };
}

export function prompt(desc, rows, hint) {
  const role = (d) => d.distinct === rows.length ? "unique per row" : d.distinct <= 4 ? "category" : "varies";
  const gaps = (d) => (d.filled < rows.length ? `, ${rows.length - d.filled} empty` : "");
  const fields = desc.map((d) => `- ${d.key}: ${d.kind}, ${role(d)}${gaps(d)}, e.g. "${d.sample}"`).join("\n");
  const has = (k) => desc.some((d) => d.kind === k);
  const facts = [
    has("image") && "There is an image field: use gallery.",
    has("long text") && "There is a long text field: use cards, with it as secondary.",
    has("date") && !has("image") && "Rows are dated events: timeline fits if order in time matters.",
    desc.some((d) => /^(f|col|field)_?\d+$/i.test(d.key)) && "Field names are codes: judge each field by its example value.",
  ].filter(Boolean).join(" ");
  return [
    { role: "system", content:
      "You decide how a screen shows a dataset. Answer with the layout spec only.\n" +
      "Layouts: gallery = items with an image; cards = items with a long text body; " +
      "timeline = dated events; table = only numeric or yes/no measurements compared row by row; " +
      "list = short items with one main line.\n" +
      "Styles: paper = calm default; terminal = logs, metrics, technical data; " +
      "workbench = retro computing, games, old software; editorial = films, books, people, long reading.\n" +
      "primary: the field a person reads first (a title or name, not an id). " +
      "badge: a category field, or none. columns: fields worth showing, most important first. " +
      "group_by: a category field, or none; never a unique-per-row field. " +
      "sort_by: the field a person would rank by, or none. title: a short heading naming what the rows are. " +
      "reason: a few words." },
    { role: "user", content:
      `${rows.length} rows. Fields:\n${fields}` + (facts ? `\n${facts}` : "") + (hint ? `\nThe viewer asks: ${hint}` : "") },
  ];
}

// Slots the schema cannot police: a unique-per-row field is no group or badge.
export function tidy(spec, desc, rows) {
  const unique = new Set(desc.filter((d) => d.distinct === rows.length).map((d) => d.key));
  if (unique.has(spec.group_by)) spec.group_by = NONE;
  if (unique.has(spec.badge)) spec.badge = NONE;
  return spec;
}

// ---- the same choice by rules, shown while the model loads -----------------

export function heuristic(desc, rows) {
  const by = (k) => desc.find((d) => d.kind === k)?.key ?? NONE;
  const shortText = desc.filter((d) => d.kind === "short text");
  const primary = shortText.find((d) => /title|name|summary|msg/i.test(d.key))?.key ?? shortText[0]?.key ?? desc[0].key;
  const nums = desc.filter((d) => d.kind === "number" || d.kind === "boolean").length;
  const layout = by("image") !== NONE ? "gallery" : by("long text") !== NONE ? "cards"
    : nums >= 3 ? "table" : by("date") !== NONE ? "timeline" : "list";
  const badge = desc.find((d) => d.kind === "short text" && d.key !== primary && d.distinct < rows && !/(^|\.)id$/i.test(d.key))?.key ?? NONE;
  return {
    layout, style: "paper", title: "Data", primary, secondary: by("long text"), badge, image: by("image"), date: by("date"),
    columns: desc.filter((d) => d.kind !== "image" && d.kind !== "long text").slice(0, 6).map((d) => d.key),
    sort_by: NONE, sort_desc: false, group_by: NONE,
    reason: "rules: image → gallery, long text → cards, 3+ numbers → table, date → timeline, else list",
  };
}
