// Synthetic datasets, each shaped like something a backend of Arda's returns.
// No real records: the shapes matter, not the content.

const thumb = (hue, label) =>
  "data:image/svg+xml;utf8," + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">` +
    `<rect width="320" height="180" fill="hsl(${hue},45%,35%)"/>` +
    `<rect x="20" y="20" width="280" height="140" fill="none" stroke="white" stroke-opacity=".4"/>` +
    `<text x="30" y="100" font-family="monospace" font-size="20" fill="white">${label}</text></svg>`);

export const SAMPLES = {
  "Reliquary search": {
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
};
