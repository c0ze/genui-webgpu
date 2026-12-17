#!/usr/bin/env python3
"""Join MiniUI prompts and validated labels into sft_train.jsonl & eval.jsonl."""
import json
from pathlib import Path

D = Path(__file__).resolve().parent / "data"
DESIGN_KEYS = ["aesthetic", "surface", "density", "corners", "typography", "accent_mode"]

prompts = {p["id"]: p for p in (json.loads(l) for l in (D / "prompts.jsonl").open())}
labels = {x["id"]: x["spec"] for x in (json.loads(l) for l in (D / "labels.jsonl").open())}

train, ev = [], []
for pid, p in prompts.items():
    spec = labels.get(pid)
    if spec is None:
        continue
    order = list(p["schema"]["properties"])
    ordered = {k: spec[k] for k in order}
    ordered["design"] = {k: ordered["design"][k] for k in DESIGN_KEYS}
    if p["split"] == "train":
        train.append({
            "id": pid,
            "policy_id": p["policy_id"],
            "messages": p["messages"],
            "completion": json.dumps(ordered, ensure_ascii=False),
        })
    else:
        ev.append({
            "id": pid,
            "source": p["source"],
            "hint": p["hint"],
            "policy_id": p["policy_id"],
            "policy_locks": p["policy_locks"],
            "messages": p["messages"],
            "schema": p["schema"],
            "unique": p["unique"],
            "target": ordered,
        })

for name, rows in (("sft_train.jsonl", train), ("eval.jsonl", ev)):
    with (D / name).open("w") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

print(
    f"train {len(train)}, eval {len(ev)} "
    f"(of {sum(p['split'] == 'train' for p in prompts.values())} and "
    f"{sum(p['split'] == 'eval' for p in prompts.values())} prompts)"
)
