#!/usr/bin/env python3
"""Join prompts and labels into the fine-tune's files.

    python3 train/make_sft.py   → train/data/sft_train.jsonl, train/data/eval.jsonl

sft_train: {"id", "messages", "completion"} where completion is the spec as JSON,
keys in the schema's order (the order the page's grammar makes the model write them).
eval: {"id", "source", "hint", "messages", "schema", "unique", "target"}.
"""
import json
from pathlib import Path

D = Path(__file__).resolve().parent / "data"
prompts = {}
for line in (D / "prompts.jsonl").open():
    p = json.loads(line)
    prompts[p["id"]] = p
labels = {}
for line in (D / "labels.jsonl").open():
    x = json.loads(line)
    labels[x["id"]] = x["spec"]

train, ev = [], []
for pid, p in prompts.items():
    spec = labels.get(pid)
    if spec is None:
        continue
    order = list(p["schema"]["properties"])
    spec = {k: spec[k] for k in order}
    if p["split"] == "train":
        train.append({"id": pid, "messages": p["messages"], "completion": json.dumps(spec, ensure_ascii=False)})
    else:
        ev.append({"id": pid, "source": p["source"], "hint": p["hint"], "messages": p["messages"],
                   "schema": p["schema"], "unique": p["unique"], "target": spec})
for name, rows in (("sft_train.jsonl", train), ("eval.jsonl", ev)):
    with (D / name).open("w") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
print(f"train {len(train)}, eval {len(ev)} (of {sum(p['split'] == 'train' for p in prompts.values())} and "
      f"{sum(p['split'] == 'eval' for p in prompts.values())} prompts)")
