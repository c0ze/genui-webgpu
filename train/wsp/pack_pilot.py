"""Package the CPU pilot separately from Colab results. Run from train/runs/wsp."""

import json
import os
import sys
from pathlib import Path

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer

from features import split
from recover import calibrate, pack_model, projections, verify, write


@torch.no_grad()
def main(base):
    here = Path.cwd()
    os.chdir("../../data")
    sample = split()[0][:16]
    os.chdir(here)
    model = AutoModelForCausalLM.from_pretrained(base, dtype=torch.float16)
    model = PeftModel.from_pretrained(model, "lora-1.7b").merge_and_unload().eval()
    tok = AutoTokenizer.from_pretrained(base)
    print("collecting CPU pilot activations")
    grams = calibrate(model.float(), tok, sample)
    model.half()
    print("packing", len(grams))
    orig = {m: m.weight for _, mods in projections(model) for m in mods}
    arrays, stats = pack_model(model, orig, grams, "gptq")
    dest = Path("mlc-1.7b-pilot")
    official = Path("official-1.7b")
    write(arrays, official, dest)
    layout = verify(official, dest)
    print("verified", layout)
    Path("pilot-pack.json").write_text(
        json.dumps(
            dict(layout=layout, layers=stats, calibration=[r["id"] for r in sample]),
            indent=2,
        )
    )


if __name__ == "__main__":
    main(sys.argv[1])
