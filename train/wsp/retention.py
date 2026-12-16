"""Compare first-token decisions on the same 20 dev records for three local checkpoints."""

import gc
import json
import sys
from pathlib import Path

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer

from features import SLOTS, metrics, probe, split


@torch.no_grad()
def main(base, stock, recovered):
    tok = AutoTokenizer.from_pretrained(base)
    dev = split()[1][:20]
    results = {"ids": [r["id"] for r in dev]}
    for name, source in [("merged", base), ("stock", stock), ("recovered", recovered)]:
        model = AutoModelForCausalLM.from_pretrained(source, dtype=torch.float16)
        if name == "merged":
            model = PeftModel.from_pretrained(
                model, "../runs/wsp/lora-1.7b"
            ).merge_and_unload()
        model.eval().float()
        h, v, mask, y = probe(model, tok, dev)
        logits = h @ model.lm_head.weight[v].T
        pred = logits.masked_fill(~mask, -torch.inf).argmax(1)
        if name == "merged":
            teacher = pred
        res = metrics(logits, mask, y)
        res["matches_merged"] = dict(
            zip(SLOTS, (pred == teacher).reshape(-1, 10).sum(0).tolist())
        )
        results[name] = res
        print(name, res, flush=True)
        del model
        gc.collect()
    Path("../runs/wsp/retention.json").write_text(json.dumps(results, indent=2))


if __name__ == "__main__":
    main(*sys.argv[1:])
