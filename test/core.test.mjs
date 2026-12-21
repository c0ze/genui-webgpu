// node --test test/core.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe as suite, test } from "node:test";
import { fileURLToPath } from "node:url";

import * as core from "../src/core/index.js";
import {
  BUILTIN_LAYOUTS,
  ContractError,
  LAYOUTS,
  MAX_SLOTS,
  NONE,
  SLOT_IDS,
  STYLE_CONTRACTS,
  compilePolicy,
  createRegistry,
  decodePositional,
  defineContract,
  encodePositional,
  finalizeSpec,
  hashPolicy,
  heuristic,
  layoutChoices,
  layoutSchema,
  prepare,
  prompt,
  resolveCrosslink,
  rowLinks,
  sanitizeToken,
  schemaSignature,
  tidy,
  toPositional,
} from "../src/core/index.js";

// ---- fixtures ----------------------------------------------------------------------

const img = (n) => `https://example.com/poster-${n}.png`;

const BUGS = [
  { id: "bug-1", title: "Ball passes through post", status: "open", severity: "high", shot: img(1), submitted: "2026-11-28", votes: 12 },
  { id: "bug-2", title: "Menu flickers on resume", status: "fixed", severity: "low", shot: img(2), submitted: "2026-11-29", votes: 3 },
  { id: "bug-3", title: "Save slot lost after crash", status: "open", severity: "high", shot: img(3), submitted: "2026-11-30", votes: 40 },
  { id: "bug-4", title: "Audio pops at 48 kHz", status: "triage", severity: "medium", shot: img(4), submitted: "2026-12-01", votes: 7 },
];

const RUNS = Array.from({ length: 8 }, (_, i) => ({
  script: `s${i % 3}.script`, machine: i % 2 ? "FS-UAE" : "Copperline", passes: 1000 + i * 37,
  late: i * 3, worst_lines: 500 + i * 11, ok: i % 3 !== 0,
}));

const NOTES = [
  { heading: "Second riff", body: "x".repeat(120), when: "2026-03-01" },
  { heading: "Drum sound", body: "y".repeat(140), when: "2026-03-08" },
  { heading: "Set list", body: "z".repeat(90), when: "2026-04-02" },
];

const prep = (v) => prepare(structuredClone(v));

// ---- data ---------------------------------------------------------------------------

suite("prepare", () => {
  test("strict JSON text and values give the same rows", () => {
    const a = prep(JSON.stringify(BUGS)), b = prep(BUGS);
    assert.deepEqual(a.rows, b.rows);
    assert.equal(a.rows.length, 4);
    assert.deepEqual(a.desc.map((d) => d.key), ["id", "title", "status", "severity", "shot", "submitted", "votes"]);
    const kinds = Object.fromEntries(a.desc.map((d) => [d.key, d.kind]));
    assert.equal(kinds.shot, "image");
    assert.equal(kinds.submitted, "date");
    assert.equal(kinds.votes, "number");
    assert.equal(kinds.title, "short text");
  });

  test("NDJSON", () => {
    const text = BUGS.map((r) => JSON.stringify(r)).join("\n");
    const { rows, fixes } = prep(text);
    assert.equal(rows.length, 4);
    assert.ok(fixes.some((f) => /JSON lines/.test(f)));
  });

  test("CSV: quoted cells, numbers read from text, placeholders → null", () => {
    const csv = 'name,score,city\n"Smith, J","1,204",Tokyo\nLee,87,n/a\nKim,"3,001",Osaka';
    const { rows, desc, fixes } = prep(csv);
    assert.equal(rows.length, 3);
    assert.equal(rows[0].name, "Smith, J");
    assert.deepEqual(rows.map((r) => r.score), [1204, 87, 3001]);
    assert.equal(rows[1].city, null);
    assert.equal(desc.find((d) => d.key === "score").kind, "number");
    assert.ok(fixes.some((f) => /CSV with 3 columns/.test(f)));
  });

  test("TSV", () => {
    const { rows } = prep("a\tb\n1\tx\n2\ty");
    assert.deepEqual(rows, [{ a: 1, b: "x" }, { a: 2, b: "y" }]);
  });

  test("loose JSON: comments, single quotes, unquoted keys, trailing commas, Python literals", () => {
    const loose = `[
      // a comment
      { name: 'Alpha', active: True, score: NaN, },
      { name: 'Beta', active: False, score: 2, /* block */ },
    ]`;
    const { rows, fixes } = prep(loose);
    assert.deepEqual(rows, [{ name: "Alpha", active: true, score: null }, { name: "Beta", active: false, score: 2 }]);
    assert.ok(fixes.some((f) => /loose JSON/.test(f)));
  });

  test("finds nested rows, flattens objects, strips HTML", () => {
    const { rows, fixes } = prep({ payload: { entries: [
      { t: "<b>Hi</b> there", meta: { tag: "a" }, _links: { self: "x" } },
      { t: "plain", meta: { tag: "b" } },
    ] } });
    assert.deepEqual(rows, [{ t: "Hi there", "meta.tag": "a" }, { t: "plain", "meta.tag": "b" }]);
    assert.ok(fixes.some((f) => /payload\.entries/.test(f)));
    assert.ok(fixes.some((f) => /HTML stripped/.test(f)));
  });

  test("zips equal-length columns into rows", () => {
    const { rows } = prep({ hourly: { time: ["2026-01-01T00:00", "2026-01-01T01:00"], temp: [3.1, 2.8] } });
    assert.equal(rows.length, 2);
    assert.equal(rows[1].temp, 2.8);
  });

  test("rejects text that is no data", () => {
    assert.throws(() => prepare("just a sentence"), /not JSON/);
  });
});

suite("hypermedia crosslinks", () => {
  test("extracts URL arrays, paired {name, url}, wrapped arrays and HAL _links without changing row shape", () => {
    const swFilm = {
      uid: "1",
      description: "A Star Wars Film",
      properties: {
        title: "A New Hope",
        director: "George Lucas",
        episode_id: 4,
        release_date: "1977-05-25",
        characters: [
          "https://www.swapi.tech/api/people/1",
          "https://www.swapi.tech/api/people/2",
        ],
        url: "https://www.swapi.tech/api/films/1",
      },
    };
    const { rows: swRows } = prep({ result: [swFilm] });
    assert.equal(swRows[0]["properties.characters"], 2);
    const swLinks = rowLinks(swRows[0]);
    assert.equal(swLinks["properties.characters"].type, "list");
    assert.deepEqual(swLinks["properties.characters"].urls, swFilm.properties.characters);
    assert.equal(swLinks["properties.characters"].label, "characters");
    assert.equal(swLinks["properties.url"].selfLink, true);

    const rm = {
      id: 1,
      name: "Rick Sanchez",
      status: "Alive",
      species: "Human",
      image: "https://rickandmortyapi.com/api/character/avatar/1.jpeg",
      origin: { name: "Earth (C-137)", url: "https://rickandmortyapi.com/api/location/1" },
      episode: ["https://rickandmortyapi.com/api/episode/1"],
      _links: {
        self: { href: "https://rickandmortyapi.com/api/character/1" },
        next: { href: "https://rickandmortyapi.com/api/character/2", name: "Morty Smith" },
      },
    };
    const { rows: rmRows } = prep([rm]);
    assert.equal("_links" in rmRows[0], false);
    const rmLinks = rowLinks(rmRows[0]);
    assert.equal(rmLinks.image, undefined);
    assert.equal(rmLinks["origin.name"].url, "https://rickandmortyapi.com/api/location/1");
    assert.equal(rmLinks["origin.name"].label, "Earth (C-137)");
    assert.equal(rmLinks["origin.url"].pairedWith, "origin.name");
    assert.equal(rmLinks.episode.type, "list");
    assert.equal(rmLinks["_links.next"].label, "Morty Smith");
    assert.equal(rmLinks["_links.self"], undefined);

    // PokeAPI summary row ({ name, url }) links the name field directly.
    const { rows: pkList } = prep({ results: [{ name: "bulbasaur", url: "https://pokeapi.co/api/v2/pokemon/1/" }] });
    const pkLinks = rowLinks(pkList[0]);
    assert.equal(pkLinks.name.url, "https://pokeapi.co/api/v2/pokemon/1/");
    assert.equal(pkLinks.url.pairedWith, "name");

    // PokeAPI detail row: wrapped object arrays like abilities[].ability.{name,url}.
    const { rows: pkDetail } = prep([{
      id: 1,
      name: "bulbasaur",
      abilities: [
        { ability: { name: "overgrow", url: "https://pokeapi.co/api/v2/ability/65/" }, is_hidden: false },
        { ability: { name: "chlorophyll", url: "https://pokeapi.co/api/v2/ability/34/" }, is_hidden: true },
      ],
    }]);
    assert.equal(pkDetail[0].abilities, 2);
    const abLinks = rowLinks(pkDetail[0]).abilities;
    assert.equal(abLinks.type, "list");
    assert.equal(abLinks.urls.length, 2);
    assert.equal(abLinks.items[0].label, "overgrow");

    // Unsafe URLs are never treated as links, and raw un-prepared objects still work.
    assert.equal(core.isLinkUrl("javascript:alert(1)"), false);
    assert.equal(core.isLinkUrl("data:text/html,<h1>x</h1>"), false);
    assert.equal(core.isLinkUrl("https://example.com/a.png"), false);
    assert.equal(core.isLinkUrl("https://example.com/api/1"), true);
    assert.equal(rowLinks({ bad: "javascript:alert(1)" }), null);
    assert.equal(rowLinks({ homeworld: "https://swapi.dev/api/planets/1/" }).homeworld.url, "https://swapi.dev/api/planets/1/");
  });

  test("resolveCrosslink unwraps swapi.tech envelopes, respects limit/cache, and flags HTML pages", async () => {
    const calls = [];
    const fakeFetch = async (url) => {
      calls.push(url);
      if (url.endsWith("/html")) {
        return { ok: true, status: 200, headers: new Headers({ "content-type": "text/html; charset=utf-8" }), text: async () => "<!doctype html><html><body>Hi</body></html>" };
      }
      if (url.includes("/fail")) {
        return { ok: false, status: 500, headers: new Headers({ "content-type": "application/json" }), text: async () => "{}" };
      }
      if (url.includes("/people/")) {
        const id = url.split("/").pop();
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          text: async () => JSON.stringify({ message: "ok", result: { uid: id, description: "A person", properties: { name: `Person ${id}`, height: "172" } } }),
        };
      }
      if (url.includes("/pokemon/1")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          text: async () => JSON.stringify({ id: 1, name: "bulbasaur", moves: [{ move: { name: "tackle", url: "https://pokeapi.co/api/v2/move/33/" } }] }),
        };
      }
      return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify([{ name: "Laputa" }]) };
    };

    const cache = new Map();
    const multi = await resolveCrosslink(
      { urls: ["https://www.swapi.tech/api/people/1", "https://www.swapi.tech/api/people/fail", "https://www.swapi.tech/api/people/2", "https://www.swapi.tech/api/people/3"] },
      { limit: 3, concurrency: 2, fetch: fakeFetch, cache },
    );
    assert.equal(multi.kind, "data");
    assert.equal(multi.fetched, 2);
    assert.equal(multi.total, 4);
    assert.equal(multi.truncated, true);
    assert.equal(multi.errors.length, 1);
    assert.deepEqual(multi.data.map((r) => r.name), ["Person 1", "Person 2"]);
    assert.equal(multi.data[0].uid, "1");

    // Cache hit avoids refetching people/1.
    const before = calls.length;
    const cached = await resolveCrosslink("https://www.swapi.tech/api/people/1", { fetch: fakeFetch, cache });
    assert.equal(calls.length, before);
    assert.equal(cached.kind, "data");
    assert.equal(cached.data[0].name, "Person 1");

    // Single entity with nested record arrays stays 1 row when prepared.
    const poke = await resolveCrosslink("https://pokeapi.co/api/v2/pokemon/1", { fetch: fakeFetch });
    assert.equal(poke.kind, "data");
    const { rows: pokeRows } = prepare(poke.data);
    assert.equal(pokeRows.length, 1);
    assert.equal(pokeRows[0].name, "bulbasaur");

    // HTML webpage returns kind: "external" without crashing.
    const ext = await resolveCrosslink("https://example.com/html", { fetch: fakeFetch });
    assert.equal(ext.kind, "external");
    assert.equal(ext.url, "https://example.com/html");

    // Unsafe URLs are rejected.
    await assert.rejects(() => resolveCrosslink("javascript:alert(1)", { fetch: fakeFetch }), /No valid http/);
  });
});

// ---- round 2: numeric coercion, loose JSON, host field semantics, link templates ------

suite("numeric coercion (P0)", () => {
  test("parseNumericText: leading zeros, precision and comma grouping", () => {
    const n = core.parseNumericText;
    for (const s of ["0007", "02139", "+0123", "00.5", "-007"]) assert.equal(n(s), null, s);
    for (const s of ["9007199254740993", "1234567890123456", "12345678901234567890"]) assert.equal(n(s), null, s);
    for (const s of ["12,34", "1,23,456", "1,2345", ",123", "123,", "+3", ".5", "1e400", "abc", ""]) assert.equal(n(s), null, s);
    assert.equal(n("0"), 0);
    assert.ok(Object.is(n("-0"), -0));
    assert.equal(n("0.5"), 0.5);
    assert.equal(n("-0.5"), -0.5);
    assert.equal(n(" 4.5 "), 4.5);
    assert.equal(n("1,358"), 1358);
    assert.equal(n("-1,234,567.25"), -1234567.25);
    assert.equal(n("2.5e3"), 2500);
    assert.equal(n("1E-2"), 0.01);
    assert.equal(n("900719925474099"), 900719925474099);
    assert.equal(n(42), null, "only strings");
  });

  test("zero-padded ids and zip codes stay text, for the whole column", () => {
    const { rows, desc } = prep([
      { zip: "02139", code: "0007", n: "1" },
      { zip: "10001", code: "0042", n: "2" },
      { zip: "94105", code: "0100", n: "3" },
    ]);
    assert.deepEqual(rows.map((r) => r.zip), ["02139", "10001", "94105"]);
    assert.deepEqual(rows.map((r) => r.code), ["0007", "0042", "0100"]);
    assert.deepEqual(rows.map((r) => r.n), [1, 2, 3]);
    assert.equal(desc.find((d) => d.key === "zip").kind, "short text");
  });

  test("integers past 2^53 stay text (no silent precision loss)", () => {
    const { rows } = prep([{ id: "9007199254740993" }, { id: "9007199254740995" }, { id: "12" }]);
    assert.deepEqual(rows.map((r) => r.id), ["9007199254740993", "9007199254740995", "12"]);
  });

  test("malformed thousands separators are not numbers", () => {
    const { rows } = prep([{ v: "12,34" }, { v: "5,6" }, { v: "1,2" }]);
    assert.deepEqual(rows.map((r) => r.v), ["12,34", "5,6", "1,2"]);
    const ok = prep([{ v: "1,204" }, { v: "87" }, { v: "3,001" }]);
    assert.deepEqual(ok.rows.map((r) => r.v), [1204, 87, 3001]);
  });

  test('"0", "-0", "0.5", "-0.5" still read as numbers', () => {
    const { rows } = prep([{ v: "0" }, { v: "-0" }, { v: "0.5" }, { v: "-0.5" }]);
    assert.deepEqual(rows.map((r) => r.v), [0, -0, 0.5, -0.5]);
  });

  test("host field options keep a numeric-looking column as text", () => {
    const data = [{ a: "1", b: "2", c: "3", d: "4" }, { a: "5", b: "6", c: "7", d: "8" }];
    const { rows, desc } = prepare(structuredClone(data), {
      fields: { a: { kind: "short text" }, b: { type: "string" }, c: { format: "id" } },
    });
    assert.deepEqual(rows.map((r) => [r.a, r.b, r.c, r.d]), [["1", "2", "3", 4], ["5", "6", "7", 8]]);
    assert.equal(desc.find((d) => d.key === "a").kind, "short text");
    assert.equal(desc.find((d) => d.key === "d").kind, "number");
  });
});

suite("loose JSON tokenizer (P0)", () => {
  test("words, URLs and apostrophes inside double-quoted strings survive", () => {
    const loose = `[
      { title: "True Detective", answer: "None of the above", site: "https://example.com", note: "don't", ok: True, },
      { title: "NaN // not a comment", answer: "False start", site: "http://x.example/a,]", note: "it's, fine", ok: False, /* c */ },
    ]`;
    const { rows, fixes } = prep(loose);
    assert.ok(fixes.some((f) => /loose JSON/.test(f)));
    assert.deepEqual(rows[0], { title: "True Detective", answer: "None of the above", site: "https://example.com", note: "don't", ok: true });
    assert.deepEqual(rows[1], { title: "NaN // not a comment", answer: "False start", site: "http://x.example/a,]", note: "it's, fine", ok: false });
  });

  test("single-quoted strings: escaped quotes, embedded double quotes, Python dicts", () => {
    const py = `[{'name': 'O\\'Brien', 'quote': 'say "hi"', 'n': None, 'flag': True, 'unknown_key': undefined}, {'name': 'Kim', 'quote': 'x', 'n': 1, 'flag': False, 'unknown_key': 2}]`;
    const v = JSON.parse(core.repairLooseJson(py));
    assert.deepEqual(v[0], { name: "O'Brien", quote: 'say "hi"', n: null, flag: true, unknown_key: null });
    assert.equal(v[1].flag, false);
  });

  test("comments, unquoted and numeric keys, trailing commas only outside strings", () => {
    const src = `{
      // header comment with "quotes" and 'apostrophes'
      count: 2, /* block, with, commas, ] */
      1: 'one',
      items: [ { url: "https://a.example/x//y", t: "a, ]" }, ],
    }`;
    assert.deepEqual(JSON.parse(core.repairLooseJson(src)), {
      count: 2, 1: "one", items: [{ url: "https://a.example/x//y", t: "a, ]" }],
    });
  });

  test("strict JSON text is unchanged by the repair", () => {
    const strict = JSON.stringify(BUGS);
    assert.equal(core.repairLooseJson(strict), strict);
  });
});

suite("prepare(input, options) (host field semantics)", () => {
  test("zero-arg prepare stays backwards compatible; options are opt-in", () => {
    const a = prep(BUGS), b = prepare(structuredClone(BUGS), {});
    assert.deepEqual(a.rows, b.rows);
    assert.deepEqual(a.desc, b.desc);
    assert.deepEqual(a.fixes, b.fixes);
    assert.equal(typeof a.formats, "object");
  });

  test("nullish: default placeholders, custom list, [] disables (NA = Namibia)", () => {
    const data = [{ country: "NA", n: "unknown" }, { country: "JP", n: "2" }];
    assert.equal(prepare(structuredClone(data)).rows[0].country, null);
    const off = prepare(structuredClone(data), { nullish: [] });
    assert.equal(off.rows[0].country, "NA");
    assert.equal(off.rows[0].n, "unknown");
    const custom = prepare(structuredClone(data), { nullish: ["UNKNOWN"] });
    assert.equal(custom.rows[0].country, "NA");
    assert.equal(custom.rows[0].n, null);
  });

  test("sensitive fields never reach the prompt; hidden fields are not shown to the model", () => {
    const data = [
      { name: "Ada", email: "ada@example.com", ssn: "123-45-6789", score: 3 },
      { name: "Bob", email: "bob@example.com", ssn: "987-65-4321", score: 4 },
    ];
    const { desc, rows } = prepare(structuredClone(data), { fields: { email: { sensitive: true }, ssn: { hidden: true } } });
    assert.equal(desc.find((d) => d.key === "email").sample, "(redacted)");
    assert.equal(desc.find((d) => d.key === "ssn"), undefined);
    assert.equal(rows[0].ssn, "123-45-6789", "rows keep the value for rendering");
    const text = JSON.stringify(prompt(desc, rows, "", null, { schemaMode: "exact" }));
    assert.doesNotMatch(text, /ada@example\.com|bob@example|123-45-6789/);
  });

  test("priority boosts a field into the 16 model slots, even when sparse", () => {
    const row = (i) => Object.fromEntries(Array.from({ length: 20 }, (_, k) => [`f${k}`, `v${i}-${k}`]));
    const data = Array.from({ length: 4 }, (_, i) => row(i));
    data[0].rare = "only here";
    const plain = prepare(structuredClone(data));
    assert.equal(plain.desc.length, 16);
    assert.ok(!plain.desc.some((d) => d.key === "f19"));
    assert.ok(!plain.desc.some((d) => d.key === "rare"));
    const boosted = prepare(structuredClone(data), { fields: { f19: { priority: 5 }, rare: { priority: 1 } } });
    assert.equal(boosted.desc.length, 16);
    assert.ok(boosted.desc.some((d) => d.key === "f19"));
    assert.ok(boosted.desc.some((d) => d.key === "rare"));
    const order = boosted.desc.map((d) => d.key);
    assert.deepEqual(order, [...order].sort((a, b) => boosted.desc.indexOf(boosted.desc.find((d) => d.key === a)) - boosted.desc.indexOf(boosted.desc.find((d) => d.key === b))));
    assert.ok(order.indexOf("f19") > order.indexOf("f0"), "slots keep the data's field order");
  });

  test("kind overrides the inferred kind", () => {
    const { desc } = prepare([{ a: "2026-01-01", b: "x" }, { a: "2026-01-02", b: "y" }], { fields: { a: { kind: "short text" }, b: { kind: "bogus" } } });
    assert.equal(desc.find((d) => d.key === "a").kind, "short text");
    assert.equal(desc.find((d) => d.key === "b").kind, "short text");
  });

  test("foreign-key link templates (object form) feed rowLinks", () => {
    const { rows, fixes } = prepare([
      { title: "Post A", author_id: 7, org_id: "acme corp" },
      { title: "Post B", author_id: null, org_id: "a/b?c" },
    ], {
      links: { author_id: "/api/users/{value}", org_id: "https://api.example.com/orgs/{value}" },
      baseUrl: "https://app.example/base/",
      fields: { author_id: { label: "Author" } },
    });
    const l0 = rowLinks(rows[0]);
    assert.equal(l0.author_id.url, "https://app.example/api/users/7");
    assert.equal(l0.author_id.label, "Author");
    assert.equal(l0.author_id.type, "single");
    assert.equal(l0.org_id.url, "https://api.example.com/orgs/acme%20corp");
    const l1 = rowLinks(rows[1]);
    assert.equal(l1.author_id, undefined, "null values get no link");
    assert.equal(l1.org_id.url, "https://api.example.com/orgs/a%2Fb%3Fc", "values are URL-encoded");
    assert.ok(fixes.some((f) => /link templates/.test(f)));
    assert.deepEqual(Object.keys(rows[0]), ["title", "author_id", "org_id"], "row shape unchanged");
  });

  test("link templates (string form), relative templates without a base, unsafe protocols", () => {
    const { rows } = prepare([{ author_id: 3, org_id: 9, evil: "x", rel: 1 }], {
      links: "author_id:/api/users/{value}; org_id:https://api.example.com/orgs/{value}\nevil:javascript:alert({value})",
      baseUrl: "https://app.example",
    });
    const l = rowLinks(rows[0]);
    assert.equal(l.author_id.url, "https://app.example/api/users/3");
    assert.equal(l.org_id.url, "https://api.example.com/orgs/9");
    assert.equal(l.evil, undefined);
    const noBase = prepare([{ rel: 1 }], { links: { rel: "/x/{value}" } });
    assert.equal(rowLinks(noBase.rows[0]), null, "relative template without a base: no link");
    assert.equal(core.fillLinkTemplate("data:text/html,{value}", "x", "https://a.example"), null);
    assert.equal(core.fillLinkTemplate("/u/{value}", "a b", "https://a.example/"), "https://a.example/u/a%20b");
    assert.equal(core.fillLinkTemplate("/u/{value}", { x: 1 }, "https://a.example/"), null);
  });

  test("templates merge with links found by flatten()", () => {
    const { rows } = prepare([{ name: "Luke", homeworld: "https://swapi.dev/api/planets/1/", species_id: 1 }], {
      links: { species_id: "https://swapi.dev/api/species/{value}/" },
    });
    const l = rowLinks(rows[0]);
    assert.equal(l.homeworld.url, "https://swapi.dev/api/planets/1/");
    assert.equal(l.species_id.url, "https://swapi.dev/api/species/1/");
    assert.equal(l.species_id.template, true);
  });
});

suite("inferFieldFormat / inferFormats", () => {
  const f = core.inferFieldFormat;
  test("detects each format from key and values", () => {
    assert.equal(f("year", [1999, 2004]), "year");
    assert.equal(f("founded", ["1886", "1902"]), "year");
    assert.equal(f("release_year", [1750]), null, "out of range");
    assert.equal(f("released", ["1977-05-25", "1980-05-21"]), "datetime");
    assert.equal(f("id", [1, 2]), "id");
    assert.equal(f("author_id", [1, 2]), "id");
    assert.equal(f("properties.uid", ["1"]), "id");
    assert.equal(f("zip", ["02139"]), "id");
    assert.equal(f("postal_code", ["x"]), "id");
    assert.equal(f("phone", ["555"]), "id");
    assert.equal(f("isbn", ["978"]), "id");
    assert.equal(f("sku", ["A1"]), "id");
    assert.equal(f("episode_id", [4]), "id");
    assert.equal(f("price", [9.99, 12]), "currency");
    assert.equal(f("unit_price_usd", [1]), "currency");
    assert.equal(f("budget", ["1,200"]), "currency");
    assert.equal(f("costume", [1]), null);
    assert.equal(f("win_rate", [0.5]), "percent");
    assert.equal(f("pct", [12]), "percent");
    assert.equal(f("probability", [0.1]), "percent");
    assert.equal(f("size_bytes", [1024]), "bytes");
    assert.equal(f("bytes", [1]), "bytes");
    assert.equal(f("memory_bytes", [1]), "bytes");
    assert.equal(f("duration", [12]), "duration");
    assert.equal(f("runtime", [142]), "duration");
    assert.equal(f("latency_ms", [12]), "duration");
    assert.equal(f("elapsed", [1]), "duration");
    assert.equal(f("duration", ["PT2H10M"]), "duration");
    assert.equal(f("submitted", ["2026-11-28", "2026-11-29T10:00:00Z"]), "datetime");
    assert.equal(f("title", ["x"]), null);
    assert.equal(f("price", ["n/a text", "free"]), null, "non-numeric values");
    assert.equal(f("price", []), null);
  });

  test("inferFormats applies host overrides and never alters desc or the schema signature", () => {
    const data = [{ id: "a", price: 3, when: "2026-01-01", note: "x" }, { id: "b", price: 4, when: "2026-01-02", note: "y" }];
    assert.deepEqual(core.inferFormats(data), { id: "id", price: "currency", when: "datetime" });
    assert.deepEqual(core.inferFormats(data, { note: { format: "email" }, price: { format: "number" } }), { id: "id", price: "number", when: "datetime", note: "email" });
    const plain = prepare(structuredClone(data));
    const fmt = prepare(structuredClone(data), { fields: { note: { format: "email" } } });
    assert.deepEqual(plain.formats, { id: "id", price: "currency", when: "datetime" });
    assert.equal(fmt.formats.note, "email");
    assert.deepEqual(fmt.desc, plain.desc);
    assert.equal(schemaSignature(fmt.desc), schemaSignature(plain.desc));
    for (const d of plain.desc) assert.deepEqual(Object.keys(d), ["key", "kind", "distinct", "filled", "sample"]);
  });
});

suite("resolveCrosslink: envelopes and safe fetch defaults (P1)", () => {
  const json = (v, url) => ({ ok: true, status: 200, url, headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify(v) });
  function api(routes) {
    const calls = [];
    const fetch = async (url, init) => {
      calls.push({ url, init });
      const v = routes[url];
      if (v === undefined) return { ok: false, status: 404, headers: new Headers(), text: async () => "" };
      return typeof v === "function" ? v(url) : json(v, url);
    };
    return { fetch, calls };
  }

  test("multi-link collection envelopes are unwrapped into their records", async () => {
    const { fetch } = api({
      "https://a.example/p1": { count: 2, next: null, results: [{ name: "A" }, { name: "B" }] },
      "https://a.example/p2": { data: [{ name: "C" }] },
      "https://a.example/p3": { message: "ok", result: { uid: "9", properties: { name: "D" } } },
      "https://a.example/p4": [{ name: "E" }, { name: "F" }],
    });
    const r = await resolveCrosslink({ urls: ["https://a.example/p1", "https://a.example/p2", "https://a.example/p3", "https://a.example/p4"] }, { fetch });
    assert.equal(r.kind, "data");
    assert.deepEqual(r.data.map((x) => x.name), ["A", "B", "C", "D", "E", "F"]);
    assert.equal(r.fetched, 6, "records");
    assert.equal(r.fetchedUrls, 4, "URLs that answered");
    assert.equal(r.total, 4);
    const { rows } = prepare(r.data);
    assert.equal(rows.length, 6, "never one row per envelope");
  });

  test("a single collection URL gives its records too", async () => {
    const { fetch } = api({ "https://a.example/list": { items: [{ id: 1 }, { id: 2 }], page: 1 } });
    const r = await resolveCrosslink("https://a.example/list", { fetch });
    assert.deepEqual(r.data, [{ id: 1 }, { id: 2 }]);
    assert.equal(r.fetched, 2);
    assert.equal(r.fetchedUrls, 1);
  });

  test('credentials default to "omit" and can be overridden', async () => {
    const { fetch, calls } = api({ "https://a.example/1": { id: 1 } });
    await resolveCrosslink("https://a.example/1", { fetch });
    assert.equal(calls[0].init.credentials, "omit");
    await resolveCrosslink("https://a.example/1", { fetch, credentials: "include" });
    assert.equal(calls[1].init.credentials, "include");
  });

  test("allowOrigins and allowUrl reject URLs before fetching", async () => {
    const { fetch, calls } = api({ "https://www.swapi.tech/api/people/1": { name: "Luke" }, "https://evil.example/x": { name: "X" } });
    const r = await resolveCrosslink(["https://www.swapi.tech/api/people/1", "https://evil.example/x"], { fetch, allowOrigins: ["https://www.swapi.tech/"] });
    assert.deepEqual(r.data.map((x) => x.name), ["Luke"]);
    assert.ok(!calls.some((c) => c.url.startsWith("https://evil.example")), "never fetched");
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0].error, /not an allowed origin/);
    await assert.rejects(() => resolveCrosslink("https://evil.example/x", { fetch, allowOrigins: ["https://www.swapi.tech"] }), /No allowed URLs/);
    await assert.rejects(() => resolveCrosslink("https://www.swapi.tech/api/people/1", { fetch, allowUrl: (u) => u.pathname.startsWith("/api/films") }), /No allowed URLs/);
    await assert.rejects(() => resolveCrosslink("https://www.swapi.tech/api/people/1", { fetch, allowUrl: () => { throw new Error("bug"); } }), /No allowed URLs/);
    const ok = await resolveCrosslink("https://www.swapi.tech/api/people/1", { fetch, allowUrl: (u) => u instanceof URL && u.hostname === "www.swapi.tech" });
    assert.equal(ok.data[0].name, "Luke");
  });

  test("a redirect may not leave the allowed origins", async () => {
    const { fetch } = api({ "https://a.example/r": () => json({ name: "moved" }, "https://evil.example/landing") });
    await assert.rejects(() => resolveCrosslink("https://a.example/r", { fetch, allowOrigins: ["https://a.example"] }), /disallowed/);
  });

  test("baseUrl resolves relative URLs; the result must still be http(s)", async () => {
    const { fetch, calls } = api({ "https://api.example/users/7": { name: "Ada" } });
    const r = await resolveCrosslink("/users/7", { fetch, baseUrl: "https://api.example/v1/" });
    assert.equal(r.data[0].name, "Ada");
    assert.equal(calls[0].url, "https://api.example/users/7");
    await assert.rejects(() => resolveCrosslink("/users/7", { fetch }), /No valid http/);
    await assert.rejects(() => resolveCrosslink("javascript:alert(1)", { fetch, baseUrl: "https://api.example/" }), /No valid http/);
    await assert.rejects(() => resolveCrosslink("/x", { fetch, baseUrl: "file:///etc/" }), /No valid http/);
  });
});

suite("schemaSignature", () => {
  test("deterministic and value-independent", () => {
    const a = prep(BUGS).desc;
    const changed = BUGS.map((r, i) => ({ ...r, title: `Other ${i}`, votes: r.votes * 9 }));
    assert.equal(schemaSignature(a), schemaSignature(prep(BUGS).desc));
    assert.equal(schemaSignature(a), schemaSignature(prep(changed).desc));
    assert.match(schemaSignature(a), /^sig_[0-9a-z]{11}$/);
  });

  test("changes with keys, kinds, order and cardinality bucket", () => {
    const base = prep(BUGS).desc, sig = schemaSignature(base);
    assert.notEqual(sig, schemaSignature(prep(RUNS).desc));
    assert.notEqual(sig, schemaSignature(base.map((d) => (d.key === "votes" ? { ...d, key: "likes" } : d))));
    assert.notEqual(sig, schemaSignature(base.map((d) => (d.key === "votes" ? { ...d, kind: "short text" } : d))));
    assert.notEqual(sig, schemaSignature([...base].reverse()));
    assert.notEqual(sig, schemaSignature(base.map((d) => (d.key === "status" ? { ...d, distinct: d.filled } : d))));
    // Same bucket ("few"): no change.
    assert.equal(sig, schemaSignature(base.map((d) => (d.key === "status" ? { ...d, distinct: 2 } : d))));
  });

  test("hashString/stableStringify are key-order independent", () => {
    assert.equal(core.stableStringify({ b: 1, a: [{ d: 2, c: 3 }] }), core.stableStringify({ a: [{ c: 3, d: 2 }], b: 1 }));
    assert.equal(core.hashString("abc"), core.hashString("abc"));
    assert.notEqual(core.hashString("abc"), core.hashString("abd"));
  });
});

// ---- contracts ------------------------------------------------------------------------

suite("design-system contracts", () => {
  test("compilePolicy keeps built-in presets and parses free text", () => {
    const p = compilePolicy("swiss_brutalist");
    assert.equal(p.id, "swiss_brutalist");
    assert.deepEqual(p.locks.corners, ["sharp"]);
    const c = compilePolicy("auto", "Never use carousel. Compact monospace, accent: #ff3366, striped rows.");
    assert.equal(c.id, "auto+custom");
    assert.deepEqual(c.locks.forbiddenLayouts, ["carousel"]);
    assert.deepEqual(c.locks.density, ["compact"]);
    assert.deepEqual(c.locks.typography, ["technical_mono"]);
    assert.equal(c.tokens["--ds-accent"], "#ff3366");
    assert.equal(c.tokens["--ds-zebra"], "1");
    assert.equal(compilePolicy("no-such-preset").id, "auto");
  });

  test("defineContract validates locks and tokens", () => {
    const c = defineContract({
      id: "acme",
      label: "ACME",
      directive: "Use the ACME look.",
      locks: { corners: ["sharp", "wobbly"], surface: "bordered", forbiddenLayouts: ["carousel"], filter_bar: true, density: ["nope"] },
      tokens: { "--ds-accent": "#0af", "--ds-bad": "red; background:url(x)", "not-a-var": "1", "--ds-border-w": 2 },
    });
    assert.equal(c.id, "acme");
    assert.equal(c.presetId, "acme");
    assert.deepEqual(c.locks, { corners: ["sharp"], surface: ["bordered"], forbiddenLayouts: ["carousel"], filter_bar: true });
    assert.deepEqual(c.tokens, { "--ds-accent": "#0af", "--ds-border-w": "2px" });
    assert.ok(c.summary.includes("corners=sharp"));
    assert.throws(() => defineContract({ id: "Bad Id" }), TypeError);
    assert.throws(() => defineContract({}), TypeError);
  });

  test("a defined contract feeds compilePolicy, the schema and tidy", () => {
    const c = defineContract({ id: "acme", directive: "ACME rules.", locks: { corners: ["pill"], allowedLayouts: ["data_grid", "cards"] } });
    const layered = compilePolicy(c, "compact density");
    assert.equal(layered.id, "acme+custom");
    assert.deepEqual(layered.locks.corners, ["pill"]);
    assert.deepEqual(layered.locks.density, ["compact"]);
    assert.match(layered.directive, /ACME rules\.[\s\S]*HOST CUSTOM STYLE CONTRACT/);

    const { desc, rows } = prep(RUNS);
    const schema = layoutSchema(desc, c);
    assert.deepEqual(schema.properties.layout.enum, ["data_grid", "cards"]);
    assert.deepEqual(schema.properties.design.properties.corners.enum, ["pill"]);
    const fixed = tidy({ layout: "carousel", design: { corners: "sharp" } }, desc, rows, c);
    assert.equal(fixed.design.corners, "pill");
    assert.ok(["data_grid", "cards"].includes(fixed.layout));
    assert.ok(prompt(desc, rows, "", c)[0].content.includes("ACME rules."));
  });

  test("hashPolicy is stable, order-independent and sensitive to rules", () => {
    const a = defineContract({ id: "x", directive: "d", locks: { corners: ["sharp"], density: ["compact"] } });
    const b = defineContract({ id: "x", label: "different label", directive: "d", locks: { density: ["compact"], corners: ["sharp"] } });
    assert.equal(hashPolicy(a), hashPolicy(b));
    assert.match(hashPolicy(a), /^pol_[0-9a-z]{11}$/);
    assert.notEqual(hashPolicy(a), hashPolicy(defineContract({ id: "x", directive: "d", locks: { corners: ["pill"] } })));
    assert.notEqual(hashPolicy(compilePolicy("auto")), hashPolicy(compilePolicy("auto", "never use kanban")));
    assert.equal(hashPolicy(null), hashPolicy(compilePolicy("auto")));
    const all = Object.keys(STYLE_CONTRACTS).map((id) => hashPolicy(compilePolicy(id)));
    assert.equal(new Set(all).size, all.length);
  });
});

// ---- registry ----------------------------------------------------------------------------

const stub = () => ({});

suite("createRegistry", () => {
  test("register, get, list, unregister", () => {
    const r = createRegistry({ chart: { description: "A bar chart of one numeric field", render: stub } });
    r.register("map_view", { description: "Pins on a map", render: stub, selfGrouping: true });
    assert.deepEqual(r.list(), ["chart", "map_view"]);
    assert.equal(r.get("map_view").selfGrouping, true);
    assert.equal(r.get("chart").selfGrouping, false);
    assert.equal(r.get("missing"), null);
    assert.equal(r.unregister("chart"), true);
    assert.deepEqual(r.list(), ["map_view"]);
    assert.equal(core.isRegistry(r), true);
  });

  test("validates names and definitions", () => {
    const r = createRegistry();
    for (const bad of ["Chart", "x", "1chart", "has space", "a".repeat(33), "none"]) {
      assert.throws(() => r.register(bad, { description: "d", render: stub }), TypeError, bad);
    }
    assert.throws(() => r.register("chart", { render: stub }), /description/);
    assert.throws(() => r.register("chart", { description: "d" }), /render/);
    assert.throws(() => r.register("chart", { description: "d", render: stub, when: "yes" }), /when/);
  });

  test("built-in layout names need { override: true }", () => {
    const r = createRegistry();
    assert.throws(() => r.register("cards", { description: "my cards", render: stub }), /built-in/);
    r.register("cards", { description: "my cards", render: stub }, { override: true });
    assert.equal(r.get("cards").builtin, true);
    assert.throws(() => createRegistry({ kanban: { description: "k", render: stub } }), /built-in/);
    assert.ok(createRegistry({ kanban: { description: "k", render: stub, override: true } }).has("kanban"));
  });

  test("when() filters availableFor and promptLines; a throwing when() is skipped", () => {
    const r = createRegistry({
      chart: { description: "Bar chart", render: stub, when: (desc) => desc.some((d) => d.kind === "number") },
      gallery3d: { description: "3D poster wall", render: stub, when: (desc) => desc.some((d) => d.kind === "image") },
      always: { description: "Always fits", render: stub },
      broken: { description: "Throws", render: stub, when: () => { throw new Error("boom"); } },
    });
    const runs = prep(RUNS), notes = prep(NOTES), bugs = prep(BUGS);
    assert.deepEqual(r.availableFor(runs.desc, runs.rows), ["chart", "always"]);
    assert.deepEqual(r.availableFor(notes.desc, notes.rows), ["always"]);
    assert.deepEqual(r.availableFor(bugs.desc, bugs.rows), ["chart", "gallery3d", "always"]);
    assert.deepEqual(r.promptLines(notes.desc, notes.rows), ["- always: Always fits (custom)"]);
  });

  test("custom components reach the schema, the prompt and tidy", () => {
    const r = createRegistry({
      chart: { description: "Bar chart of a numeric field", render: stub, when: (desc) => desc.some((d) => d.kind === "number") },
    });
    const runs = prep(RUNS), notes = prep(NOTES);
    // exact: eligibility is applied in the schema
    assert.ok(layoutSchema(runs.desc, null, { schemaMode: "exact", registry: r }).properties.layout.enum.includes("chart"));
    assert.ok(!layoutSchema(notes.desc, null, { schemaMode: "exact", registry: r }).properties.layout.enum.includes("chart"));
    // positional: every registered component, independent of the data
    assert.ok(layoutSchema(notes.desc, null, { registry: r }).properties.layout.enum.includes("chart"));
    // policy locks apply to custom components too
    const noChart = compilePolicy(defineContract({ id: "nochart", locks: { forbiddenLayouts: ["chart"] } }));
    assert.ok(!layoutSchema(runs.desc, noChart, { registry: r }).properties.layout.enum.includes("chart"));
    // prompt lists it only where eligible and allowed
    assert.match(prompt(runs.desc, runs.rows, "", null, { registry: r })[0].content, /- chart: Bar chart of a numeric field \(custom\)/);
    assert.doesNotMatch(prompt(notes.desc, notes.rows, "", null, { registry: r })[0].content, /- chart:/);
    assert.doesNotMatch(prompt(runs.desc, runs.rows, "", noChart, { registry: r })[0].content, /- chart:/);
    // tidy keeps an eligible custom layout and replaces an ineligible one
    assert.equal(tidy({ layout: "chart" }, runs.desc, runs.rows, null, { registry: r }).layout, "chart");
    assert.notEqual(tidy({ layout: "chart" }, notes.desc, notes.rows, null, { registry: r }).layout, "chart");
    assert.notEqual(tidy({ layout: "chart" }, runs.desc, runs.rows).layout, "chart");
  });
});

// ---- positional schema ---------------------------------------------------------------------

suite("positional schema mode", () => {
  const datasets = [BUGS, RUNS, NOTES, [{ value: 1 }, { value: 2 }]].map(prep);

  test("constants", () => {
    assert.equal(MAX_SLOTS, 16);
    assert.equal(SLOT_IDS.length, 16);
    assert.equal(SLOT_IDS[0], "f0");
    assert.equal(SLOT_IDS[15], "f15");
  });

  test("the schema is identical across completely different datasets", () => {
    const schemas = datasets.map(({ desc }) => JSON.stringify(layoutSchema(desc)));
    for (const s of schemas) assert.equal(s, schemas[0]);
    const [schemaA, schemaB] = [layoutSchema(datasets[0].desc), layoutSchema(datasets[2].desc)];
    assert.equal(JSON.stringify(schemaA), JSON.stringify(schemaB));
    // explicit mode, a policy and a registry keep it dataset-independent
    const p = compilePolicy("mission_control");
    const r = createRegistry({ chart: { description: "c", render: stub, when: (d) => d.some((x) => x.kind === "number") } });
    const withOpts = datasets.map(({ desc }) => JSON.stringify(layoutSchema(desc, p, { schemaMode: "positional", registry: r })));
    for (const s of withOpts) assert.equal(s, withOpts[0]);
    assert.equal(JSON.stringify(layoutSchema(null, p, { registry: r })), withOpts[0]);
  });

  test("slots are fixed enums; layouts are not filtered by the data", () => {
    const s = layoutSchema(datasets[2].desc).properties;
    assert.deepEqual(s.primary.enum, [...SLOT_IDS]);
    assert.deepEqual(s.image.enum, [...SLOT_IDS, NONE]);
    assert.deepEqual(s.columns.items.enum, [...SLOT_IDS]);
    assert.deepEqual(s.layout.enum, [...LAYOUTS]);
    assert.deepEqual(layoutSchema(datasets[0].desc, compilePolicy("editorial_broadsheet")).properties.layout.enum,
      LAYOUTS.filter((l) => l !== "kanban"));
  });

  test("the prompt names fields by slot and asks for slot ids", () => {
    const { desc, rows } = datasets[0];
    const [system, user] = prompt(desc, rows, "worst first");
    assert.match(user.content, /^4 rows\. Fields:\n- f0 \(id\): short text, unique per row, e\.g\. "bug-1"/);
    assert.match(user.content, /- f4 \(shot\): image/);
    assert.match(user.content, /The viewer asks: worst first/);
    assert.match(system.content, /slot ids \(f0, f1, …\) only/);
    assert.match(system.content, /f0…f6/);
  });

  test("encodePositional maps keys ↔ slots", () => {
    const { desc } = datasets[0];
    const { slotToKey, keyToSlot, slotDesc } = encodePositional(desc);
    assert.equal(slotToKey.f1, "title");
    assert.equal(keyToSlot.shot, "f4");
    assert.equal(slotDesc[4].key, "f4");
    assert.equal(slotDesc[4].field, "shot");
    assert.equal(slotDesc[4].kind, "image");
    const many = Array.from({ length: 20 }, (_, i) => ({ key: `k${i}`, kind: "number", distinct: 3, filled: 3, sample: "1" }));
    assert.equal(Object.keys(encodePositional(many).slotToKey).length, MAX_SLOTS);
    // hostile keys stay plain data
    const odd = encodePositional([{ key: "__proto__", kind: "short text", distinct: 2, filled: 2, sample: "a" }]);
    assert.equal(odd.keyToSlot.__proto__, "f0");
    assert.equal(Object.getPrototypeOf(odd.keyToSlot), Object.prototype);
  });

  test("decodePositional round-trips a real spec", () => {
    const { desc, rows } = datasets[0];
    const real = heuristic(desc, rows);
    const slots = toPositional(real, desc);
    assert.equal(slots.primary, "f1");
    assert.equal(slots.image, "f4");
    assert.ok(slots.columns.every((c) => SLOT_IDS.includes(c)));
    const back = decodePositional(slots, desc);
    assert.deepEqual({ ...back }, real);
    assert.deepEqual(JSON.parse(JSON.stringify(back)), real);
    // decoding again is a no-op (even if a dataset has keys named like slots)
    assert.equal(decodePositional(back, desc), back);
  });

  test("decodePositional repairs out-of-range slots and kind mismatches", () => {
    const { desc } = datasets[0]; // f0 id, f1 title, f2 status, f3 severity, f4 shot, f5 submitted, f6 votes
    const raw = {
      layout: "carousel", primary: "f4", secondary: "f1", badge: "f6", image: "f1", date: "f9",
      metric_field: "f6", columns: ["f1", "f15", "f1", "f6", "bogus"], sort_by: "f4", group_by: "f2",
    };
    const out = decodePositional(raw, desc);
    assert.equal(out.primary, "id");             // image is not readable → first readable field
    assert.equal(out.secondary, "title");
    assert.equal(out.badge, NONE);               // number in badge
    assert.equal(out.image, NONE);               // text in image
    assert.equal(out.date, NONE);                // f9 is out of range
    assert.equal(out.metric_field, "votes");
    assert.deepEqual(out.columns, ["title", "votes"]);
    assert.equal(out.sort_by, NONE);             // image cannot sort
    assert.equal(out.group_by, "status");
    assert.equal(out.layout, "carousel");
    const empty = decodePositional({ primary: "f12", columns: ["f13"] }, desc);
    assert.equal(empty.primary, "id");
    assert.deepEqual(empty.columns, ["id"]);
  });

  test("finalizeSpec / tidy({schemaMode:'positional'}) turn model output into a render-ready spec", () => {
    const { desc, rows } = datasets[2]; // NOTES: heading, body (long text), when (date); no images
    const raw = {
      layout: "gallery", design: { aesthetic: "swiss_grid", surface: "glass", density: "compact", corners: "sharp", typography: "grotesk", accent_mode: "subtle_tint" },
      summary_strip: false, filter_bar: false, title: "Notes", primary: "f0", secondary: "f1", badge: NONE, image: "f3",
      date: "f2", metric_field: NONE, columns: ["f0", "f2"], sort_by: "f2", sort_desc: true, group_by: NONE, reason: "r",
    };
    const a = finalizeSpec(raw, desc, rows);
    const b = tidy(raw, desc, rows, null, { schemaMode: "positional" });
    assert.deepEqual(a, b);
    assert.equal(a.primary, "heading");
    assert.equal(a.secondary, "body");
    assert.equal(a.date, "when");
    assert.equal(a.image, NONE);
    assert.notEqual(a.layout, "gallery");        // no images: the rules pick a layout that fits
    assert.ok(layoutSchema(desc, null, { schemaMode: "exact" }).properties.layout.enum.includes(a.layout));
    // the positional output validates against the exact schema
    const exact = layoutSchema(desc, null, { schemaMode: "exact" }).properties;
    for (const k of ["primary", "secondary", "badge", "image", "date", "metric_field", "sort_by", "group_by"]) {
      assert.ok(exact[k].enum.includes(a[k]), `${k}=${a[k]}`);
    }
    assert.ok(a.columns.every((c) => exact.columns.items.enum.includes(c)));
  });

  test("an unknown schemaMode is rejected", () => {
    assert.throws(() => layoutSchema(datasets[0].desc, null, { schemaMode: "fuzzy" }), TypeError);
  });
});

// ---- exact mode ----------------------------------------------------------------------------

suite("exact schema mode", () => {
  test("enums hold this dataset's keys, filtered by kind", () => {
    const { desc } = prep(BUGS);
    const s = layoutSchema(desc, null, { schemaMode: "exact" }).properties;
    assert.deepEqual(s.image.enum, ["shot", NONE]);
    assert.deepEqual(s.date.enum, ["submitted", NONE]);
    assert.deepEqual(s.metric_field.enum, ["votes", NONE]);
    assert.ok(!s.primary.enum.includes("shot"));
    assert.ok(s.layout.enum.includes("gallery"));
    const notes = layoutSchema(prep(NOTES).desc, null, { schemaMode: "exact" }).properties;
    assert.ok(!notes.layout.enum.includes("gallery"));
    assert.ok(notes.layout.enum.includes("timeline"));
    const runsLayouts = layoutSchema(prep(RUNS).desc, null, { schemaMode: "exact" }).properties.layout.enum;
    assert.ok(!runsLayouts.includes("timeline") && !runsLayouts.includes("gallery"));
  });

  test("the schema differs across datasets", () => {
    assert.notEqual(
      JSON.stringify(layoutSchema(prep(BUGS).desc, null, { schemaMode: "exact" })),
      JSON.stringify(layoutSchema(prep(RUNS).desc, null, { schemaMode: "exact" })),
    );
  });

  test("byte-identical to the original page's spec.js (fine-tuned checkpoint format)", async (t) => {
    let legacy, samples;
    try {
      legacy = await import("../spec.js");
      samples = await import("../samples.js");
    } catch {
      t.skip("root spec.js/samples.js not present");
      return;
    }
    const datasets = [...Object.values(samples.SAMPLES), ...Object.values(samples.BROKEN)];
    for (const input of datasets) {
      const { desc, rows } = prep(input);
      for (const id of Object.keys(STYLE_CONTRACTS)) {
        for (const text of ["", "never use carousel; compact monospace; accent: #ff0000"]) {
          const p = compilePolicy(id, text);
          assert.equal(JSON.stringify(layoutSchema(desc, p, { schemaMode: "exact" })), JSON.stringify(legacy.layoutSchema(desc, p)));
          assert.equal(JSON.stringify(prompt(desc, rows, "a hint", p, { schemaMode: "exact" })), JSON.stringify(legacy.prompt(desc, rows, "a hint", p)));
          assert.deepEqual(heuristic(desc, rows, p), legacy.heuristic(desc, rows, p));
        }
      }
    }
  });

  test("prompt uses real keys", () => {
    const { desc, rows } = prep(BUGS);
    const [system, user] = prompt(desc, rows, "", null, { schemaMode: "exact" });
    assert.match(user.content, /\n- title: short text/);
    assert.doesNotMatch(system.content, /slot ids/);
  });
});

// ---- tidy & heuristic ------------------------------------------------------------------------

suite("tidy", () => {
  const { desc, rows } = prep(BUGS);

  test("upgrades a legacy v1 { style } spec", () => {
    const out = tidy({ layout: "cards", style: "terminal", primary: "title", columns: ["title"] }, desc, rows);
    assert.equal(out.design.aesthetic, "cyber_terminal");
    assert.equal(out.design.typography, "technical_mono");
    assert.equal(out.metric_field, NONE);
    assert.equal(typeof out.summary_strip, "boolean");
    assert.equal(out.filter_bar, false); // 4 rows < 6
  });

  test("re-applies contract locks", () => {
    const p = compilePolicy("mission_control");
    const out = tidy({ layout: "data_grid", design: { aesthetic: "frosted_glass", corners: "pill" }, summary_strip: false, filter_bar: false, primary: "title" }, desc, rows, p);
    assert.equal(out.design.aesthetic, "cyber_terminal");
    assert.equal(out.design.corners, "sharp");
    assert.equal(out.summary_strip, true);
    assert.equal(out.filter_bar, true);
  });

  test("rejects unknown design values and unique-per-row groupings", () => {
    const out = tidy({ layout: "cards", design: { aesthetic: "vaporwave" }, primary: "title", badge: "id", group_by: "id" }, desc, rows);
    assert.equal(out.design.aesthetic, core.DEFAULT_DESIGN.aesthetic);
    assert.equal(out.badge, NONE);
    assert.equal(out.group_by, NONE);
  });

  test("tabs/kanban get a category, or fall back", () => {
    assert.equal(tidy({ layout: "kanban", primary: "title", group_by: NONE }, desc, rows).group_by, "status");
    const plain = prep([{ a: "x1", b: 1 }, { a: "x2", b: 2 }, { a: "x3", b: 3 }]);
    const out = tidy({ layout: "tabs", primary: "a", group_by: NONE }, plain.desc, plain.rows);
    assert.ok(!["tabs", "kanban"].includes(out.layout));
  });

  test("dedupes and caps columns, drops unknown keys", () => {
    const out = tidy({ layout: "data_grid", primary: "title", columns: ["title", "title", "nope", "id", "status", "severity", "votes", "submitted", "shot"] }, desc, rows);
    assert.deepEqual(out.columns, ["title", "id", "status", "severity", "votes", "submitted"]);
  });

  test("without schemaMode, slot-like values are not decoded", () => {
    const slotKeyed = prep([{ f0: "a", f1: 1 }, { f0: "b", f1: 2 }]);
    const out = tidy({ layout: "cards", primary: "f0", metric_field: "f1", columns: ["f0", "f1"] }, slotKeyed.desc, slotKeyed.rows);
    assert.equal(out.primary, "f0");
    assert.equal(out.metric_field, "f1");
  });
});

suite("heuristic", () => {
  const all = (d) => layoutSchema(d.desc, null, { schemaMode: "exact" }).properties;

  test("picks layouts from the data", () => {
    assert.equal(heuristic(prep(BUGS).desc, prep(BUGS).rows).layout, "carousel");      // images
    assert.equal(heuristic(prep(RUNS).desc, prep(RUNS).rows).layout, "data_grid");     // numbers
    const notes = prep(NOTES);
    assert.equal(heuristic(notes.desc, notes.rows).layout, "split_panel");             // long text, < 5 rows
    const kan = prep([
      { task: "a", status: "todo" }, { task: "b", status: "done" }, { task: "c", status: "todo" }, { task: "d", status: "doing" },
    ]);
    const k = heuristic(kan.desc, kan.rows);
    assert.equal(k.layout, "kanban");
    assert.equal(k.group_by, "status");
  });

  test("output always fits the exact schema", () => {
    for (const data of [BUGS, RUNS, NOTES]) {
      const d = prep(data), spec = heuristic(d.desc, d.rows), s = all(d);
      assert.ok(s.layout.enum.includes(spec.layout));
      for (const k of ["primary", "secondary", "badge", "image", "date", "metric_field", "sort_by", "group_by"]) {
        assert.ok(s[k].enum.includes(spec[k]), `${k}=${spec[k]}`);
      }
      assert.deepEqual(Object.keys(spec).sort(), Object.keys(layoutSchema(d.desc).properties).sort());
    }
  });

  test("respects contract locks and preferred layouts", () => {
    const d = prep(BUGS);
    const glass = heuristic(d.desc, d.rows, compilePolicy("spatial_glass"));
    assert.equal(glass.layout, "carousel");
    assert.equal(glass.design.surface, "glass");
    assert.equal(glass.summary_strip, true);
    const noCarousel = heuristic(d.desc, d.rows, compilePolicy("swiss_brutalist"));
    assert.notEqual(noCarousel.layout, "carousel");
    assert.deepEqual(noCarousel.design.corners, "sharp");
  });

  test("can prefer a custom component", () => {
    const r = createRegistry({ chart: { description: "Bar chart", render: stub } });
    const c = defineContract({ id: "charts", locks: { preferredLayouts: ["chart", "data_grid"] } });
    const d = prep(RUNS);
    assert.equal(heuristic(d.desc, d.rows, c, { registry: r }).layout, "chart");
    assert.equal(heuristic(d.desc, d.rows, c).layout, "data_grid");
  });

  test("accepts a row count instead of rows", () => {
    const d = prep(RUNS);
    assert.deepEqual(heuristic(d.desc, d.rows.length), heuristic(d.desc, d.rows));
  });
});

suite("core barrel", () => {
  test("exports the public API", () => {
    for (const name of [
      "parseLoose", "findRows", "flatten", "normalize", "isImage", "isDate", "describe", "forModel", "prepare", "schemaSignature",
      "LAYOUTS", "AESTHETICS", "SURFACES", "DENSITIES", "CORNERS", "TYPOGRAPHIES", "ACCENT_MODES", "DEFAULT_DESIGN",
      "STYLE_CONTRACTS", "compilePolicy", "summarizeLocks", "defineContract", "hashPolicy",
      "createRegistry", "NONE", "MAX_SLOTS", "SLOT_IDS", "encodePositional", "decodePositional", "layoutSchema", "prompt", "tidy", "heuristic", "STYLES",
    ]) assert.ok(name in core, name);
    assert.deepEqual([...BUILTIN_LAYOUTS], [...LAYOUTS]);
  });
});

// ---- review regressions ----------------------------------------------------------------

suite("design-token sanitization", () => {
  test("colors: hex, rgb/hsl functions and keywords only", () => {
    for (const ok of ["#0af", "#ff3366", "#ff336680", "rgb(1, 2, 3)", "rgba(1 2 3 / 50%)", "hsl(120deg 50% 50%)", "hsla(1, 2%, 3%, 0.5)", "red", "transparent", "currentColor"]) {
      assert.equal(sanitizeToken("--ds-accent", ok), ok, ok);
      assert.equal(sanitizeToken("--ds-bg", ok), ok, ok);
    }
    for (const bad of ["url(x)", "url(javascript:alert(1))", "expression(alert(1))", "red;} body{display:none", "linear-gradient(red, blue)",
      "#12", "rgb(url(x))", "@import 'x'", "<b>", "var(--x)", "notacolor", "rgb(1,2,3);x:y", "#fff /* x */"]) {
      assert.equal(sanitizeToken("--ds-accent", bad), null, bad);
      assert.equal(sanitizeToken("--ds-bg", bad), null, bad);
    }
  });

  test("lengths, enums and the zebra flag", () => {
    assert.equal(sanitizeToken("--ds-border-w", "2px"), "2px");
    assert.equal(sanitizeToken("--ds-border-w", 3), "3px");
    assert.equal(sanitizeToken("--ds-blur", "1.5rem"), "1.5rem");
    assert.equal(sanitizeToken("--ds-blur", "0"), "0");
    for (const bad of ["2", "-1px", "2vw", "calc(1px + 1px)", "2px;", "red", "1e3px"]) assert.equal(sanitizeToken("--ds-border-w", bad), null, bad);
    for (const ok of ["none", "uppercase", "lowercase", "capitalize"]) assert.equal(sanitizeToken("--ds-eyebrow-transform", ok), ok);
    assert.equal(sanitizeToken("--ds-eyebrow-transform", "full-width"), null);
    assert.equal(sanitizeToken("--ds-zebra", "1"), "1");
    assert.equal(sanitizeToken("--ds-zebra", "0"), "0");
    assert.equal(sanitizeToken("--ds-zebra", "true"), null);
  });

  test("other --ds-* tokens take plain values; other names never pass", () => {
    assert.equal(sanitizeToken("--ds-gap", "12px"), "12px");
    assert.equal(sanitizeToken("--ds-weight", 600), "600");
    assert.equal(sanitizeToken("--ds-font-style", "italic"), "italic");
    assert.equal(sanitizeToken("--ds-gap", "calc(1px)"), null);
    assert.equal(sanitizeToken("--ds-gap", "url(x)"), null);
    assert.equal(sanitizeToken("--evil", "1"), null);
    assert.equal(sanitizeToken("color", "red"), null);
    assert.equal(sanitizeToken("--ds-gap", { toString: () => "1px" }), null);
  });

  test("compilePolicy and defineContract both sanitize", () => {
    const raw = { id: "raw", locks: {}, tokens: { "--ds-accent": "url(https://evil.test/x)", "--ds-bg": "#000", "--ds-blur": "4px; x: y" } };
    assert.deepEqual(compilePolicy(raw).tokens, { "--ds-bg": "#000" });
    const c = defineContract({ id: "acme", tokens: { "--ds-accent": "expression(alert(1))", "--ds-border-w": "3px", "--ds-zebra": "2" } });
    assert.deepEqual(c.tokens, { "--ds-border-w": "3px" });
    assert.deepEqual(compilePolicy(c, "accent: #ff3366").tokens, { "--ds-border-w": "3px", "--ds-accent": "#ff3366" });
  });
});

suite("hard layout locks", () => {
  const noImages = () => prep(RUNS);

  test("allowed and forbidden locks always both apply", () => {
    const { desc } = noImages();
    const c = defineContract({ id: "both", locks: { allowedLayouts: ["data_grid", "cards", "accordion"], forbiddenLayouts: ["cards"] } });
    assert.deepEqual(layoutChoices(desc, c, { schemaMode: "exact" }), ["accordion", "data_grid"]);
    assert.deepEqual(layoutSchema(desc, c).properties.layout.enum, ["accordion", "data_grid"]);
  });

  test("an empty intersection throws a ContractError (a RangeError), never offers other layouts", () => {
    const { desc, rows } = noImages();
    const gallery = defineContract({ id: "gallery_only", locks: { allowedLayouts: ["gallery"] } });
    for (const run of [
      () => layoutChoices(desc, gallery, { schemaMode: "exact" }),
      () => layoutSchema(desc, gallery, { schemaMode: "exact" }),
      () => layoutSchema(desc, gallery),
      () => heuristic(desc, rows, gallery),
      () => tidy({ layout: "cards" }, desc, rows, gallery),
      () => finalizeSpec({ layout: "gallery" }, desc, rows, gallery),
      () => prompt(desc, rows, "", gallery),
    ]) {
      assert.throws(run, (e) => e instanceof ContractError && e instanceof RangeError && /no eligible layouts/.test(e.message) && /gallery_only/.test(e.message));
    }
    // Forbidding everything the data allows is just as empty.
    const forbidAll = defineContract({ id: "nothing", locks: { forbiddenLayouts: [...LAYOUTS] } });
    assert.throws(() => layoutSchema(desc, forbidAll), ContractError);
    assert.throws(() => heuristic(desc, rows, forbidAll), ContractError);
    // A lock naming no known layout is empty too.
    assert.throws(() => layoutSchema(desc, defineContract({ id: "typo", locks: { allowedLayouts: ["grid"] } })), ContractError);
  });

  test("the positional schema stays dataset-independent when the contract fits", () => {
    const c = defineContract({ id: "gallery_only", locks: { allowedLayouts: ["gallery"] } });
    const withImages = prep(BUGS).desc;
    assert.deepEqual(layoutSchema(withImages, c).properties.layout.enum, ["gallery"]);
    assert.deepEqual(layoutSchema(null, c).properties.layout.enum, ["gallery"]);
  });

  test("tabs/kanban without a category keep a contract-allowed layout instead of falling back to cards", () => {
    const rows = Array.from({ length: 4 }, (_, i) => ({ title: `t${i}`, lane: `lane${i}` }));
    const { desc } = prep(rows);
    const c = defineContract({ id: "tabs_only", locks: { allowedLayouts: ["tabs"] } });
    const out = tidy({ layout: "tabs", group_by: "none" }, desc, rows, c);
    assert.equal(out.layout, "tabs");
  });
});

suite("CSV with quoted line breaks", () => {
  test("a quoted cell may span lines and hold separators and quotes", () => {
    const csv = 'name,notes,n\nA,"line one\nline two, with comma",1\r\nB,"say ""hi""",2\n\nC,plain,3\n';
    const { rows } = prepare(csv);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[0], { name: "A", notes: "line one\nline two, with comma", n: 1 });
    assert.equal(rows[1].notes, 'say "hi"');
    assert.equal(rows[2].name, "C");
    assert.deepEqual(core.csvRecords('a\tb\n"x\ny"\t2', "\t"), [["a", "b"], ["x\ny", "2"]]);
  });
});

suite("schemaSignature is unambiguous", () => {
  test("keys holding the old delimiters cannot forge another shape", () => {
    const f = (key, kind = "number") => ({ key, kind, distinct: 1, filled: 3, sample: "1" });
    const merged = [f("x\u0001number\u0001one\u0002y")];
    const split = [f("x"), f("y")];
    assert.notEqual(schemaSignature(merged), schemaSignature(split));
    assert.notEqual(schemaSignature([f("a|b")]), schemaSignature([f("a"), f("b")]));
    assert.notEqual(schemaSignature([f('a","number')]), schemaSignature([f("a")]));
  });
});

suite('a field literally named "none"', () => {
  const rows = [
    { none: "Alpha", size: 3, status: "open" },
    { none: "Beta", size: 5, status: "fixed" },
    { none: "Gamma", size: 8, status: "open" },
  ];
  const { desc } = prepare(structuredClone(rows));

  test("its slot decodes to the field; only a literal none is absent", () => {
    const slot = encodePositional(desc).keyToSlot.none;
    assert.equal(slot, "f0");
    const out = decodePositional({ primary: slot, columns: [slot, "f1"], badge: "none", sort_by: "none" }, desc);
    assert.equal(out.primary, "none");
    assert.deepEqual(out.columns, ["none", "size"]);
    assert.equal(out.badge, NONE);
    assert.equal(out.sort_by, NONE);
  });

  test("toPositional maps the field back to its slot in primary and columns", () => {
    const pos = toPositional({ primary: "none", columns: ["none", "size"], badge: "none" }, desc);
    assert.equal(pos.primary, "f0");
    assert.deepEqual(pos.columns, ["f0", "f1"]);
    assert.equal(pos.badge, NONE);
  });

  test("finalizeSpec keeps it as the primary field with a column", () => {
    const spec = finalizeSpec({ layout: "cards", primary: "f0", columns: [], badge: "none" }, desc, rows, null);
    assert.equal(spec.primary, "none");
    assert.deepEqual(spec.columns, ["none"]);
  });
});

// ---- package exports & published types ---------------------------------------------------

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const SUBPATHS = { ".": "index", "./core": "core", "./components": "components", "./webgpu": "webgpu", "./react": "react" };

// Names a declaration file exports, following `export * from "./x.js"`.
function declaredNames(file, seen = new Set()) {
  if (seen.has(file)) return new Set();
  seen.add(file);
  const text = readFileSync(file, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const names = new Set();
  for (const [, n] of text.matchAll(/^export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:function|const|let|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm)) names.add(n);
  for (const [, list] of text.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of list.split(",")) {
      const m = part.trim().match(/(?:^|\sas\s+)([A-Za-z_$][\w$]*)$/);
      if (m) names.add(m[1]);
    }
  }
  if (/^export\s+default\s/m.test(text)) names.add("default");
  for (const [, rel] of text.matchAll(/^export\s+\*\s+from\s+["']([^"']+)["']/gm)) {
    for (const n of declaredNames(join(dirname(file), rel.replace(/\.js$/, ".d.ts")), seen)) names.add(n);
  }
  return names;
}

suite("published types", () => {
  test("every export subpath has its own declaration file", () => {
    for (const [sub, name] of Object.entries(SUBPATHS)) {
      const entry = PKG.exports[sub];
      assert.equal(entry.types, `./types/${name}.d.ts`, sub);
      assert.ok(existsSync(join(ROOT, entry.types)), entry.types);
      assert.ok(existsSync(join(ROOT, entry.import)), entry.import);
    }
    assert.equal(PKG.types, "./types/index.d.ts");
  });

  test("each declaration file declares every runtime export of its subpath", async () => {
    for (const [sub, name] of Object.entries(SUBPATHS)) {
      if (sub === "./react") continue; // imports "react"; checked from source below
      const mod = await import(join(ROOT, PKG.exports[sub].import));
      const declared = declaredNames(join(ROOT, "types", `${name}.d.ts`));
      const missing = Object.keys(mod).filter((k) => !declared.has(k));
      assert.deepEqual(missing, [], `${sub}: undeclared runtime exports`);
    }
    // The React module needs React at runtime; read its exports from source.
    const reactSrc = readFileSync(join(ROOT, "src", "react", "index.js"), "utf8");
    const reactNames = [...reactSrc.matchAll(/^export\s+(?:const|function|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
    if (/^export\s+default\s/m.test(reactSrc)) reactNames.push("default");
    const reactDeclared = declaredNames(join(ROOT, "types", "react.d.ts"));
    assert.deepEqual(reactNames.filter((n) => !reactDeclared.has(n)), [], "./react: undeclared runtime exports");
    for (const n of ["GenUI", "useGenUI", "default", "GenUIProps"]) assert.ok(reactDeclared.has(n), n);
  });

  test("the root barrel has no ambiguous star exports", async () => {
    const root = await import(join(ROOT, "src", "index.js"));
    for (const sub of ["./core", "./components", "./webgpu"]) {
      const mod = await import(join(ROOT, PKG.exports[sub].import));
      for (const k of Object.keys(mod)) assert.ok(k in root, `${k} (from ${sub}) is missing from the root barrel`);
    }
    assert.equal(root.NONE, "none");
    assert.equal(root.hashString, core.hashString);
    assert.equal(root.LAYOUTS, core.LAYOUTS);
    assert.equal(root.STYLES, core.STYLES);
    assert.equal(typeof root.sanitizeToken, "function");
    assert.equal(typeof root.createGenUI, "function");
  });

  // Runs only where TypeScript is available (TSC=/path/to/tsc, a local
  // install, or the npx cache); skipped otherwise.
  test("declarations pass strict tsc for a consumer", (t) => {
    const tsc = findTsc();
    if (!tsc) return t.skip("TypeScript not found (set TSC=/path/to/typescript/bin/tsc)");
    const dir = mkdtempSync(join(tmpdir(), "miniui-types-"));
    try {
      mkdirSync(join(dir, "node_modules", "@types", "react"), { recursive: true });
      symlinkSync(ROOT, join(dir, "node_modules", "miniui-gen"), "dir");
      writeFileSync(join(dir, "package.json"), '{"type":"module"}');
      writeFileSync(join(dir, "node_modules", "@types", "react", "package.json"), '{"name":"@types/react","version":"18.0.0","types":"index.d.ts"}');
      writeFileSync(join(dir, "node_modules", "@types", "react", "index.d.ts"), REACT_TYPES_STUB);
      writeFileSync(join(dir, "consumer.ts"), CONSUMER_TS);
      for (const [module, moduleResolution] of [["node16", "node16"], ["esnext", "bundler"]]) {
        writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
          compilerOptions: {
            strict: true, noEmit: true, target: "es2022", module, moduleResolution, lib: ["es2022", "dom"],
            skipLibCheck: false, preserveSymlinks: true, noUncheckedIndexedAccess: true, types: [],
          },
          files: ["consumer.ts"],
        }));
        const r = spawnSync(process.execPath, [tsc, "-p", dir], { encoding: "utf8" });
        assert.equal(r.status, 0, `${moduleResolution}:\n${r.stdout}${r.stderr}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function findTsc() {
  if (process.env.TSC && existsSync(process.env.TSC)) return process.env.TSC;
  try { return createRequire(join(ROOT, "package.json")).resolve("typescript/bin/tsc"); } catch {}
  const npx = join(homedir(), ".npm", "_npx");
  if (existsSync(npx)) {
    for (const d of readdirSync(npx)) {
      const p = join(npx, d, "node_modules", "typescript");
      if (!existsSync(join(p, "bin", "tsc"))) continue;
      const major = Number(JSON.parse(readFileSync(join(p, "package.json"), "utf8")).version.split(".")[0]);
      if (major === 5) return join(p, "bin", "tsc");
    }
  }
  return null;
}

// Just enough of @types/react for miniui-gen/react's declarations.
const REACT_TYPES_STUB = `
export type Key = string | number;
export interface RefObject<T> { readonly current: T | null }
export type RefCallback<T> = { bivarianceHack(instance: T | null): void }["bivarianceHack"];
export type Ref<T> = RefCallback<T> | RefObject<T> | null;
export interface RefAttributes<T> { ref?: Ref<T>; key?: Key | null }
export type ReactNode = string | number | boolean | null | undefined | ReactElement | ReactNode[];
export interface ReactElement { type: unknown; props: unknown; key: Key | null }
export interface CSSProperties { [k: string]: string | number | undefined }
export interface DOMAttributes<T> { children?: ReactNode; onClick?: (e: unknown) => void; onSelect?: (e: unknown) => void; onError?: (e: unknown) => void }
export interface HTMLAttributes<T> extends DOMAttributes<T> { className?: string; id?: string; style?: CSSProperties; title?: string }
export interface ExoticComponent<P = {}> { (props: P): ReactNode; readonly $$typeof: symbol }
export interface ForwardRefExoticComponent<P> extends ExoticComponent<P> { displayName?: string }
export function createElement(type: unknown, props?: unknown, ...children: ReactNode[]): ReactElement;
`;

const CONSUMER_TS = `
import { createGenUI, NONE, LAYOUTS, STYLES, hashString, sanitizeToken, ContractError, renderSpec, GenUIEngine, SpecCache, type GenerateResult, type Policy, type RenderHandle } from "miniui-gen";
import * as core from "miniui-gen/core";
import { renderSpec as rs, GenUIElement, registerGenUIElement, type RenderOptions } from "miniui-gen/components";
import { createEngine, hashString as cacheHash, type EngineStatus } from "miniui-gen/webgpu";
import GenUIDefault, { GenUI, useGenUI, type GenUIProps } from "miniui-gen/react";
import { createElement } from "react";

const none: "none" = NONE;
const l: string[] = LAYOUTS; const s: string[] = STYLES;
const h: string = hashString("x") + cacheHash("y");
const tok: string | null = sanitizeToken("--ds-accent", "#fff");
const ui = createGenUI({ contract: "swiss_brutalist", engine: { remoteFallback: async () => ({ layout: "cards" }) } });
const { desc, rows } = ui.prepare("[]");
const spec = ui.heuristic(desc, rows);
try { core.layoutSchema(desc, core.defineContract({ id: "x", locks: { allowedLayouts: ["gallery"] } })); }
catch (e) { if (e instanceof ContractError) { const f: string[] | undefined = e.forbiddenLayouts; void f; } }
const host = document.createElement("div");
const handle: RenderHandle = renderSpec(spec, rows, host, {
  policy: ui.contract,
  onSelect: (row, i) => { void row; void i; },
  onNavigate: (d) => { const u: string = d.url; void u; },
});
handle.setStatus({ text: "x", state: "model" });
const legacy: RenderHandle = rs(spec, rows, host, ui.contract as Policy);
const opts: RenderOptions = { actions: [{ id: "open", label: "Open", onClick: (r, i) => void [r, i] }] };
const links = core.rowLinks(rows[0]);
const resolved = core.resolveCrosslink("https://example.com/api/1");
void [links, resolved];
const prepared = core.prepare("[]", {
  nullish: [], baseUrl: "https://x.example/",
  fields: { a: { sensitive: true, hidden: false, priority: 2, kind: "short text", format: "id", label: "A", type: "string" } },
  links: { a: "/u/{value}" },
});
const fmts: Record<string, string> = prepared.formats;
const fmt: core.FieldFormat | null = core.inferFieldFormat("price", [1]);
const tmpl: string | null = core.fillLinkTemplate("/u/{value}", 1, "https://x.example");
const rc = core.resolveCrosslink(["/a"], { baseUrl: "https://x.example", allowOrigins: ["https://x.example"], allowUrl: (u: URL) => u.protocol === "https:", credentials: "omit" });
rc.then((r) => { const n: number = r.fetchedUrls; void n; });
const num: number | null = core.parseNumericText("1,204");
void [fmts, fmt, tmpl, num, core.inferFormats([], { a: { format: "id" } }), core.repairLooseJson("{}"), core.prepare("[]", { links: "a:/u/{value}" })];
async function engine() {
  const e = new GenUIEngine({ cache: new SpecCache({ memoryOnly: true }) });
  const ok: boolean = await e.hasWebGPU();
  const fresh: boolean = await e.hasWebGPU({ fresh: true });
  const again: GenerateResult = await e.generate({ desc, rows, cache: "reload" });
  const again2: GenerateResult = await e.generate({ desc, bypassCache: true });
  void [fresh, again, again2, createEngine({ queueTimeoutMs: 60_000, loadTimeoutMs: 1 })];
  const st: EngineStatus = await e.load();
  const r: GenerateResult = await e.generate({ desc, rows });
  const peek: GenerateResult | null = await e.peekCache({ desc });
  const flags: [boolean, boolean, string | null, string] = [e.ready, e.hasRemoteFallback, e.modelId, e.status.state];
  e.dispose();
  void [ok, st, r, peek, flags, createEngine()];
}
const cls = registerGenUIElement("my-ui");
const g = document.createElement("gen-ui");
const g2: GenUIElement = g;
g.policy = ui.contract; g.engine = createEngine(); g.data = [{ a: 1 }];
g.addEventListener("genui:select", (ev) => { const i: number = ev.detail.index; void i; });
g.addEventListener("genui:navigate", (ev) => { const u: string[] = ev.detail.urls; void u; });
g.addEventListener("genui:error", (ev) => { const p: string = ev.detail.phase; void p; });
const props: GenUIProps = { data: [], contract: core.defineContract({ id: "acme" }), className: "x",
  onSelect: (d) => { const row: Record<string, unknown> = d.row; const i: number = d.index; void [row, i]; },
  onNavigate: (d) => { const f: string = d.field; void f; } };
const el = createElement(GenUI, props);
const el2 = createElement(GenUIDefault, { hint: "x" });
function Hook() { const { ref, element, spec: sp } = useGenUI({ data: [] }); void [ref, element, sp]; return null; }
void [none, l, s, h, tok, legacy, opts, engine, cls, g2, el, el2, Hook];
// @ts-expect-error onSelect's detail is { row, index }
const bad: GenUIProps = { onSelect: (d: string) => d };
void bad;
`;
