// Runs the page in headless Chrome with WebGPU and records what the model
// chooses for every sample: node tools/bench.mjs [MODEL_ID] [OUT_DIR]
// Needs the page served at http://localhost:8798/ (python3 -m http.server 8798).
// Chrome's profile (and so the model cache) is $GENUI_PROFILE or ~/.cache/genui-webgpu/chrome.
// On the shared GPU, run it under the lock: flock -w 900 /tmp/godot-gpu.lock node tools/bench.mjs
// It drives the GPU that also draws the desktop: one run on 2026-12-01 caused an amdgpu gfx ring
// timeout and reset (kernel log). Run it when a desktop hiccup does not matter.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MODEL = process.argv[2] || "Qwen3-4B-q4f16_1-MLC";
const OUT = process.argv[3] || "bench-out";
const LIMIT = process.env.BENCH_LIMIT ? Number(process.env.BENCH_LIMIT) : 0;
const CONTRACT = process.env.BENCH_CONTRACT || "auto";
const PROFILE = process.env.GENUI_PROFILE || join(homedir(), ".cache/genui-webgpu/chrome");
const PORT = 9333;
const HINTS = {
  "sample:Amiga test matrix": "worst runs first",
  "sample:Beta bug reports": "group by game",
  "sample:Architecture FAQ": "accordion by category",
  "sample:Sprint issue board": "kanban by status",
  "api:Star Wars people (SWAPI)": "tallest first, make it look like an old Amiga",
  "api:Weather, hourly (Open-Meteo)": "when will it rain?",
};

mkdirSync(OUT, { recursive: true });
mkdirSync(PROFILE, { recursive: true });
const chrome = spawn("google-chrome-stable", [
  "--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
  "--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-angle=vulkan", "--ignore-gpu-blocklist",
  "--no-first-run", "--no-default-browser-check", "--window-size=1280,900", "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, nextId = 1;
const waiting = new Map();
function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
}
async function evaluate(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function until(expr, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await evaluate(expr); if (v) return v; await sleep(500); }
  throw new Error(`timed out waiting for ${what}`);
}
async function shot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(join(OUT, name), Buffer.from(data, "base64"));
}

try {
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === "page"); } catch {}
  }
  if (!target) throw new Error("Chrome did not start");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    const w = waiting.get(msg.id);
    if (w) { waiting.delete(msg.id); msg.error ? w.reject(new Error(msg.error.message)) : w.resolve(msg.result); }
  };
  await new Promise((r) => (ws.onopen = r));
  await send("Page.enable");
  await send("Runtime.enable");
  // Test the code on disk, not what Chrome cached from an earlier run. The
  // model's weights live in Cache Storage, which this does not touch.
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  await send("Page.navigate", { url: "http://localhost:8798/" });
  await until(`document.getElementById("decided-by")?.textContent.length > 0`, 20000, "the page");

  const gpu = await evaluate(`(async () => { const a = await navigator.gpu?.requestAdapter();
    return a ? { vendor: a.info?.vendor, arch: a.info?.architecture, f16: a.features.has("shader-f16") } : null })()`);
  console.log("adapter:", JSON.stringify(gpu));
  if (!gpu) throw new Error("no WebGPU adapter in headless Chrome");

  const t0 = Date.now();
  await evaluate(`document.getElementById("model").value = ${JSON.stringify(MODEL)}; document.getElementById("load").click(); true`);
  let last = "";
  await until(`(() => { const s = document.getElementById("status").textContent;
                        return /Chosen in|failed|Could not/.test(s) ? s : false })()`, 15 * 60 * 1000, "the model");
  console.log(`load + first answer: ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  await evaluate(`const c = document.getElementById("contract"); if (c) { c.value = ${JSON.stringify(CONTRACT)}; c.dispatchEvent(new Event("change")); } true`);
  let names = await evaluate(`[...document.getElementById("dataset").options].map(o => o.value).filter(v => !v.startsWith("paste:"))`);
  if (LIMIT > 0) names = names.slice(0, LIMIT);
  const results = [];
  for (const name of names) {
    for (const hint of [null, HINTS[name]].filter((h) => h !== undefined)) {
      const t1 = Date.now();
      await evaluate(`document.getElementById("dataset").value = ${JSON.stringify(name)};
                      document.getElementById("hint").value = ${JSON.stringify(hint || "")};
                      document.getElementById("status").textContent = ""; document.getElementById("run").click(); true`);
      const status = await until(`(() => { const s = document.getElementById("status").textContent;
                                            return /Chosen in|failed|Could not/.test(s) ? s : false })()`, 120000, name);
      const wall = (Date.now() - t1) / 1000;   // with any fetch or model reload in it
      const spec = JSON.parse(await evaluate(`document.getElementById("spec").textContent`));
      const fixes = await evaluate(`document.getElementById("fixes").textContent`);
      const file = `${name.replace(/\W+/g, "-").toLowerCase()}${hint ? "-hint" : ""}.png`;
      await shot(file);
      results.push({ dataset: name, hint, status, wall, fixes, spec, screenshot: file });
      // A lost device means the GPU reset: stop rather than keep loading it.
      if (/GPU device was lost/.test(status)) throw new Error("GPU device lost; stopping (see journalctl -k for amdgpu ring timeouts)");
      console.log(`\n== ${name}${hint ? ` (hint: ${hint})` : ""}\n${status} · ${wall.toFixed(1)} s wall${fixes ? "\n" + fixes : ""}\n${JSON.stringify(spec)}`);
    }
  }
  writeFileSync(join(OUT, `results-${MODEL}.json`), JSON.stringify({ model: MODEL, adapter: gpu, results }, null, 2));
} catch (e) {
  console.error("bench failed:", e.message);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  chrome.kill("SIGTERM");
}
