#!/usr/bin/env python3
"""Print N random training pairs (the user message the model sees and the target spec).

    python3 train/show_pairs.py [N] [SEED] > train/data/sample-pairs.md
"""
import json
import random
import sys
from pathlib import Path

D = Path(__file__).resolve().parent / "data"
n = int(sys.argv[1]) if len(sys.argv) > 1 else 20
random.seed(int(sys.argv[2]) if len(sys.argv) > 2 else 1)
prompts = {(p := json.loads(l))["id"]: p for l in (D / "prompts.jsonl").open()}
labels = [json.loads(l) for l in (D / "labels.jsonl").open()]
labels = [x for x in labels if prompts[x["id"]]["split"] == "train"]
for k, x in enumerate(random.sample(labels, n), 1):
    p = prompts[x["id"]]
    s = x["spec"]
    print(f"### {k}. {p['source']} (`{x['id']}`; {', '.join(p.get('notes', []))})\n")
    print("```\n" + p["messages"][1]["content"] + "\n```\n")
    print(f"→ **{s['layout']}**, {s['style']}, “{s['title']}”: primary `{s['primary']}`, secondary `{s['secondary']}`, "
          f"badge `{s['badge']}`, image `{s['image']}`, date `{s['date']}`, columns `{', '.join(s['columns'])}`, "
          f"sort `{s['sort_by']}`{' desc' if s['sort_desc'] else ''}, group `{s['group_by']}`. _{s['reason']}_\n")
