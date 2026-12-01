#!/usr/bin/env python3
"""Write the target spec of every prompt with a strong model (Claude, through the
`claude` CLI), validate it against that prompt's own schema, and keep the valid ones.

    python3 train/label.py [--batch 20] [--jobs 6] [--model opus]

Reads train/data/prompts.jsonl, appends to train/data/labels.jsonl (resumable: ids
already labelled are skipped). A spec is kept only if it passes the prompt's JSON
schema (jsonschema) and the page's tidy rule (no unique-per-row badge or group).
The strong model sees exactly the page's prompt plus the slots' allowed values.
"""
import argparse
import json
import re
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import jsonschema

HERE = Path(__file__).resolve().parent
PROMPTS = HERE / "data" / "prompts.jsonl"
LABELS = HERE / "data" / "labels.jsonl"
REJECTS = HERE / "data" / "rejects.jsonl"
SLOTS = ["layout", "style", "title", "primary", "secondary", "badge", "image", "date",
         "columns", "sort_by", "sort_desc", "group_by", "reason"]

GUIDE = """You are writing reference answers for fine-tuning a small model. Each item below is one
request the small model gets: the same system prompt (given once, first) and one user message
describing a dataset (the model never sees the rows), sometimes with a viewer's request.
For each item, write the layout spec a careful UI designer would choose.

Rules:
- Follow the system prompt's definitions exactly. Use only the allowed values listed for each slot.
- A viewer's request wins over defaults: sorting, grouping, style, layout, or "only show X"
  (then columns are just those fields, primary among them when it fits).
- primary: what a person reads first: a name, title, headline, message. Never an id, hash,
  uuid, code or url when a readable field exists. With coded keys (f1, col_2), judge by the example.
- columns: 3 to 6 fields that matter, primary first. Leave out noise: uuid, etag, checksum,
  tenant_id, owner_id, revision, version counters, href/self links, internal scores, created_at /
  updated_at audit stamps, meta.* sync info, unless the viewer asks or nothing better exists.
- badge: a short category a reader scans (status, genre, level), or none. Never unique per row.
- group_by: none unless the viewer asks, or the data is plainly a few clear categories worth
  sections. Never a unique-per-row field.
- sort_by: the field a person would rank by (score, date, magnitude), or none; sort_desc true
  for "most/highest/newest/worst" orderings. For a timeline, sort by the date.
- secondary: a long text body when there is one, else a useful second line, or none.
- image and date: the image / date field when the layout uses it, else none. gallery needs image.
- style: by subject: logs, metrics, infrastructure -> terminal; games, retro, old computers ->
  workbench; films, books, people, articles -> editorial; else paper. A viewer's look request wins.
- title: a short heading naming what the rows are (2 to 5 words, at most 60 characters).
- reason: a few words, at most 80 characters, plain English.

Answer with one JSON array only, no prose and no code fence: one object per item, in order,
each {"id": ..., "spec": {...}} with the spec's keys in this order: """ + ", ".join(SLOTS) + "."


def allowed(schema):
    lines = []
    for k in SLOTS:
        p = schema["properties"][k]
        if "enum" in p:
            lines.append(f"  {k}: one of {json.dumps(p['enum'])}")
        elif p.get("type") == "array":
            lines.append(f"  {k}: 1-6 of {json.dumps(p['items']['enum'])}")
    return "\n".join(lines)


def batch_prompt(items):
    system = items[0]["messages"][0]["content"]
    parts = [GUIDE, "\n\n=== The small model's system prompt ===\n" + system]
    for it in items:
        parts.append(f"\n\n=== Item {it['id']} ===\n{it['messages'][1]['content']}\nAllowed values:\n{allowed(it['schema'])}")
    return "".join(parts)


def tidy(spec, item):
    unique = set(item["unique"])
    if spec.get("group_by") in unique: spec["group_by"] = "none"
    if spec.get("badge") in unique: spec["badge"] = "none"
    cols = []
    for c in spec.get("columns", []):
        if c not in cols: cols.append(c)
    spec["columns"] = cols
    return {k: spec[k] for k in SLOTS if k in spec}


def call(text, model):
    with tempfile.TemporaryDirectory() as d:
        r = subprocess.run(["claude", "-p", "--model", model, "--tools", "", "--strict-mcp-config",
                            "--setting-sources", "", "--no-session-persistence", "--output-format", "json"],
                           input=text, text=True, capture_output=True, cwd=d, timeout=900)
    if r.returncode:
        raise RuntimeError(f"claude exited {r.returncode}: {r.stderr[-400:]}")
    body = json.loads(r.stdout)["result"]
    m = re.search(r"\[[\s\S]*\]", body)
    return json.loads(m.group(0))


lock = threading.Lock()


def label(items, model):
    try:
        answers = call(batch_prompt(items), model)
    except Exception as e:  # one bad batch must not stop the run
        print("batch failed:", items[0]["id"], e, file=sys.stderr, flush=True)
        return 0
    by_id = {a.get("id"): a.get("spec") for a in answers if isinstance(a, dict)}
    ok = 0
    with lock:
        with LABELS.open("a") as good, REJECTS.open("a") as bad:
            for it in items:
                spec = by_id.get(it["id"])
                why = None
                if not isinstance(spec, dict):
                    why = "missing"
                else:
                    spec = tidy(spec, it)
                    try:
                        jsonschema.validate(spec, it["schema"])
                    except jsonschema.ValidationError as e:
                        why = e.message[:200]
                if why:
                    bad.write(json.dumps({"id": it["id"], "why": why, "spec": spec}) + "\n")
                else:
                    good.write(json.dumps({"id": it["id"], "spec": spec}) + "\n")
                    ok += 1
    print(f"{items[0]['id']}: {ok}/{len(items)}", flush=True)
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--batch", type=int, default=20)
    ap.add_argument("--jobs", type=int, default=6)
    ap.add_argument("--model", default="opus")
    ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args()
    items = [json.loads(l) for l in PROMPTS.open()]
    done = {json.loads(l)["id"] for l in LABELS.open()} if LABELS.exists() else set()
    todo = [it for it in items if it["id"] not in done]
    if a.limit:
        todo = todo[:a.limit]
    # Batches share one system prompt; keep the eval items in their own batches.
    batches = []
    for split in ("eval", "train"):
        xs = [it for it in todo if it["split"] == split]
        batches += [xs[i:i + a.batch] for i in range(0, len(xs), a.batch)]
    print(f"{len(todo)} to label in {len(batches)} batches", flush=True)
    with ThreadPoolExecutor(a.jobs) as ex:
        total = sum(ex.map(lambda b: label(b, a.model), batches))
    print(f"kept {total} of {len(todo)}")


if __name__ == "__main__":
    main()
