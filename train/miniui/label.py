#!/usr/bin/env python3
"""Label MiniUI + 6-axis Design System + Style Contract prompts using GPT-6.3 Astra
(`codex exec`) or Claude (`claude -p`), validating every answer against its JSON schema.

    python3 train/miniui/label.py --teacher codex --model gpt-6.3-astra --batch 12 --jobs 4
    python3 train/miniui/label.py --teacher claude --model opus --batch 15 --jobs 6

Reads train/miniui/data/prompts.jsonl and appends valid specs to train/miniui/data/labels.jsonl
(resumable: already-labeled ids are skipped).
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
DATA = HERE / "data"
PROMPTS = DATA / "prompts.jsonl"
LABELS = DATA / "labels.jsonl"
REJECTS = DATA / "rejects.jsonl"

SLOTS = [
    "layout", "design", "summary_strip", "filter_bar", "title",
    "primary", "secondary", "badge", "image", "date", "metric_field",
    "columns", "sort_by", "sort_desc", "group_by", "reason",
]
DESIGN_KEYS = ["aesthetic", "surface", "density", "corners", "typography", "accent_mode"]

GUIDE = """You are writing gold reference specs for training a small browser-local MiniUI model.
Each item gives the exact system prompt (including any MANDATORY STYLE & COMPONENT CONTRACT) and
user dataset description (never raw rows), plus the allowed values for every schema slot.

Rules:
- Strictly obey every enum constraint and every rule in the item's MANDATORY STYLE & COMPONENT CONTRACT.
- Viewer requests ("show as carousel", "kanban by status", "worst runs first", etc.) override defaults unless forbidden by the contract.
- Choose expressive MiniUI components that truly fit the data:
  - carousel: visual items/posters/screenshots or featured showcase slides
  - accordion: FAQs, docs, long notes, or expandable structured items
  - tabs / kanban: categorical datasets with 2-6 clear groups (always set group_by!)
  - split_panel: rich records best inspected side-by-side in a master-detail workspace
  - bento: curated highlights with a clear #1 featured item
  - data_grid: numeric/benchmark comparisons where sorting & inline metric bars shine
  - timeline: chronological events, logs, or releases (sort by date)
  - gallery / cards: when simpler visual or card grids fit best
- Pick cohesive 6-axis `design` tokens matching the subject AND contract (`aesthetic`, `surface`, `density`, `corners`, `typography`, `accent_mode`).
- Enable `summary_strip` when numeric aggregates or multi-record KPIs add real value; enable `filter_bar` for >=5 rows or searchable/categorical collections.
- Set `metric_field` to the most meaningful numeric measure (not an id/year) for inline proportional bars, or "none".
- primary: human-readable title/name (never an id/hash/url). badge & group_by: low-cardinality category or "none" (never unique per row).
- columns: 3-6 most useful fields, primary first, dropping noise (uuid, etag, audit timestamps unless asked).
- title: 2-5 words, <=60 chars. reason: concise justification, <=100 chars.

Answer with ONE JSON array only, no prose and no markdown fences:
[{"id": "...", "spec": { ... }}, ...]
with spec keys in exact order: """ + ", ".join(SLOTS) + "."


def allowed_text(schema):
    lines = []
    props = schema["properties"]
    for k in SLOTS:
        p = props[k]
        if k == "design":
            for dk in DESIGN_KEYS:
                lines.append(f"  design.{dk}: one of {json.dumps(p['properties'][dk]['enum'])}")
        elif "enum" in p:
            lines.append(f"  {k}: one of {json.dumps(p['enum'])}")
        elif p.get("type") == "array":
            lines.append(f"  {k}: 1-6 of {json.dumps(p['items']['enum'])}")
        elif p.get("type") == "boolean":
            lines.append(f"  {k}: boolean")
    return "\n".join(lines)


def batch_prompt(items):
    parts = [GUIDE]
    for it in items:
        sys_msg = it["messages"][0]["content"]
        usr_msg = it["messages"][1]["content"]
        contract = ""
        marker = "=== MANDATORY STYLE & COMPONENT CONTRACT ==="
        if marker in sys_msg:
            contract = "\n" + sys_msg[sys_msg.index(marker):]
        parts.append(
            f"\n\n=== Item {it['id']} ===\n{usr_msg}{contract}\nAllowed values:\n{allowed_text(it['schema'])}"
        )
    return "".join(parts)


def tidy(spec, item):
    unique = set(item["unique"])
    if spec.get("group_by") in unique:
        spec["group_by"] = "none"
    if spec.get("badge") in unique:
        spec["badge"] = "none"
    cols = []
    for c in spec.get("columns", []):
        if c not in cols:
            cols.append(c)
    spec["columns"] = cols[:6]
    if isinstance(spec.get("design"), dict):
        spec["design"] = {k: spec["design"][k] for k in DESIGN_KEYS if k in spec["design"]}
    return {k: spec[k] for k in SLOTS if k in spec}


def call_teacher(text, teacher, model):
    with tempfile.TemporaryDirectory() as d:
        if teacher == "codex":
            out_file = Path(d) / "last.txt"
            cmd = [
                "codex", "exec",
                "-m", model,
                "--skip-git-repo-check",
                "--sandbox", "read-only",
                "-c", 'model_reasoning_effort="high"',
                "-o", str(out_file),
                "-",
            ]
            r = subprocess.run(cmd, input=text, text=True, capture_output=True, cwd=d, timeout=900)
            if r.returncode:
                raise RuntimeError(f"codex exited {r.returncode}: {r.stderr[-400:]}")
            body = out_file.read_text() if out_file.exists() else r.stdout
        else:
            r = subprocess.run(
                [
                    "claude", "-p", "--model", model, "--tools", "", "--strict-mcp-config",
                    "--setting-sources", "", "--no-session-persistence", "--output-format", "json",
                ],
                input=text, text=True, capture_output=True, cwd=d, timeout=900,
            )
            if r.returncode:
                raise RuntimeError(f"claude exited {r.returncode}: {r.stderr[-400:]}")
            body = json.loads(r.stdout)["result"]
    m = re.search(r"\[[\s\S]*\]", body)
    if not m:
        raise ValueError(f"no JSON array in response: {body[:300]}")
    return json.loads(m.group(0))


lock = threading.Lock()


def label_batch(items, teacher, model):
    try:
        answers = call_teacher(batch_prompt(items), teacher, model)
    except Exception as e:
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
                        why = e.message[:220]
                if why:
                    bad.write(json.dumps({"id": it["id"], "why": why, "spec": spec}) + "\n")
                else:
                    good.write(json.dumps({"id": it["id"], "spec": spec}) + "\n")
                    ok += 1
    print(f"{items[0]['id']}: {ok}/{len(items)}", flush=True)
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--teacher", choices=["codex", "claude"], default="codex")
    ap.add_argument("--model", default="gpt-6.3-astra")
    ap.add_argument("--batch", type=int, default=12)
    ap.add_argument("--jobs", type=int, default=4)
    ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args()

    items = [json.loads(l) for l in PROMPTS.open()]
    done = {json.loads(l)["id"] for l in LABELS.open()} if LABELS.exists() else set()
    todo = [it for it in items if it["id"] not in done]
    if a.limit:
        todo = todo[:a.limit]
    batches = []
    for split in ("eval", "train"):
        xs = [it for it in todo if it["split"] == split]
        batches += [xs[i:i + a.batch] for i in range(0, len(xs), a.batch)]
    print(f"{len(todo)} to label in {len(batches)} batches via {a.teacher}:{a.model}", flush=True)
    with ThreadPoolExecutor(a.jobs) as ex:
        total = sum(ex.map(lambda b: label_batch(b, a.teacher, a.model), batches))
    print(f"kept {total} of {len(todo)}")


if __name__ == "__main__":
    main()
