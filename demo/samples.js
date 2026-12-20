// Demo datasets for the miniui-gen playground: six synthetic samples shaped like
// real backend responses (no real records), eight live public APIs with CORS and
// no key, and five broken inputs that the core's prepare() has to repair.

const thumb = (hue, label) =>
  "data:image/svg+xml;utf8," + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">` +
    `<rect width="320" height="180" fill="hsl(${hue},45%,35%)"/>` +
    `<rect x="20" y="20" width="280" height="140" fill="none" stroke="white" stroke-opacity=".4"/>` +
    `<text x="30" y="100" font-family="monospace" font-size="20" fill="white">${label}</text></svg>`);

export const SAMPLES = {
  "Notes search (synthetic)": {
    query: "rehearsal notes",
    results: [
      { id: "m-101", title: "Rehearsal, March: the second riff", score: 0.91, route: "domain:music",
        text: "Tuned down to B for the new song. The second riff only works if the drums leave the downbeat open; we tried it three ways and kept the sparse one. Bass doubles the guitar an octave down from bar 9.",
        metadata: { domain: "music", hall: "studio", room: "rehearsal", topic: "riffs" } },
      { id: "m-102", title: "Studio booking and the drum sound", score: 0.84, route: "domain:music",
        text: "The room has a short decay; close mics on the toms and one ribbon overhead gave the most natural kit. Booked two days; the second day was all vocals.",
        metadata: { domain: "music", hall: "studio", room: "recording", topic: "drums" } },
      { id: "m-103", title: "Set list for the winter show", score: 0.77, route: "global",
        text: "Open with the slow one, keep the two fast songs together in the middle, end on the long instrumental. Forty-five minutes including tuning breaks.",
        metadata: { domain: "music", hall: "live", room: "shows", topic: "setlist" } },
      { id: "m-104", title: "Notes on the lyrics' meter", score: 0.69, route: "global",
        text: "Every verse line has eleven syllables, which fights the 6/8 riff. Either drop a syllable per line or let the vocal lag a beat behind the guitar.",
        metadata: { domain: "music", hall: "writing", room: "lyrics", topic: "meter" } },
    ],
  },

  "Amiga test matrix": [
    { script: "end.script", machine: "FS-UAE", variant: "stock", start: "cli", passes: 6412, late: 0, worst_lines: 557, budget_lines: 626, equal_to_host: true },
    { script: "end.script", machine: "FS-UAE", variant: "fast", start: "cli", passes: 6412, late: 0, worst_lines: 276, budget_lines: 313, equal_to_host: true },
    { script: "cpu.script", machine: "FS-UAE", variant: "stock", start: "cli", passes: 15890, late: 434, worst_lines: 895, budget_lines: 626, equal_to_host: true },
    { script: "cpu.script", machine: "Copperline", variant: "stock", start: "cli", passes: 15890, late: 642, worst_lines: 902, budget_lines: 626, equal_to_host: true },
    { script: "season.script", machine: "FS-UAE", variant: "stock", start: "icon", passes: 9026, late: 12, worst_lines: 1004, budget_lines: 626, equal_to_host: true },
    { script: "season.script", machine: "Copperline", variant: "fast", start: "cli", passes: 9026, late: 0, worst_lines: 488, budget_lines: 313, equal_to_host: true },
  ],

  "Beta bug reports": [
    { id: "bug-31", game: "Studs Up", title: "Ball passes through the goalpost", status: "open", severity: "high", reporter: "tester-a", screenshot: thumb(200, "goalpost"), submitted: "2026-11-28" },
    { id: "bug-32", game: "Studs Up", title: "Menu text overlaps on 1366x768", status: "open", severity: "low", reporter: "tester-b", screenshot: thumb(30, "menu 1366"), submitted: "2026-11-28" },
    { id: "bug-33", game: "Heliobane", title: "Boss music keeps playing after death", status: "fixed", severity: "medium", reporter: "tester-a", screenshot: thumb(280, "boss room"), submitted: "2026-11-29" },
    { id: "bug-34", game: "Aldith", title: "Card back shows the wrong suit", status: "open", severity: "medium", reporter: "tester-c", screenshot: thumb(120, "card back"), submitted: "2026-11-30" },
    { id: "bug-35", game: "Heliobane", title: "Controller disconnect freezes the pause menu", status: "open", severity: "high", reporter: "tester-d", screenshot: thumb(340, "pause"), submitted: "2026-12-01" },
  ],

  "Release history": [
    { date: "2026-09-08", version: "0.4.0", summary: "Renamed from mem0-chat-proxy; compiled synthesis layer", breaking: false },
    { date: "2026-09-20", version: "0.5.0", summary: "OAuth 2.1 shim with rotating refresh tokens", breaking: true },
    { date: "2026-10-03", version: "0.5.1", summary: "OpenAI search/fetch JSON contract fix", breaking: false },
    { date: "2026-11-11", version: "0.5.2", summary: "November audit: hashed token stores, upload write-ahead", breaking: true },
    { date: "2026-12-01", version: "0.5.3", summary: "MCP Apps search view", breaking: false },
  ],

  "Architecture FAQ": [
    { question: "How does XGrammar prevent hallucinated components?", category: "Runtime", read_minutes: 2,
      answer: "WebLLM compiles the per-dataset JSON schema into a token mask before generation starts. Every layout, design token, and data key slot is an explicit enum, so invalid keys or unknown widgets cannot be emitted." },
    { question: "Why enforce styles in both the system prompt and the schema?", category: "Design Systems", read_minutes: 3,
      answer: "Small local models (0.6B–1.7B) can drift under long prose instructions. Compiling host style contracts into schema locks guarantees non-negotiable rules (like sharp corners, surface physics, or forbidden layouts) while leaving unconstrained choices to the model." },
    { question: "What did GPT-6.3 Astra's Q4 recovery change?", category: "Weights", read_minutes: 4,
      answer: "Max-abs per-group quantization ignores activation energy imbalance across channels (up to 1,494x in layer 27). Weighted scale search plus Hessian error compensation reduced projection error by 81% in the exact same MLC q4f16_1 format." },
    { question: "Is any record HTML ever injected into the DOM?", category: "Security", read_minutes: 1,
      answer: "No. Every record field is written exclusively through textContent, and image sources are validated to http(s) or data:image URLs before creating an img element." },
    { question: "How do companion panels like KPI strips and filter bars work?", category: "MiniUI", read_minutes: 2,
      answer: "The model toggles summary_strip and filter_bar and picks a metric_field. The renderer computes live aggregates, proportional meters, search filtering, and facet pills deterministically in the browser." },
  ],

  "Sprint issue board": [
    { id: "UI-41", title: "Keyboard navigation in carousel & tabs", status: "Done", priority: "high", owner: "arda", points: 5, area: "MiniUI" },
    { id: "UI-42", title: "Compile system-prompt style locks into XGrammar", status: "Done", priority: "high", owner: "arda", points: 8, area: "Styles" },
    { id: "ML-18", title: "Activation-aware Q4 recovery for 1.7B LoRA", status: "In Review", priority: "high", owner: "astra", points: 13, area: "Weights" },
    { id: "ML-19", title: "Full 102-prompt Colab GPU benchmark for WSP", status: "Blocked", priority: "medium", owner: "astra", points: 8, area: "Weights" },
    { id: "UI-45", title: "Inline proportional metric bars in data grid", status: "In Progress", priority: "medium", owner: "arda", points: 3, area: "MiniUI" },
    { id: "UI-46", title: "Re-train 1.7B LoRA on new MiniUI + 6-axis schema", status: "Backlog", priority: "medium", owner: "arda", points: 13, area: "Training" },
  ],
};

// Public JSON APIs with CORS, no key. Fetched by the browser, as they are.
export const SOURCES = {
  "Star Wars people (SWAPI)": "https://swapi.dev/api/people/",
  // www. host: the bare swapi.tech domain redirects without CORS headers.
  "Star Wars films (swapi.tech)": "https://www.swapi.tech/api/films",
  "Studio Ghibli films": "https://ghibliapi.vercel.app/films",
  "Rick and Morty characters": "https://rickandmortyapi.com/api/character",
  "TV shows (TVmaze)": "https://api.tvmaze.com/shows?page=1",
  "Books: “dune” (Open Library)": "https://openlibrary.org/search.json?q=dune&limit=20",
  "Pokémon (PokeAPI)": "https://pokeapi.co/api/v2/pokemon?limit=30",
  // Open-Meteo's own documentation example location.
  "Weather, hourly (Open-Meteo)": "https://api.open-meteo.com/v1/forecast?latitude=52.52&longitude=13.41&hourly=temperature_2m,precipitation_probability,wind_speed_10m&forecast_days=2",
};

// Broken or awkward data, as text: the page's parser has to cope.
export const BROKEN = {
  "Broken: loose JSON (comments, quotes, commas)": `[
  // exported by hand from a spreadsheet
  { name: 'Kara Toprak', year: 1997, label: 'self-released', tracks: 9, },
  { name: 'Demo II', year: 1996, label: None, tracks: 'n/a', },
  { name: "Live in Kadıköy", year: '2001', label: "Hammer", tracks: 12, notes: 'bootleg, poor sound' },
]`,
  "Broken: CSV with text numbers": `city,population,area_km2,founded,capital
Tokyo,"14,094,034",2194,1457,yes
Istanbul,"15,655,924",5343,-660,no
Reykjavik,139875,273,874,yes
Kyoto,unknown,827,794,no
Ankara,"5,803,482",24521,unknown,yes`,
  "Broken: JSON lines log": `{"ts":"2026-12-01T10:00:02Z","level":"info","msg":"server started","ms":12}
{"ts":"2026-12-01T10:00:09Z","level":"warn","msg":"slow query on memories","ms":1840}
{"ts":"2026-12-01T10:01:13Z","level":"error","msg":"qdrant unreachable, retrying","ms":5003}
{"ts":"2026-12-01T10:01:20Z","level":"info","msg":"qdrant back","ms":7}
{"ts":"2026-12-01T10:02:44Z","level":"warn","msg":"rate limit hit for client 3","ms":0}`,
  "Broken: cryptic keys": `[{"f1":"Nausicaä of the Valley of the Wind","f2":1984,"f3":"Hayao Miyazaki","f4":117,"f5":7.9},
 {"f1":"Castle in the Sky","f2":1986,"f3":"Hayao Miyazaki","f4":124,"f5":8.0},
 {"f1":"Grave of the Fireflies","f2":1988,"f3":"Isao Takahata","f4":89,"f5":8.5},
 {"f1":"Only Yesterday","f2":1991,"f3":"Isao Takahata","f4":118,"f5":7.6},
 {"f1":"Whisper of the Heart","f2":1995,"f3":"Yoshifumi Kondō","f4":111,"f5":7.9}]`,
  "Broken: ragged rows, HTML, nulls": `{"page":1,"payload":{"entries":[
 {"id":7,"title":"<b>Moonwyrm</b> — demo build","status":"OK","size":"512 MB","updated":"2026-11-02"},
 {"id":8,"title":"Pharmakon","status":"ok","updated":null,"tags":["alchemy","sim"]},
 {"id":9,"title":"Heliobane <i>(Amiga)</i>","status":"FAILED","size":"1.2 GB","updated":"2026-11-20","error":"chip RAM exhausted"},
 {"id":10,"status":"ok","size":"88 MB","updated":"yesterday"},
 {"id":"11","title":"Studs Up","status":"ok","size":"2 GB","updated":"2026-11-30"}]}}`,
};
