# miniui-gen

[![CI](https://github.com/c0ze/genui-webgpu/actions/workflows/ci.yml/badge.svg)](https://github.com/c0ze/genui-webgpu/actions/workflows/ci.yml)
[![Pages](https://github.com/c0ze/genui-webgpu/actions/workflows/pages.yml/badge.svg)](https://c0ze.github.io/genui-webgpu/)

Your backend returns plain JSON. `miniui-gen` turns it into an interactive UI
in the browser. A small model on the viewer's GPU (WebLLM on WebGPU) picks the
component, the fields and the design tokens; a JSON grammar makes sure it can
only pick things that exist and that your design system allows. Nothing leaves
the machine and nothing is billed per view.

**Live demo: <https://c0ze.github.io/genui-webgpu/>**

- **Instant first frame.** Deterministic rules draw a view at once. The model's
  answer replaces it when it arrives, and the rules stay if the model fails.
- **On-brand by construction.** A style contract is compiled into both the
  system prompt and the grammar, so even a 1.7B model cannot emit a forbidden
  layout or corner radius.
- **10 interactive components** (carousel, accordion, tabs, split panel,
  kanban, bento, data grid, timeline, cards, gallery) plus a KPI strip, a filter
  bar and inline metric bars, your own components next to them, and an optional
  zero-dependency SVG charts pack (bar, line, distribution).
- **Hypermedia.** Links between records (`/people/1/`, `homeworld`,
  `owner_id`) become clickable crosslinks the viewer can follow.
- **Safe.** The model writes data bindings, never markup. Every record value is
  set with `textContent`; image URLs are checked before an `<img>` is made.
- **Zero runtime dependencies.** Native ES modules, no build step. WebLLM and
  React are optional peers.

## Quickstart

```sh
npm install github:c0ze/genui-webgpu   # from GitHub
npm install miniui-gen                 # from the npm registry, once published there
```

Optional peers: `react` for the `<GenUI />` wrapper, and `@mlc-ai/web-llm`
only if you self-host WebLLM through `webllmUrl` (by default the engine imports
WebLLM 0.2.88 from jsDelivr at runtime). With a bundler (Vite, webpack,
esbuild) the bare `miniui-gen/...` imports below just work.

### Drop-in HTML

Without a bundler, an import map tells the browser where the bare specifiers
live. Serve the package from your own origin: the model's SharedWorker and
worker scripts must be same-origin with the page.

```html
<script type="importmap">
{ "imports": {
    "miniui-gen/components": "/node_modules/miniui-gen/src/components/index.js",
    "miniui-gen/webgpu": "/node_modules/miniui-gen/src/webgpu/index.js"
} }
</script>
<script type="module">
  import { registerGenUIElement } from "miniui-gen/components";
  import { createEngine } from "miniui-gen/webgpu";

  registerGenUIElement();                                  // defines <gen-ui>
  document.querySelector("gen-ui").engine = createEngine();
</script>

<gen-ui src="/api/bugs" contract="swiss_brutalist" hint="open issues first" auto-load></gen-ui>
```

`src` can return strict or loose JSON, JSON lines or CSV; the core repairs it
(comments, single quotes, trailing commas, numbers stored as text, nested
result lists, HTML in values) and lists what it repaired.

| Attribute | |
|---|---|
| `src` | URL to fetch (or set the `data` property) |
| `contract` | style contract id, e.g. `swiss_brutalist`, `editorial_broadsheet` |
| `custom-prompt` | free-text style rules, compiled into locks |
| `hint` | the viewer's request: "worst runs first", "group by game" |
| `model` | model id to load (`auto-load`) |
| `layout` | pin a component, built-in or registered |
| `schema-mode` | `positional`, `exact`, or omit for the model's default |
| `auto-load` | load the model on first use instead of waiting for `engine.load()` |
| `no-shadow` | render in light DOM instead of a shadow root |
| `follow-links` | follow crosslinks in place instead of only emitting `genui:navigate` |
| `row-key` | field that identifies a record, so selection survives data refreshes |
| `hide-chrome` | drop the header (title, layout chips, status pill) for embedding |

Properties: `data`, `actions`, `registry`, `engine`, `policy`, `specOverride`,
`onSelect`, `onAction`, `onNavigate`. Methods: `refresh()`, `regenerate()`,
`exportSpec()`, `getViewState()`, `restoreViewState()`. Events (bubbling,
composed): `genui:spec`, `genui:select`, `genui:action`, `genui:navigate`,
`genui:status`, `genui:error`.

### JavaScript: contract, custom components, row actions

```js
import { createGenUI, defineContract } from "miniui-gen";

const genui = createGenUI({
  contract: defineContract({
    id: "acme",
    directive: "Sharp corners, compact density, monospace labels. Never use carousel.",
    locks: { corners: ["sharp"], forbiddenLayouts: ["carousel"], summary_strip: true },
  }),
  components: {
    stat_cards: {
      description: "KPI cards with mean/min/max per numeric field",
      when: (desc) => desc.filter((d) => d.kind === "number").length >= 2,
      render: ({ rows }) => buildCards(rows),   // return an HTMLElement
    },
  },
  engine: { preferSharedWorker: true },         // options for createEngine()
});
genui.defineElement();

const el = document.querySelector("gen-ui");
Object.assign(el, { engine: genui.engine, registry: genui.registry, policy: genui.contract });
el.actions = [
  { id: "approve", label: "Approve", onClick: (row) => api.approve(row.id) },
  { id: "delete", label: "Delete", variant: "danger", when: (row) => row.status !== "done" },
];
el.addEventListener("genui:select", (e) => openDetail(e.detail.row));
el.addEventListener("genui:action", (e) => console.log(e.detail.action, e.detail.row));
el.data = await (await fetch("/api/runs")).json();
genui.engine.load();         // the best model this origin can serve
```

The rules' view is on screen at once. There is no need to `await` the load
before setting `data`: a `<gen-ui>` with an engine attached upgrades itself to
the model's spec when that engine finishes loading. Call `el.refresh()` to
redraw (the spec cache answers if it can) or `el.regenerate()` to ask the
model for a fresh spec for the same data and hint.

Registered components join the layout enum in the grammar and get a line in
the prompt, so the model can choose them like built-ins (only for data their
`when` accepts).

### SVG charts (optional)

```js
import { createRegistry } from "miniui-gen/core";
import { registerCharts } from "miniui-gen/charts";

el.registry = registerCharts(createRegistry());   // or registerCharts(genui.registry)
```

Three custom components, no dependencies, one 40 kB unminified module:

| name | draws | offered to the model when |
|---|---|---|
| `bar_chart` | `metric_field` (else the first non-id number) per `primary` label; horizontal for long labels | ≥ 2 rows and a numeric field |
| `line_chart` | smooth line + tinted area of `metric_field` (else up to two numeric fields, with a legend) over `date` | ≥ 3 rows, a date field and a numeric field |
| `distribution` | count per category of `group_by`, `badge` or a 2–12 value text field, with the average `metric_field` | a low-cardinality text or boolean field |

Charts are built with `createElementNS` and `textContent` only and styled
through the CSSOM with the root's `--ds-*` tokens, so they follow all six
design axes, dark mode and a strict CSP. Every chart is a `role="figure"` with
an `aria-label`, an SVG `<title>`/`<desc>`, keyboard-navigable marks (one Tab
stop, arrow keys, Enter/Space to select) and a collapsible "View data table".
Clicking a bar or point selects its record (`genui:select`); a distribution
category dispatches `genui:chart-select` with the category's rows.
`registerCharts(registry, { only, override, bar, line, distribution })` picks
charts and tunes them (`maxBars`, `orientation`, `maxPoints`, `maxGroups`).

### Hypermedia crosslinks

APIs link records by URL (SWAPI's `homeworld`, PokeAPI's `url`, Rick and
Morty's `episode` lists). `prepare()` notices them and the components draw them
as crosslink chips: one link, or "16 films" for a list. Clicking one never
navigates the page; it reports where the link goes.

```js
import { rowLinks, resolveCrosslink } from "miniui-gen/core";

rowLinks(row);   // { homeworld: { type: "single", url, label }, films: { type: "list", urls, items, … } }

el.addEventListener("genui:navigate", async (e) => {
  const res = await resolveCrosslink(e.detail, { limit: 16, concurrency: 6 });
  if (res.kind === "data") el.data = res.data;             // res.truncated, res.total, res.errors
  else window.open(res.url, "_blank", "noopener");          // an HTML page, not JSON
});
```

`onNavigate` (element property or React prop) receives the same
detail: `field`, `label`, `type`, `url`, `urls`, `row`, `rowLabel`, `index`.
With `<gen-ui follow-links>` the element resolves the link and shows the linked
records itself. `resolveCrosslink()` fetches list links in parallel up to
`limit` (`truncated` says whether more exist), caches per URL when given a
`cache` Map, honours an `AbortSignal`, and collects per-URL failures in
`errors` instead of failing the whole list.

Foreign keys that are plain ids (`owner_id: 42`) become crosslinks too when
you give `prepare()` a URL template with `{value}`:

```js
prepare(json, { links: { owner_id: "https://api.example.com/users/{value}" } });
```

### Controlled mode and view state

```js
el.specOverride = savedSpec;   // render exactly this spec: no rules, no model call
el.specOverride = null;        // back to rules + model
const spec = el.exportSpec();  // the spec on screen, a plain JSON copy to save or edit
el.regenerate();               // ask the model again (bypasses the spec cache)

const state = el.getViewState();   // search text, facet, sort direction, selected row
el.restoreViewState(state);        // e.g. after navigating back
```

`row-key="id"` names the field that identifies a record, so the selection
(and a restored view state) follows the record rather than its position. Pair
`specOverride` with `hide-chrome` to embed a fixed, hand-tuned view. The
playground's **Spec studio** drawer edits, applies and exports specs this way.

### Field semantics, locale and formats

The model only sees what `prepare()` infers. When you know better, say so:

```js
prepare(json, {
  fields: { price: { kind: "number", format: "currency" }, sku: { kind: "short text", format: "id" }, email: { sensitive: true } },
  links: { owner_id: "https://api.example.com/users/{value}" },
  nullish: ["", "-", "TBD"],      // replaces the default placeholder list ([] disables nulling)
});
```

`fields` overrides inferred kinds/formats, redacts `sensitive` samples from LLM
prompts, hides `hidden` fields from the model and boosts `priority` fields into
the 16-slot budget. `links` adds foreign-key crosslinks and `nullish` sets the
placeholder list. The element's `locale` and `formats` options control how
numbers and dates are shown (for example `formats: { price: { style: "currency",
currency: "EUR" } }` with `Intl` options), so the model never has to.

### React

```jsx
import { GenUI } from "miniui-gen/react";   // no JSX needed inside the package

<GenUI data={rows} contract="editorial_broadsheet" hint="newest first"
       engine={engine} registry={registry} actions={actions}
       onSelect={({ row }) => navigate(`/items/${row.id}`)} />
```

Callbacks receive the event's `detail` (`{ row, index }` for `onSelect`,
`{ action, row, index }` for `onAction`) and the DOM event as a second argument.

### Without WebGPU

Phones and browsers without WebGPU keep the rules' view. Or point them at your
own server:

```js
import { createEngine } from "miniui-gen/webgpu";

const engine = createEngine({
  remoteFallback: async ({ desc, rows, hint, policy, schema }) =>
    (await fetch("/api/genui-spec", { method: "POST", body: JSON.stringify({ desc, hint, schema }) })).json(),
});
```

The server gets the field description (never the rows unless you send them)
and the exact-key JSON schema to constrain its own model. Its answer is tidied
and cached like a local one. Remote answers are cached per engine and per
`remoteFallback` function; give engines that call the same server the same
`remoteCacheKey` to share them.

### Engine options worth knowing

| option | |
|---|---|
| `contract`, `registry` | defaults for `generate()` / `peekCache()` when a call omits `policy` / `registry` (`createGenUI()` sets both) |
| `namespace` | prefix for every cache key, for apps that share an origin (several projects on one GitHub Pages site) |
| `remoteCacheKey` | share remote answers between engines on purpose |
| `timeoutMs` | per answer, default 90 s |
| `loadTimeoutMs` | per model-load step (WebLLM import, worker start, weights), default 180 s |
| `webllmUrl` | WebLLM ESM build; must be same-origin or on jsDelivr, esm.sh or unpkg (https) |
| `allowUntrustedWebllmUrl` | lift that origin check |

`engine.hasRemoteFallback` says whether a `remoteFallback` is set.

### Style contracts

| id | look |
|---|---|
| `auto` | the model chooses all six design axes |
| `swiss_brutalist` | grid, 0 px corners, hard shadow, mono labels |
| `spatial_glass` | frosted glass, spacious, glow, KPI strip |
| `editorial_broadsheet` | serif display, hairlines, no shadows |
| `workbench_retro` | Amiga Workbench 1.3 chrome |
| `mission_control` | dark console, dashed panels, KPI + filter bar |
| `tactile_workspace` | elevated panels, pill chrome, filterable |

A contract sets locks on six design axes (aesthetic, surface, density,
corners, typography, accent mode), on allowed, preferred and forbidden
layouts, and on the KPI strip and filter bar. Free text such as "sharp 0px
corners, accent: #e11d48, never use carousel" is parsed into the same locks.

## Packages

| import | contents |
|---|---|
| `miniui-gen` | everything, plus `createGenUI()` |
| `miniui-gen/core` | `prepare`, `rowLinks`, `resolveCrosslink`, `schemaSignature`, contracts (`compilePolicy`, `defineContract`, `hashPolicy`), `createRegistry`, `layoutSchema`, `prompt`, `tidy`, `heuristic`, `encodePositional` / `decodePositional`. Runs in Node and workers. |
| `miniui-gen/components` | `renderSpec`, `GenUIElement`, `registerGenUIElement` |
| `miniui-gen/charts` | `registerCharts`, `barChart`, `lineChart`, `distributionChart`, `CHART_COMPONENTS` (optional SVG charts) |
| `miniui-gen/webgpu` | `createEngine`, `GenUIEngine`, `SpecCache`, `DEFAULT_MODELS` |
| `miniui-gen/react` | `GenUI`, `useGenUI` |
| `miniui-gen/styles.css` | the component styles, if you render without `<gen-ui>` |

## How it works

```
raw JSON / CSV / JSON lines
  │ prepare(): parse, repair, find the rows, flatten, describe each field
  ▼
field description (key, kind, distinct count, one sample)   ← the model sees only this
  ├─► heuristic() ─────────────────────────────► frame 1, 0 ms
  └─► engine.generate()
        1. SpecCache (IndexedDB) ──── hit ──────► 0 ms
        2. WebGPU model in a SharedWorker
             prompt() + layoutSchema() → XGrammar-constrained JSON
             → decodePositional() → tidy() → cache
        3. remoteFallback(), if set
        4. rules
  ▼
renderSpec(): MiniUI components, textContent only
```

**Positional schema mode.** WebLLM compiles each new JSON schema into a
grammar. With the data's own keys in the schema, every new dataset costs an
8–12 s compile, and in WebLLM 0.2.88 the twelfth new schema exhausted the
grammar compiler's WebAssembly memory (`GrammarMatcherInitError … Aborted()`).
In positional mode the fields are offered as fixed slots `f0`…`f15` and the
prompt lists which field each slot holds. The schema then depends only on the
contract and the registered components, not on the data, so the grammar is
compiled once and reused. `decodePositional()` maps the slots back and repairs
any slot of the wrong kind. The fine-tuned checkpoints were trained on exact
keys, so the engine gives them `exact` mode unless told otherwise; base models
get `positional`. Positional mode has not been benchmarked in the browser yet.

**One model per origin.** The engine runs WebLLM in a `SharedWorker`: every
tab and every `<gen-ui>` on a page share one loaded model instead of loading
1 GB each. Requests are queued, so two elements asking at once never
interleave; model loads and switches join the same queue, so an answer is
always labelled and cached under the model that produced it, and `dispose()`
cancels a pending load instead of letting it finish. The WebLLM build is part
of the worker's script URL, and the worker reloads a model when its appConfig
entry (weights URL, model library) changes, not only its id. Where a SharedWorker cannot reach WebGPU, the engine falls back to a
dedicated module worker. Each answer gets 90 s; on a timeout or a dead grammar
compiler the engine restarts the worker, reloads the model from the browser's
cache and asks once more. A lost GPU device drops the engine and keeps the
rules' view.

**Spec cache.** `SpecCache` stores finished specs in IndexedDB
(`miniui-gen-spec-cache` / `specs`), keyed by the data's shape
(`schemaSignature`), the contract (`hashPolicy`), the hint, the model and a
hash of its configuration, the schema mode, the registered components and the
optional `namespace`. Entries live 7 days; the store keeps
the 500 most recently used. In Node, SSR or a private window it falls back to
memory.

**Models.** `DEFAULT_MODELS` lists MLC prebuilts (Qwen3 0.6B, 1.7B, 4B) and the
fine-tuned MiniUI checkpoints. Fine-tuned weights are served from your own
origin (`weightsBaseUrl`, default `models/` next to `src/`) and reuse WebLLM's
prebuilt model library for their base. The engine checks for them with a
`HEAD` on `tensor-cache.json`; where they are not hosted, as on the GitHub Pages
demo, it offers the prebuilts instead.

## Benchmarks

**Fine-tuned MiniUI 1.7B in the browser** (Qwen3 1.7B + MiniUI LoRA + Hessian
Q4 recovery, WebLLM 0.2.88, headless Chrome on an RX 9060 XT, exact-key
schema): 10 of 10 valid specs over 6 datasets and 4 hints, 64–75 tok/s, 3.4–3.6 s
per answer once a schema has been compiled.

**MiniUI held-out eval**: 84 prompts, % of slots equal to the labeller
(GPT-6.3 Astra), greedy XGrammar decoding on CUDA. From
[`train/miniui/runs/score.md`](train/miniui/runs/score.md).

| model | layout | design (6 axes) | aesthetic | surface | KPI | filter | primary | secondary | metric | group_by | cols J | col 1 | locks kept | valid |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Qwen3 1.7B base | 56 | 32 | 51 | 61 | 77 | 96 | 79 | 19 | 76 | 45 | 0.83 | 71 | 100 | 84/84 |
| + LoRA, bf16 | 64 | 56 | 83 | 76 | 80 | 99 | 96 | 51 | 74 | 89 | 0.86 | 96 | 100 | 84/84 |
| + LoRA, stock q4 | 54 | 42 | 83 | 80 | 77 | 99 | 90 | 46 | 68 | 85 | 0.83 | 90 | 100 | 84/84 |
| **+ LoRA, Hessian q4 recovery** | **67** | **44** | **87** | **75** | **82** | **99** | **95** | **46** | **69** | **92** | **0.86** | **95** | **100** | **84/84** |

**v1 GenUI schema**: 102 prompts, labels by Claude Opus. From
[`train/runs/wsp/score.md`](train/runs/wsp/score.md).

| model | download | layout | style | primary | secondary | badge | sort_by | group_by | cols J | col 1 | all 10 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Qwen3 1.7B base | 0.94 GB | 75 | 50 | 69 | 32 | 48 | 68 | 74 | 0.79 | 73 | 2 |
| + LoRA, bf16 | | 86 | 81 | 90 | 77 | 75 | 80 | 97 | 0.87 | 94 | 26 |
| + LoRA, stock q4 (shipped v1) | 0.94 GB | 75 | 72 | 89 | 58 | 75 | 81 | 94 | 0.84 | 91 | 17 |
| **+ LoRA, Hessian q4 recovery** | **0.94 GB** | **85** | **83** | **88** | **72** | **69** | **80** | **97** | **0.86** | **92** | **24** |
| Qwen3 4B base | 2.3 GB | 62 | 42 | 69 | 31 | 57 | 75 | 81 | 0.84 | 75 | 1 |

What the numbers say:
- **Quantization recovery wins back most of the q4 loss.** Same q4f16_1 format
  and model library; only the integer codes and group scales change. Scale
  search weighted by activation energy plus Hessian error compensation (GPTQ
  style) takes the v1 model from 75 to 85 on layout, 58 to 72 on the secondary
  field and 17 to 24 on all ten slots. On MiniUI it lifts layout from 54 to 67,
  above the bf16 LoRA's 64. Some input channels carry up to 1,494 times the
  average activation energy, which max-abs rounding ignores; the full analysis
  is in [`train/runs/wsp/report.md`](train/runs/wsp/report.md).
- **A fine-tuned 1.7B beats the 4B** on nearly every slot at 40% of the
  download.
- **The grammar does the heavy lifting.** Before every slot was an enum of the
  data's own keys of the right kind, both base models put text fields in
  `image` and chose galleries for data with no pictures.
- **Contract locks held on every answer** (100 on all four MiniUI rows): they
  are enforced by the grammar, not requested in prose.

Caveats: the reference is the labeller, so the fine-tunes are rewarded for
writing specs like it; the tables measure agreement, not ground truth. Scores
come from HF `generate` on CUDA, not from WebGPU kernels.

## Run the demo locally

```sh
python3 -m http.server 8798 --bind 127.0.0.1
# open http://localhost:8798/demo/
```

Use Chrome or Edge with WebGPU. The first model download (about 1 GB for
Qwen3 1.7B) is cached by the browser. Without WebGPU the demo uses the rules.

To serve the fine-tuned weights locally, put them in `models/` (git-ignored):
`train/install_model.sh 1.7b` installs the v1 checkpoint from the training run's
parts; the MiniUI checkpoint goes to
`models/Qwen3-1.7B-miniui-q4rec-q4f16_1-MLC/resolve/main/`. The demo enables
any checkpoint it finds there.

The playground covers every feature: six sample datasets, eight live public
APIs (SWAPI, swapi.tech, Studio Ghibli, Rick and Morty, TVmaze, Open Library,
PokeAPI, Open-Meteo), five broken inputs, pasted JSON/CSV, style contracts and
free-text rules with the resulting locks, schema mode, the spec cache, row
actions with a live event log, crosslink breadcrumbs with "Load all N", a
custom `stat_cards` component next to the SVG charts pack, and a **Spec
studio** that edits the rendered spec, applies it as an override and copies
it as JSON, an HTML snippet or a React snippet.

## Tests

```sh
npm test            # node --test test/*.test.mjs
npm run pack:check  # what npm would publish
```

CI runs both on Node 22 and 24, with `REQUIRE_CHROME=1` so the headless
Chrome suites (`test/dom.test.mjs`, `test/charts.test.mjs`) fail instead of
skipping when no browser is found. The Pages workflow publishes `demo/`, `src/` and `types/` with a
redirect from the site root to `demo/`.

## Repository

| path | |
|---|---|
| `src/` | the package |
| `demo/` | the GitHub Pages playground |
| `test/` | `node:test` suites |
| `train/` | dataset builders, labelling, LoRA training, q4 conversion and recovery, scoring |
| `tools/bench.mjs` | runs the page in headless Chrome with WebGPU and records every spec, timing and screenshot |
| `index.html`, `app.js`, … at the root | the original single-page prototype |

### Research log, briefly

- **Round 1.** Qwen3 1.7B and 4B zero-shot, five layouts. Making every field
  slot an enum of the data's keys made the answers usable. A new schema costs
  about 8 s of grammar compilation; Qwen3 emits an empty `<think></think>` even
  with thinking off, which the engine strips.
- **Round 2.** Public APIs and broken data, all handled by the deterministic
  cleaner. One run hit an amdgpu ring timeout on the shared desktop GPU; the
  engine now drops a lost device instead of hanging.
- **Round 3.** LoRA fine-tunes of Qwen3 0.6B and 1.7B on 1,537 labelled pairs,
  converted to MLC q4f16_1 with a numpy writer (bit-identical to mlc-ai's own
  conversion) so the page reuses WebLLM's prebuilt model library.
- **Round 4.** The fine-tunes in the browser: 63–78 tok/s for the 1.7B, a
  valid spec on every answer, and the grammar compiler's memory exhaustion found
  and handled with a worker reload.
- **Round 5.** Hessian Q4 recovery, the MiniUI component catalog with
  six-axis design systems and style contracts, and a MiniUI LoRA trained on
  406 labelled examples.

## License

MIT
