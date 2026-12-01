#!/usr/bin/env python3
"""Score the models' eval answers slot by slot.

    python3 train/score.py [RUN_DIR]   (default train/runs/colab)

Each model's spec (after the page's tidy rule) is compared with the strong model's
reference spec and with Qwen3 4B's: exact match per slot, the columns' overlap
(Jaccard) and whether the first column agrees, and "all 10" = every enum slot equal.
Rows: all eval prompts, the real datasets (the page's samples and the public APIs),
the held-out synthetic domains, and the prompts with a viewer's hint. "q4" is the
LoRA model as shipped to the page (q4f16_1 shards unpacked by q4_dequant.py); the other
rows run in bf16.
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
RUN = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "runs" / "colab"
SLOTS = ["layout", "style", "primary", "secondary", "badge", "image", "date", "sort_by", "sort_desc", "group_by"]
MODELS = [("base-0.6b", "Qwen3 0.6B"), ("lora-0.6b", "0.6B + LoRA"), ("q4-lora-0.6b", "0.6B + LoRA, q4"),
          ("base-1.7b", "Qwen3 1.7B"), ("lora-1.7b", "1.7B + LoRA"), ("q4-lora-1.7b", "1.7B + LoRA, q4"),
          ("base-4b", "Qwen3 4B")]

ev = {(e := json.loads(l))["id"]: e for l in (HERE / "data" / "eval.jsonl").open()}


def tidy(spec, ex):
    if spec is None:
        return None
    spec = dict(spec)
    if spec.get("group_by") in ex["unique"]: spec["group_by"] = "none"
    if spec.get("badge") in ex["unique"]: spec["badge"] = "none"
    return spec


def load(key):
    p = RUN / f"eval-{key}.jsonl"
    if not p.exists():
        return None
    return {(x := json.loads(l))["id"]: tidy(x["spec"], ev[x["id"]]) | {"_s": x["seconds"], "_t": x["tokens"]}
            if x["spec"] else None for l in p.open()}


def compare(got, ref, ids):
    n = len(ids)
    s = {k: 0 for k in SLOTS}
    jac = first = whole = valid = 0
    for i in ids:
        g, r = got.get(i), ref.get(i)
        if not g or not r:
            continue
        valid += 1
        eq = [g[k] == r[k] for k in SLOTS]
        for k, e in zip(SLOTS, eq):
            s[k] += e
        whole += all(eq)
        a, b = set(g["columns"]), set(r["columns"])
        jac += len(a & b) / len(a | b)
        first += g["columns"][0] == r["columns"][0]
    pct = lambda x: f"{100 * x / n:.0f}"
    return {**{k: pct(v) for k, v in s.items()}, "cols J": f"{jac / n:.2f}", "col 1": pct(first), "all 10": pct(whole), "valid": pct(valid)}


def table(results, ref_name, ids, title):
    cols = SLOTS + ["cols J", "col 1", "all 10"]
    lines = [f"**{title}** ({len(ids)} prompts, % equal to {ref_name})", "",
             "| model | " + " | ".join(cols) + " |", "|---" * (len(cols) + 1) + "|"]
    for name, row in results:
        lines.append(f"| {name} | " + " | ".join(row[c] for c in cols) + " |")
    return "\n".join(lines)


def main():
    ref = {i: e["target"] for i, e in ev.items()}
    answers = {k: load(k) for k, _ in MODELS}
    groups = {
        "All eval prompts": list(ev),
        "Real datasets (samples, broken, public APIs)": [i for i in ev if i.startswith("real-")],
        "Held-out synthetic domains": [i for i in ev if not i.startswith("real-")],
        "With a viewer's hint": [i for i in ev if ev[i]["hint"]],
    }
    out = []
    for title, ids in groups.items():
        res = [(label, compare(answers[k], ref, ids)) for k, label in MODELS if answers[k]]
        out.append(table(res, "the reference (Claude Opus)", ids, title))
    if answers["base-4b"]:
        res = [(label, compare(answers[k], answers["base-4b"], list(ev))) for k, label in MODELS if answers[k] and k != "base-4b"]
        out.append(table(res, "Qwen3 4B's answer", list(ev), "Agreement with Qwen3 4B"))
    timing = ["| model | valid JSON | mean output tokens | mean seconds (Colab L4, HF generate) |", "|---|---|---|---|"]
    for k, label in MODELS:
        a = answers[k]
        if a:
            ok = [v for v in a.values() if v]
            timing.append(f"| {label} | {len(ok)}/{len(ev)} | {sum(v['_t'] for v in ok) / len(ok):.0f} | {sum(v['_s'] for v in ok) / len(ok):.1f} |")
    out.append("\n".join(timing))
    text = "\n\n".join(out) + "\n"
    (RUN / "score.md").write_text(text)
    print(text)


if __name__ == "__main__":
    main()
