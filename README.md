# Local GenUI (prototype)

The backend returns plain JSON. A small model running in the browser, on WebGPU,
decides how to show it. The page then draws it with its own components. No
model call leaves the machine and nothing is billed per view.

Throwaway spike, 2026-12-01. It follows the Reliquary MCP Apps view (Reliquary
0.5.3), where the host's model is already in the loop. Here the model runs on
the viewer's GPU.

## How it works

1. **Describe the data.** `app.js` flattens the rows one level deep and
   describes each field: its type (number, boolean, date, image, short or long
   text), how many distinct values it has, and one example. The model sees only
   this description, never the rows.
2. **Build a schema for the answer.** The answer must fit a JSON schema built
   for this data:
   - `layout` is one of `cards | list | table | gallery | timeline`.
   - Every field slot (`primary`, `badge`, `image`, `columns`, `sort_by`,
     `group_by`, …) is an enum of this data's own keys.
   - WebLLM compiles the schema to a grammar (XGrammar), so the model cannot
     name a component or a field that does not exist.
3. **Render.** The page renders the spec with its five fixed components and
   sets record text with `textContent` only.
4. **Fallback.** A rule-based spec draws at once. The model's answer replaces it
   when it arrives, and the rules' layout stays if the model fails.
5. **Hint.** The optional box adds a viewer's request to the prompt ("worst runs
   first", "group by game").

Runtime: WebLLM `@mlc-ai/web-llm@0.2.88` from jsDelivr, running in a module
Web Worker. Models are the MLC prebuilts (Qwen3 0.6B / 1.7B / 4B, Qwen3.5 2B,
q4f16). Thinking is off (`extra_body.enable_thinking: false`).

## Run

```sh
python3 -m http.server 8798 --bind 127.0.0.1   # then open http://localhost:8798/
```

You need a browser with WebGPU (Chrome or Edge). The model downloads once
(about 1 GB for Qwen3 1.7B) and is cached by the browser. Without WebGPU the
page uses the rules only.

`tools/bench.mjs` runs every sample in headless Chrome with WebGPU and records
the specs, timings and screenshots. Run it under the shared GPU lock:

```sh
flock -w 900 /tmp/godot-gpu.lock node tools/bench.mjs Qwen3-4B-q4f16_1-MLC bench-out/Qwen3-4B
```

## Samples

`samples.js` holds three groups of data.

**Synthetic data** shaped like Arda's backends: a Reliquary search result, an
Amiga test matrix, beta bug reports with screenshots, a release history.

**Public JSON APIs** fetched live by the browser. They need no key and send
CORS headers: SWAPI (Star Wars people), swapi.tech (films), Studio Ghibli,
Rick and Morty, TVmaze, Open Library, PokeAPI and Open-Meteo. Open-Meteo uses
its own documentation example location.

**Broken data:**
- loose JSON with comments, single quotes and trailing commas
- CSV whose numbers are text
- JSON lines
- cryptic keys (`f1`…`f5`)
- ragged rows with HTML and nulls, nested under `payload.entries`

You can also paste JSON, JSON lines or CSV.

## Cleaning the data (`data.js`)

Everything here is deterministic. The model never repairs data. It reads the
cleaned result, and the page lists what was repaired.

1. **Parse.** Strict JSON first. Then JSON lines. Then loose JSON: comments,
   single quotes, unquoted keys, trailing commas, `NaN`, Python's
   `True/False/None`. Then CSV or TSV with a header line.
2. **Find the rows.** A list of records anywhere two levels down (`results`,
   `docs`, `result`, `payload.entries`). If there is none, columns of equal
   length are zipped into rows (Open-Meteo's `hourly`). A list of lists uses its
   first list as the header.
3. **Flatten.** Nested objects go one level deep (`origin.name`). Lists of
   links become a count. Lists of values are joined with commas.
4. **Normalize.**
   - A column of mostly numeric text becomes numbers (`"14,094,034"`).
   - `"unknown"`, `"n/a"`, `"-"` and similar placeholders become empty.
   - HTML is stripped.
   - Yes/no columns become booleans.
5. **Describe.** Each field gets a kind: number, boolean, date, image, link,
   short text or long text. The model sees at most 16 fields, the best-filled,
   with links last.

## Styles

The view has four styles, each a set of CSS variables and a few shape rules in
`index.html`:

| Style | Look | For |
|---|---|---|
| `paper` | the default | anything |
| `terminal` | green monospace on black | logs, metrics |
| `workbench` | the Amiga 1.3 palette and window bars | retro computing, games |
| `editorial` | serif on cream | films, books, people |

The model picks one as part of the spec (`style` is an enum in the schema), and
the viewer can override it from the style menu.

## Findings (2026-12-01, RX 9060 XT, headless Chrome 158, Vulkan, WebLLM 0.2.88)

Measured with `tools/bench.mjs` on the four samples, with and without a hint.

| | Qwen3 1.7B | Qwen3 4B |
|---|---|---|
| Download (first load) | ~1 GB, 75 s | ~2.3 GB, 141 s |
| Load from browser cache | 13 s | 17 s |
| Generation | ~70 tok/s | ~46 tok/s |
| Answer, schema seen before | 2.5 s | 4.3 s |
| Answer, new schema | ~10 s | ~11 s |
| Layout right (of 4) | 4 | 4 |
| Fields sensible | often reads `id` or `date` first | titles first, sensible badges and sorts |
| Follows hints | sorts and groups as asked; turned a table into a list | yes |

Results:
- **The grammar does the heavy lifting.** Making every slot an enum of the data's
  keys of the right kind made the answers usable. Before that, both models put
  text fields in `image` and chose a gallery for data with no pictures.
  Afterwards nothing is invalid by construction: a gallery is offered only when
  there is an image field, a timeline only when there is a date.
- **Grammar compile time dominates.** WebLLM compiles a grammar for each new
  schema, which takes about 8 s, and the schema changes whenever the data's keys
  change. Repeat shapes are fast. To avoid the cost, either cache per key set
  (already happens for the same schema string) or use one fixed schema with
  free-string keys and validate afterwards.
- **Qwen3 still emits an empty `<think></think>`** before the JSON with
  `enable_thinking: false`. The page strips it.
- **4B is the default.** Its answers are good enough to show without the rules.
  1.7B picks the right layout but weaker fields.
- **Rules are a fine fallback.** They get the layout right on all four samples.
  The model adds value in field choice, titles, and above all in following a
  viewer's free-text hint, which the rules cannot do.
- **The built-in Claude browser pane has no WebGPU adapter.** Use Chrome.

## Round 2 (2026-12-01): APIs, broken data, styles

`data.js` handled every API and broken sample. The repair notes above are its
own output. Known misreadings:
- Rick and Morty's `status: "unknown"` is a real value, but it is read as empty.
- Sizes with units (`"512 MB"`) stay text.
- A single bad date (`"yesterday"`) keeps the column a date only because the
  threshold is 75%.

Qwen3 4B, before the GPU fault below:
- **Layout:** cards for the memories, a gallery grouped by game for the bug
  reports, a timeline for the releases. The "worst runs first" hint sorted by
  `worst_lines` descending.
- **Style:** editorial for films and people, workbench for the bug reports.
  Without a hint, it chose cards (not a table) for the test matrix.
- **SWAPI:** a timeline sorted by `created`. The rules chose a table, which is
  better here.

**GPU fault.** On the 8th request (SWAPI with a hint, 501 prompt tokens) the
driver logged an amdgpu `gfx` ring timeout from the Chrome process and reset the
ring. The ring is shared with the desktop. WebGPU reported a lost device, and
every later request failed. Since then:
- The page drops the engine on a lost device and asks for a fresh Load.
- `tools/bench.mjs` stops at the first one.

The remaining datasets in that run were drawn by the rules only.

## Round 3 (2026-12-02): a fine-tuned small model

Goal: a LoRA on Qwen3 0.6B or 1.7B that fills the spec as well as Qwen3 4B, so
the page downloads 0.3 to 1 GB instead of 2.3 GB. Everything is in `train/`.

**Dataset.**
- `domains.mjs`, `synth.mjs` and `build.mjs` make datasets from 60 made-up
  domains (8 held out for the eval), the real samples and `fixtures/` (eight
  public APIs saved once).
  Each dataset is turned into a prompt and a schema by the page's own code
  (`spec.js`, split out of `app.js` so that node and the page share it). Some
  datasets are broken on purpose, and some prompts carry a viewer's hint.
- `label.py` has Claude Opus (the `claude` CLI) write the spec for each
  prompt. Every answer is checked against that prompt's schema, and answers
  that fail it go to `data/rejects.jsonl`.
- `make_sft.py` writes the chat pairs. Thinking is off, so the completion is
  the JSON and `<|im_end|>`.
- The split: 1,537 training pairs, and 102 eval prompts from domains that are
  not in the training set and from the real datasets
  (`data/sft_train.jsonl`, `data/eval.jsonl`).
- `show_pairs.py` wrote `data/sample-pairs.md`, the 20 pairs shown before
  training.

**Training** (`colab_run.py`, all on one Colab L4):
- `vm_train.py`: LoRA r 16, alpha 32, on every attention and MLP projection.
  3 epochs, lr 2e-4 with cosine decay, a batch of 16 built from micro-batches
  of 4, loss only on the completion. The 1.7B took about 22 minutes.
- `vm_eval.py` makes each model answer the 102 eval prompts under the same
  grammar WebLLM 0.2.88 builds: xgrammar, strict mode, any whitespace, at most
  16 whitespace characters in a row.

**Conversion to WebLLM** (`vm_convert.sh`, `q4f16.py`). `mlc_llm
convert_weight` (nightly 0.26.dev6) segfaults while compiling its quantize
function, on CPU and on CUDA. Instead:
- The LoRA is merged in fp16.
- `q4f16.py` writes MLC's q4f16_1 in numpy, into the layout of mlc-ai's own
  `tensor-cache.json` (names, shapes, shards, offsets). The page therefore
  reuses WebLLM's prebuilt model library.
- Checked against mlc-ai's Qwen3-0.6B conversion: `q4f16.py` turns the base
  weights into the same bytes in all 9 shards.

**Scores.** The table is `score.py` over `train/runs/colab/` (full tables in
`score.md`).
- Each cell is the % of the 102 eval prompts where the model's slot equals
  Claude Opus's.
- "cols J" is the mean Jaccard of the column sets. "col 1" is the first column.
  "all 10" means all ten field slots match.
- Every model gave valid JSON on 102 of 102 prompts.
- "q4" is the shipped q4f16_1 weights, turned back into fp16
  (`q4_dequant.py`) and run the same way.

| model | download | layout | style | primary | secondary | badge | sort_by | group_by | cols J | col 1 | all 10 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Qwen3 0.6B | 0.34 GB | 50 | 33 | 68 | 35 | 39 | 54 | 81 | 0.77 | 55 | 0 |
| 0.6B + LoRA | | 85 | 73 | 89 | 72 | 73 | 77 | 96 | 0.85 | 90 | 16 |
| 0.6B + LoRA, q4 | 0.34 GB | 66 | 49 | 77 | 59 | 64 | 70 | 96 | 0.82 | 80 | 4 |
| Qwen3 1.7B | 0.94 GB | 75 | 50 | 69 | 32 | 48 | 68 | 74 | 0.79 | 73 | 2 |
| 1.7B + LoRA | | 86 | 81 | 90 | 77 | 75 | 80 | 97 | 0.87 | 94 | 26 |
| **1.7B + LoRA, q4** | **0.94 GB** | **75** | **72** | **89** | **58** | **75** | **81** | **94** | **0.84** | **91** | **17** |
| Qwen3 4B | 2.3 GB | 62 | 42 | 69 | 31 | 57 | 75 | 81 | 0.84 | 75 | 1 |

Results:
- **The 1.7B LoRA, as shipped (q4), beats the 4B** on every slot except two.
  It ties on cols J, and it trails by 2 points on the image slot (98 vs 100),
  which is not in the table. It is 2.4 times smaller.
- **Its biggest gains are style and the fields.** Style is 72 vs 42,
  secondary 58 vs 31, and the first column 91 vs 75.
- **Quantization costs a lot, and it costs the 0.6B most.** In fp16 the 0.6B
  LoRA is nearly as good as the 1.7B LoRA. At q4 it falls back to roughly the
  level of the base 1.7B. The 1.7B loses 11 points on layout and 19 on
  secondary.
- **Ways to win that back:** quantization-aware training, a higher LoRA rank,
  or q4f32 or q8 weights, if WebLLM's prebuilt libraries fit them.
- **The answers are shorter.** The LoRAs average about 110 output tokens; the
  bases average 127 to 129.

Caveats:
- **The reference is the labeller.** The LoRAs learned from Claude Opus, so
  agreeing with Opus favours them. Against the 4B's own answers, every model
  agrees on only 54 to 75% of layouts (the last table in `score.md`). The
  table measures "writes specs like Opus", not ground truth.
- **These are not the browser's numbers.** The scores come from HF
  `generate` with greedy decoding on CUDA. WebGPU's kernels and sampling may
  differ.
- **The 4B was run again with the whitespace cap.** Without the cap, 8 of
  its 102 answers ran into whitespace and never closed their JSON
  (`eval-base-4b-uncapped.jsonl`). The page always has the cap, so the table
  uses the capped run.
- **The browser test came after.** See Round 4.

**Serving the fine-tuned weights.** The parts (`mlc-*.tar.part*`) and
`models/` are git-ignored. `train/install_model.sh 1.7b` (or `0.6b`) does the
following:
- joins the parts;
- copies the shards and `tensor-cache.json` to
  `models/Qwen3-1.7B-genui-q4f16_1-MLC/resolve/main/`;
- checks every shard's md5;
- fetches `mlc-chat-config.json` and the tokenizer from mlc-ai's repo.

`app.js` registers both models (`FINE_TUNED`) with the prebuilt model library
of their base. The page serves them from `models/` on the same `http.server`.
To rebuild everything:

```sh
python3 train/colab_run.py       # train, evaluate and convert on a Colab L4
train/install_model.sh 1.7b
python3 train/score.py
```

## Round 4 (2026-12-02): the fine-tunes in the browser

`tools/bench.mjs` ran both q4 fine-tunes in headless Chrome 158 (Vulkan, RX
9060 XT) on all 15 datasets, seven of them also with a hint, served from
`models/` on the local `http.server`. The driver logged no GPU fault.

| | 1.7B + LoRA (0.94 GB) | 0.6B + LoRA (0.34 GB) |
|---|---|---|
| Load and first answer | 38 s the first time, 13 s from the browser's cache | 18 s the first time |
| Answer, schema seen before | 2.2 to 3.0 s | 1.4 to 2.1 s |
| Answer, new schema | 9 to 12.6 s | 8.5 to 14 s |
| Generation | 63 to 78 tok/s | 50 to 90 tok/s |
| Valid spec | every answer | every answer |

What they chose:
- **The 1.7B makes a sensible choice in nearly every case.**
  - It picks galleries for data with pictures, timelines for releases and
    logs, and tables for the test matrix and the CSV.
  - It follows the hints: "worst runs first" sorts by `worst_lines`, "group by
    game" groups, and "tallest first, make it look like an old Amiga" gives
    `workbench`, sorted by height.
  - Misses: it titled the Reliquary sample "Music Tracks". For "when will it
    rain?" it sorted newest first and did not lead with the rain probability.
- **The 0.6B is weaker, as its q4 scores said.**
  - Mostly `paper`, often sorted the wrong way.
  - It ignored "worst runs first" and "group by game", but followed the Amiga
    hint.

**Bug found and fixed: the grammar compiler runs out of memory.**
- WebLLM 0.2.88 keeps one xgrammar compiler per model with its cache on, so
  every new schema (every new set of data keys) stays compiled in the worker's
  WebAssembly memory.
- In both runs the twelfth new schema (Open-Meteo) aborted that memory. The
  call threw `GrammarMatcherInitError: … Aborted()` and every later call hung.
- On a fresh load the same dataset works, so the data is not the cause.
- `app.js` now does three things:
  - it keeps the worker and ends it to drop an engine;
  - it gives each answer 90 s;
  - on that error or a timeout it starts a new worker, reloads the model from
    the browser's cache (about 13 s) and asks once more.
- With the fix the 1.7B answered all 22 cases in one session. Open-Meteo took
  21.6 s against about 10 s for the other new schemas. That fits a reload, but
  the run did not log the reload itself.
- The other cure would be one fixed schema with free-string keys, checked
  after the answer. That needs a single compile, but the grammar would no
  longer forbid keys that do not exist.

`tools/bench.mjs` now turns off Chrome's HTTP cache, so it tests the code on
disk; the weights in Cache Storage stay. It also records each case's wall
time, fetch and any reload included. Its results and screenshots are in
`bench-out/` (git-ignored).
