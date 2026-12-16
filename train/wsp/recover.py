"""Calibration, MLC serialization and training-only candidate selection."""

import hashlib
import json
import shutil
from pathlib import Path

import numpy as np
import torch

from features import BASE, batch, load, metrics, probe, split
from quant import pack, quantize, unpack

GROUPS = {
    "self_attn.c_attn": ("q_proj", "k_proj", "v_proj"),
    "self_attn.o_proj": ("o_proj",),
    "mlp.gate_up_proj": ("gate_proj", "up_proj"),
    "mlp.down_proj": ("down_proj",),
}


def projections(model):
    for i, layer in enumerate(model.model.layers):
        for key, parts in GROUPS.items():
            parent = getattr(layer, key.split(".")[0])
            yield f"model.layers.{i}.{key}", [getattr(parent, p) for p in parts]


def calibrate(model, tok, rows):
    grams = {}

    def hook(key):
        def capture(module, args):
            x = args[0][valid].float()
            if key not in grams:
                grams[key] = x.T @ x
            else:
                grams[key].addmm_(x.T, x)

        return capture

    handles = [
        mods[0].register_forward_pre_hook(hook(key)) for key, mods in projections(model)
    ]
    for ids, _, _, sizes in batch(rows, tok, device=model.device):
        valid = (
            torch.arange(ids.size(1), device=ids.device)
            < torch.tensor(sizes, device=ids.device)[:, None]
        )
        model.model(ids, use_cache=False)
    for handle in handles:
        handle.remove()
    return grams


def pack_model(model, original, grams, mode):
    arrays, stats = {}, {}

    def store(name, q, s):
        arrays[name + ".q_weight"] = pack(q)
        arrays[name + ".q_scale"] = s.cpu().numpy()

    embed = model.model.embed_tokens.weight
    # Keep the tied embedding on the stock path. Bound temporary allocations.
    packed, scales = [], []
    for chunk in embed.split(4096):
        q, s = quantize(chunk)
        packed.append(pack(q))
        scales.append(s.cpu().numpy())
        chunk.copy_(unpack(q, s))
    arrays["model.embed_tokens.q_weight"] = np.concatenate(packed)
    arrays["model.embed_tokens.q_scale"] = np.concatenate(scales)
    for name, param in model.named_parameters():
        if param.ndim == 1:
            arrays[name] = param.cpu().numpy()
    for name, mods in projections(model):
        h = grams[name]
        w = torch.cat([original[m].to(h.device) for m in mods])
        q, s = quantize(w, None if mode == "stock" else h, mode == "gptq")
        assert torch.isfinite(s).all() and torch.isfinite(q).all(), name
        store(name, q, s)
        restored = unpack(q, s)
        for part, m in zip(restored.split([len(m.weight) for m in mods]), mods):
            m.weight.copy_(part)
        energy = lambda a: ((a @ h) * a).sum().item()
        diff = restored.float() - w.float()
        stats[name] = dict(
            changed=int((diff != 0).sum()),
            relative_mse=energy(diff) / energy(w.float()),
            peak_to_mean=float(h.diagonal().max() / h.diagonal().mean()),
        )
    return arrays, stats


def write(arrays, official, dest):
    layout = json.loads((official / "tensor-cache.json").read_text())
    dest.mkdir(exist_ok=True)
    for shard in layout["records"]:
        buf = bytearray(shard["nbytes"])
        for r in shard["records"]:
            a = arrays.pop(r["name"])
            assert (
                list(a.shape) == r["shape"]
                and str(a.dtype) == r["dtype"]
                and a.nbytes == r["nbytes"]
            )
            b = r["byteOffset"]
            assert 0 <= b <= len(buf) - a.nbytes
            buf[b : b + a.nbytes] = a.tobytes()
        (dest / shard["dataPath"]).write_bytes(buf)
        shard["md5sum"] = hashlib.md5(buf).hexdigest()
    assert not arrays
    (dest / "tensor-cache.json").write_text(json.dumps(layout, indent=1))
    shutil.copy(official / "mlc-chat-config.json", dest)


def verify(official, dest):
    layout = json.loads((official / "tensor-cache.json").read_text())
    actual = json.loads((dest / "tensor-cache.json").read_text())
    for expected, shard in zip(layout["records"], actual["records"], strict=True):
        raw = (dest / shard["dataPath"]).read_bytes()
        assert len(raw) == expected["nbytes"]
        assert hashlib.md5(raw).hexdigest() == shard["md5sum"]
        expected["md5sum"] = shard["md5sum"]
    assert layout == actual
    return layout["metadata"]


@torch.no_grad()
def main():
    fit, dev = split()
    model, tok = load(BASE, "lora-1.7b")
    original = {
        m: m.weight.cpu().clone() for _, mods in projections(model) for m in mods
    }
    embedding = model.model.embed_tokens.weight.cpu().clone()
    norms = [(p, p.cpu().clone()) for p in model.parameters() if p.ndim == 1]
    report = dict(calibration=[r["id"] for r in fit[:128]])
    grams = calibrate(model, tok, fit[:128])

    def score():
        model.bfloat16()
        x, v, mask, y = probe(model, tok, dev)
        result = metrics(x @ model.lm_head.weight[v].float().T, mask, y)
        model.half()
        return result

    report["reference"] = score()
    official = Path("official-1.7b")
    for mode in ["stock", "clip", "gptq"]:
        for p, ref in norms:
            p.copy_(ref)
        model.model.embed_tokens.weight.copy_(embedding)
        arrays, stats = pack_model(model, original, grams, mode)
        dest = Path("packed-" + mode)
        write(arrays, official, dest)
        report[mode] = dict(dev=score(), layers=stats, layout=verify(official, dest))
        print(mode, report[mode]["dev"])
    best = min(["clip", "gptq"], key=lambda mode: report[mode]["dev"]["nll"])
    report["selected"] = best
    Path("packed-" + best).rename("mlc-1.7b-wsp")
    Path("recovery.json").write_text(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
