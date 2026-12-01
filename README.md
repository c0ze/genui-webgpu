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

`samples.js` holds synthetic data shaped like Arda's backends:
- a Reliquary search result
- an Amiga test matrix
- beta bug reports with screenshots
- a release history

You can also paste any JSON array of objects, or an object with a `results`
array.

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
