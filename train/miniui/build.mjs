// Builds MiniUI + 6-axis Design System + Style Contract training & eval prompts
// using the page's own data.js, design-systems.js, and spec.js.
//
//   node train/miniui/build.mjs [--train 1200] [--eval-synth 60] [--seed 11]
//   → train/miniui/data/prompts.jsonl
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { prepare } from "../../data.js";
import { STYLE_CONTRACTS, compilePolicy } from "../../design-systems.js";
import { layoutSchema, prompt } from "../../spec.js";
import { BROKEN, SAMPLES } from "../../samples.js";
import { EVAL_DOMAINS } from "../domains.mjs";
import { DOMAINS, makeDataset, makeHint, rng } from "../synth.mjs";

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const TRAIN = arg("train", 1200);
const EVAL_SYNTH = arg("eval-synth", 60);
const SEED = arg("seed", 11);

const here = new URL(".", import.meta.url).pathname;
const fixturesDir = new URL("../fixtures/", import.meta.url).pathname;

const PRESET_IDS = Object.keys(STYLE_CONTRACTS).filter((k) => k !== "auto");

const CUSTOM_POLICIES = [
  "Enforce Swiss brutalist panels: sharp 0px corners, 2px borders, hard shadow, monospace labels, uppercase headers. Always show KPI summary_strip and filter_bar. Never use carousel.",
  "Enforce spatial frosted glass studio: glass surface, rounded corners, spacious density, gradient glow accents. Always include summary_strip. Must use carousel, bento, or split_panel.",
  "Enforce editorial print broadsheet: editorial serif typography, flat hairline borders, sharp corners, spacious rhythm. Never use kanban or carousel.",
  "Enforce high-density operations terminal: cyber terminal aesthetic, recessed surface, compact density, monospace font, outline signal badges. Always include filter_bar and summary_strip.",
  "Enforce tactile soft workspace: elevated surface, rounded corners, comfortable density, grotesk font, subtle tint accents. Always include filter_bar; prefer tabs, accordion, or split_panel.",
  "Enforce compact utility inspector: sharp corners, bordered surface, compact density, technical mono, accent: #0ea5e9, zebra rows. Must use data_grid or split_panel.",
  "Enforce magazine showcase: display contrast typography, flat surface, sharp corners, spacious density, no filter_bar. Prefer bento, accordion, or timeline.",
];

const MINIUI_HINTS = [
  "show as a carousel",
  "make it an accordion so I can expand each item",
  "use a split panel master-detail inspector",
  "organize as a bento grid spotlight",
  "show as a sortable data grid with KPI summary",
  "tabbed workspace by category",
  "kanban board by status or category",
  "compact view with filter bar enabled",
];

function samplePolicy(r) {
  const roll = r.next();
  if (roll < 0.42) return compilePolicy("auto");
  if (roll < 0.80) return compilePolicy(r.pick(PRESET_IDS));
  return compilePolicy("auto", r.pick(CUSTOM_POLICIES));
}

function makeMiniUiHint(r, ds, desc) {
  if (r.bool(0.35)) {
    const hasCat = desc.some((d) => (d.kind === "short text" || d.kind === "boolean") && d.distinct >= 2 && d.distinct <= 8);
    const candidates = MINIUI_HINTS.filter((h) => (hasCat ? true : !/tabbed|kanban/i.test(h)));
    return r.pick(candidates);
  }
  return makeHint(r, ds, desc);
}

const out = [];
const record = (id, split, source, input, hint, policy, extra = {}) => {
  const { rows, desc } = prepare(structuredClone(input));
  if (!rows.length || desc.length < 2) return null;
  const rec = {
    id,
    split,
    source,
    hint: hint || null,
    policy_id: policy.id,
    policy_locks: policy.locks,
    messages: prompt(desc, rows, hint, policy),
    schema: layoutSchema(desc, policy),
    unique: desc.filter((d) => d.distinct === rows.length).map((d) => d.key),
    ...extra,
  };
  out.push(rec);
  return rec;
};

// ---- Eval: real datasets (auto + style contracts + hints) -------------------
const REAL_CASES = {
  "Reliquary search": [
    { hint: null, policy: compilePolicy("auto") },
    { hint: "best matches first, split panel inspector", policy: compilePolicy("editorial_broadsheet") },
  ],
  "Amiga test matrix": [
    { hint: null, policy: compilePolicy("auto") },
    { hint: "worst runs first", policy: compilePolicy("workbench_retro") },
  ],
  "Beta bug reports": [
    { hint: null, policy: compilePolicy("auto") },
    { hint: "kanban by game", policy: compilePolicy("swiss_brutalist") },
  ],
  "Release history": [
    { hint: "newest first", policy: compilePolicy("mission_control") },
  ],
  "Architecture FAQ": [
    { hint: null, policy: compilePolicy("auto") },
    { hint: "accordion grouped by category", policy: compilePolicy("auto", CUSTOM_POLICIES[0]) },
  ],
  "Sprint issue board": [
    { hint: null, policy: compilePolicy("auto") },
    { hint: "kanban by status", policy: compilePolicy("tactile_workspace") },
  ],
  "studio-ghibli-films": [
    { hint: "carousel of posters, highest rated first", policy: compilePolicy("spatial_glass") },
  ],
  "rick-and-morty-characters": [
    { hint: "tabbed by species", policy: compilePolicy("auto") },
  ],
  "weather-hourly-open-meteo": [
    { hint: "when will it rain?", policy: compilePolicy("mission_control") },
  ],
};

const real = { ...SAMPLES, ...BROKEN };
for (const f of readdirSync(fixturesDir).sort()) {
  real[f.replace(/\.json$/, "")] = JSON.parse(readFileSync(fixturesDir + f, "utf8"));
}
const evalR = rng(SEED * 997);
for (const [name, input] of Object.entries(real)) {
  const slug = name.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase();
  const cases = REAL_CASES[name] || [{ hint: null, policy: samplePolicy(evalR) }];
  cases.forEach((c, i) => record(`real-${slug}-${i}`, "eval", name, input, c.hint, c.policy));
}

// ---- Synthetic domains (held-out eval vs train) -----------------------------
const evalDomains = DOMAINS.filter((d) => EVAL_DOMAINS.has(d.name));
const trainDomains = DOMAINS.filter((d) => !EVAL_DOMAINS.has(d.name));

function synth(split, domains, count, seed0) {
  let made = 0;
  let seed = seed0;
  while (made < count) {
    const domain = domains[seed % domains.length];
    const r = rng(seed * 7919 + 3);
    const ds = makeDataset(seed, domain);
    let prepared;
    try { prepared = prepare(structuredClone(ds.input)); }
    catch { seed++; continue; }

    const policy = samplePolicy(r);
    const hint = r.bool(0.55) ? makeMiniUiHint(r, ds, prepared.desc) : null;
    if (record(`${split}-${seed}`, split, domain.name, ds.input, hint, policy, { notes: ds.notes })) {
      made++;
    }
    seed++;
  }
}

synth("eval", evalDomains, EVAL_SYNTH, SEED * 100000);
synth("train", trainDomains, TRAIN, SEED * 1000000);

mkdirSync(here + "data", { recursive: true });
writeFileSync(here + "data/prompts.jsonl", out.map((x) => JSON.stringify(x)).join("\n") + "\n");
const by = (k) => out.reduce((m, x) => ((m[x[k]] = (m[x[k]] || 0) + 1), m), {});
console.log("splits:", by("split"), "policies:", by("policy_id"), "hinted:", out.filter((x) => x.hint).length);
