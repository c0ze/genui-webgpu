"""Small CPU diagnostic on three LoRA layers. Run from train/data, using the local HF cache."""

import json
import sys
from pathlib import Path

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer

from features import batch, split
from quant import pack, quantize, unpack
from recover import projections

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import q4_dequant
import q4f16


@torch.no_grad()
def main(base, adapter):
    model = AutoModelForCausalLM.from_pretrained(base, dtype=torch.float16)
    model = PeftModel.from_pretrained(model, adapter).merge_and_unload().eval().float()
    tok = AutoTokenizer.from_pretrained(base)
    sample = split()[0][:8]
    layers = {
        k: v for k, v in projections(model) if k.split(".")[2] in ("0", "14", "27")
    }
    activations = {}

    def capture(key):
        def hook(module, args):
            activations.setdefault(key, []).append(args[0][valid].clone())

        return hook

    handles = [
        mods[0].register_forward_pre_hook(capture(k)) for k, mods in layers.items()
    ]
    for ids, _, _, sizes in batch(sample, tok, n=4, device="cpu"):
        valid = torch.arange(ids.size(1)) < torch.tensor(sizes)[:, None]
        model.model(ids, use_cache=False)
    for h in handles:
        h.remove()
    report = dict(ids=[r["id"] for r in sample], layers={})
    for key, mods in layers.items():
        w = torch.cat([m.weight for m in mods]).half()
        cal, check = activations[key]
        h = cal.T @ cal
        reference = check @ w.float().T
        row = dict(peak_to_mean=float(h.diagonal().max() / h.diagonal().mean()))
        for mode in ("stock", "clip", "gptq"):
            q, s = quantize(w, None if mode == "stock" else h, mode == "gptq")
            packed = pack(q)
            if mode == "stock":
                ref, scale = q4f16.quantize(w.numpy())
                assert (ref == packed).all() and (scale == s.numpy()).all()
            restored = unpack(q, s)
            assert (restored.numpy() == q4_dequant.dequant(packed, s.numpy())).all()
            row[mode] = float(
                ((w.float() - restored.float()) @ check.T).square().sum()
                / reference.square().sum()
            )
        print(key, row, flush=True)
        report["layers"][key] = row
    Path("../runs/wsp/pilot.json").write_text(json.dumps(report, indent=2))


if __name__ == "__main__":
    main(*sys.argv[1:])
