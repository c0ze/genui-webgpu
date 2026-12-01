// Builds the prompts of the training and eval sets with the page's own code:
// data.js prepare() cleans each dataset, spec.js prompt() and layoutSchema()
// make exactly the messages and schema the page sends.
//
//   node train/build.mjs [--train 2200] [--seed 7]   → train/data/prompts.jsonl
//
// Split: eval holds every real dataset (the page's samples, broken samples and
// the eight public APIs, saved in train/fixtures) with and without hints, and
// the eval-only synthetic domains; train holds the other domains only, so the
// eval measures shapes the fine-tune never saw.
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { prepare } from "../data.js";
import { layoutSchema, prompt } from "../spec.js";
import { BROKEN, SAMPLES } from "../samples.js";
import { EVAL_DOMAINS } from "./domains.mjs";
import { DOMAINS, makeDataset, makeHint, rng } from "./synth.mjs";

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? Number(process.argv[i + 1]) : dflt; };
const TRAIN = arg("train", 2200), SEED = arg("seed", 7), EVAL_SYNTH = arg("eval-synth", 60);
const here = new URL(".", import.meta.url).pathname;

const out = [];
const add = (rec) => { out.push(rec); return rec; };
const record = (id, split, source, input, hint, extra = {}) => {
  const { rows, desc } = prepare(structuredClone(input));
  if (!rows.length || desc.length < 2) return null;
  return add({ id, split, source, hint: hint || null, messages: prompt(desc, rows, hint), schema: layoutSchema(desc),
               unique: desc.filter((d) => d.distinct === rows.length).map((d) => d.key), ...extra });
};

// ---- eval: the real datasets -----------------------------------------------------
const REAL_HINTS = {
  "Reliquary search": ["best matches first", "group by room"],
  "Amiga test matrix": ["worst runs first", "group by machine, make it look like an Amiga"],
  "Beta bug reports": ["group by game", "only open bugs on top, high severity first"],
  "Release history": ["newest first", "as a table"],
  "Broken: loose JSON (comments, quotes, commas)": ["oldest first"],
  "Broken: CSV with text numbers": ["biggest cities first"],
  "Broken: JSON lines log": ["errors first, terminal style"],
  "Broken: cryptic keys": ["best rated first", "group by director"],
  "Broken: ragged rows, HTML, nulls": ["failures first"],
  "star-wars-people-swapi": ["tallest first, make it look like an old Amiga"],
  "star-wars-films-swapi-tech": ["in release order"],
  "studio-ghibli-films": ["highest rated first", "show the posters"],
  "rick-and-morty-characters": ["group by species"],
  "tv-shows-tvmaze": ["best rated first", "group by language"],
  "books-dune-open-library": ["oldest first"],
  "pok-mon-pokeapi": ["retro style"],
  "weather-hourly-open-meteo": ["when will it rain?", "hottest hours first"],
};
const real = { ...SAMPLES, ...BROKEN };
for (const f of readdirSync(here + "fixtures").sort()) real[f.replace(/\.json$/, "")] = JSON.parse(readFileSync(here + "fixtures/" + f, "utf8"));
for (const [name, input] of Object.entries(real)) {
  const slug = name.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase();
  record(`real-${slug}`, "eval", name, input, null);
  (REAL_HINTS[name] || []).forEach((h, i) => record(`real-${slug}-h${i}`, "eval", name, input, h));
}

// ---- synthetic: held-out domains for eval, the rest for training -----------------
const evalDomains = DOMAINS.filter((d) => EVAL_DOMAINS.has(d.name)), trainDomains = DOMAINS.filter((d) => !EVAL_DOMAINS.has(d.name));
function synth(split, domains, count, seed0) {
  let made = 0, seed = seed0;
  while (made < count) {
    const domain = domains[seed % domains.length];
    const r = rng(seed * 7919 + 1);
    const ds = makeDataset(seed, domain);
    let prepared;
    try { prepared = prepare(structuredClone(ds.input)); } catch { seed++; continue; }
    const hints = [];
    const roll = r.next();
    if (roll < 0.35) hints.push(null);
    else if (roll < 0.8) hints.push(makeHint(r, ds, prepared.desc));
    else hints.push(null, makeHint(r, ds, prepared.desc));   // the same data with and without a hint
    for (const [i, h] of hints.entries()) {
      if (made >= count) break;
      if (record(`${split}-${seed}-${i}`, split, domain.name, ds.input, h, { notes: ds.notes })) made++;
    }
    seed++;
  }
}
synth("eval", evalDomains, EVAL_SYNTH, SEED * 100000);
synth("train", trainDomains, TRAIN, SEED * 1000000);

mkdirSync(here + "data", { recursive: true });
writeFileSync(here + "data/prompts.jsonl", out.map((x) => JSON.stringify(x)).join("\n") + "\n");
const by = (k) => out.reduce((m, x) => ((m[x[k]] = (m[x[k]] || 0) + 1), m), {});
console.log(by("split"), "hinted:", out.filter((x) => x.hint).length);
