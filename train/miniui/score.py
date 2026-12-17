#!/usr/bin/env python3
"""Score MiniUI + 6-axis Design System + Style Contract eval outputs."""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
RUN = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "runs"
FLAT_SLOTS = [
    "layout", "summary_strip", "filter_bar", "primary", "secondary",
    "badge", "image", "date", "metric_field", "sort_by", "sort_desc", "group_by",
]
DESIGN_AXES = ["aesthetic", "surface", "density", "corners", "typography", "accent_mode"]

ev = {(e := json.loads(l))["id"]: e for l in (HERE / "data" / "eval.jsonl").open()}


def tidy(spec, ex):
    if not spec:
        return None
    spec = dict(spec)
    if spec.get("group_by") in ex["unique"]:
        spec["group_by"] = "none"
    if spec.get("badge") in ex["unique"]:
        spec["badge"] = "none"
    return spec


def obeys_locks(spec, locks):
    if not spec or not locks:
        return True
    d = spec.get("design") or {}
    for k in DESIGN_AXES:
        if locks.get(k) and d.get(k) not in locks[k]:
            return False
    if locks.get("forbiddenLayouts") and spec.get("layout") in locks["forbiddenLayouts"]:
        return False
    if isinstance(locks.get("summary_strip"), bool) and spec.get("summary_strip") != locks["summary_strip"]:
        return False
    if isinstance(locks.get("filter_bar"), bool) and spec.get("filter_bar") != locks["filter_bar"]:
        return False
    return True


def compare(got, ref, ids):
    n = len(ids) or 1
    s = {k: 0 for k in FLAT_SLOTS + DESIGN_AXES}
    jac = first = design_all = lock_ok = valid = 0
    for i in ids:
        g, r = got.get(i), ref.get(i)
        if not g or not r:
            continue
        valid += 1
        for k in FLAT_SLOTS:
            s[k] += int(g.get(k) == r.get(k))
        gd, rd = g.get("design") or {}, r.get("design") or {}
        d_eq = [gd.get(k) == rd.get(k) for k in DESIGN_AXES]
        for k, e in zip(DESIGN_AXES, d_eq):
            s[k] += int(e)
        design_all += int(all(d_eq))
        lock_ok += int(obeys_locks(g, ev[i].get("policy_locks")))
        a, b = set(g.get("columns", [])), set(r.get("columns", []))
        jac += len(a & b) / len(a | b) if (a | b) else 1.0
        first += int(bool(g.get("columns")) and bool(r.get("columns")) and g["columns"][0] == r["columns"][0])
    pct = lambda x: f"{100 * x / n:.0f}"
    return {
        "layout": pct(s["layout"]),
        "design6": pct(design_all),
        "aest": pct(s["aesthetic"]),
        "surf": pct(s["surface"]),
        "kpi": pct(s["summary_strip"]),
        "filt": pct(s["filter_bar"]),
        "prim": pct(s["primary"]),
        "sec": pct(s["secondary"]),
        "metr": pct(s["metric_field"]),
        "grp": pct(s["group_by"]),
        "colsJ": f"{jac / n:.2f}",
        "col1": pct(first),
        "locks": pct(lock_ok),
        "valid": f"{valid}/{len(ids)}",
    }


def main():
    ref = {i: e["target"] for i, e in ev.items()}
    files = sorted(RUN.glob("eval-*.jsonl"))
    if not files:
        print("No eval-*.jsonl files in", RUN)
        return
    cols = ["layout", "design6", "aest", "surf", "kpi", "filt", "prim", "sec", "metr", "grp", "colsJ", "col1", "locks", "valid"]
    lines = ["| model | " + " | ".join(cols) + " |", "|---" * (len(cols) + 1) + "|"]
    for f in files:
        name = f.stem.removeprefix("eval-")
        got = {
            (x := json.loads(l))["id"]: tidy(x["spec"], ev[x["id"]]) if x.get("spec") else None
            for l in f.open()
        }
        row = compare(got, ref, list(ev))
        lines.append(f"| {name} | " + " | ".join(row[c] for c in cols) + " |")
    out = "\n".join(lines) + "\n"
    (RUN / "score.md").write_text(out)
    print(out)


if __name__ == "__main__":
    main()
