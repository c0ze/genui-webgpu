"""Only after final.sh and downloads. Use the project's exact scorer unchanged."""

import json
import sys
from pathlib import Path

import numpy as np

TRAIN = Path(__file__).resolve().parents[1]
OUT = TRAIN / "runs/wsp"
NEW = [
    ("wsp-bf16", "1.7B + WSP"),
    ("wsp-q4", "1.7B + WSP, q4"),
    ("recovered-q4", "1.7B + LoRA + recovery, q4"),
]


def main():
    assert (OUT / "frozen.json").is_file()
    for key, _ in NEW:
        assert len((OUT / f"eval-{key}.jsonl").read_text().splitlines()) == 102
    sys.path.insert(0, str(TRAIN))
    import score

    ev = score.ev
    assert len(ev) == 102
    pairs = score.MODELS[3:6] + NEW
    answers = {}
    for key, label in pairs:
        score.RUN = OUT if (key, label) in NEW else TRAIN / "runs/colab"
        answers[key] = score.load(key)
        assert set(answers[key]) == set(ev)
    ref = {i: e["target"] for i, e in ev.items()}
    sections = []
    for title, ids in [
        ("All", list(ev)),
        ("Real", [i for i in ev if i.startswith("real-")]),
        ("Synthetic", [i for i in ev if not i.startswith("real-")]),
        ("Hint", [i for i, e in ev.items() if e["hint"]]),
    ]:
        sections.append(
            score.table(
                [
                    (label, score.compare(answers[key], ref, ids))
                    for key, label in pairs
                ],
                "Claude Opus",
                ids,
                title,
            )
        )
    sections.append(
        "\n".join(
            f"- {label} valid JSON {sum(bool(a) for a in answers[key].values())}/102"
            for key, label in pairs
        )
    )
    # Paired cluster bootstrap. Hints and synthetic examples from one source stay together.
    groups = sorted({e["source"] for e in ev.values()})
    sample = np.random.default_rng(20261217).integers(
        len(groups), size=(10000, len(groups))
    )

    def counts(key, i):
        a = answers[key][i]
        eq = [int(bool(a) and a[k] == ref[i][k]) for k in score.SLOTS]
        return np.array([*eq, sum(eq) / 10, all(eq)], dtype=float)

    stats = {}
    for key, against in [
        ("wsp-bf16", "base-1.7b"),
        ("wsp-q4", "base-1.7b"),
        ("recovered-q4", "q4-lora-1.7b"),
    ]:
        change = np.array([counts(key, i) - counts(against, i) for i in ev])
        membership = np.array([[e["source"] == g for e in ev.values()] for g in groups])
        reps = (membership @ change)[sample].sum(1) / membership.sum(1)[sample].sum(1)[
            :, None
        ]
        stats[key] = dict(
            against=against,
            clusters=len(groups),
            points=dict(
                zip(
                    score.SLOTS + ["slot mean", "all 10"],
                    (
                        100
                        * np.vstack(
                            [change.mean(0), np.quantile(reps, [0.025, 0.975], axis=0)]
                        )
                    )
                    .T.round(2)
                    .tolist(),
                )
            ),
        )
    (OUT / "score.md").write_text("\n\n".join(sections) + "\n")
    (OUT / "intervals.json").write_text(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
