#!/usr/bin/env python3
"""Write a Qwen3 model as MLC q4f16_1 weights for WebLLM, without MLC's compiler.

    python q4f16.py --model merged-1.7b --layout tensor-cache.json --out mlc-1.7b [--check DIR]

`mlc_llm convert_weight` (nightly 0.26.dev6 with mlc_ai 0.26.dev246) segfaulted while
compiling its quantize function, on cachyos's CPU and on Colab's CPU and CUDA alike, so
this does the same arithmetic in numpy. The layout (every record's name, shape, dtype,
shard and offset) is mlc-ai's own published tensor-cache.json for the base model, so the
result fits WebLLM's prebuilt model library; only the bytes and the shards' md5 change.

The quantization is MLC's GroupQuantize q4f16_1 (mlc_llm/quantization/group_quantization.py,
`_quantize`, and utils.py `pack_weight`), with the weight in float16 and every step rounded to
float16, as the compiled code does it:
    max_abs = max |w| over a group of 32 along K
    scale   = max_abs * fp16(1/7)        TVM turns the division by the constant 7 into this
    q       = min(max(round(w / scale + 7), 0), 14)      round = half away from zero
    packed  = sum of q[8i + j] << 4j over j = 0..7, one uint32
The reciprocal and the rounding were found by comparing with mlc-ai's published
Qwen3-0.6B shards: with them the embedding's 4.9 M scales and 155.6 M values are equal
to theirs (with max_abs / 7 a third of the scales are one ulp higher; with ties to even
0.4% of the values differ by one). `--check DIR` compares the output with the shards in
DIR byte for byte (mlc-ai's own conversion of the same weights).
"""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import torch
from safetensors.torch import load_file

GROUP, MAX_INT, PER_U32 = 32, 7, 8


def hf_weights(model_dir):
    """The model's tensors as float16 numpy arrays, under MLC's names (q, k, v joined as
    c_attn; gate and up joined as gate_up_proj)."""
    t = {}
    for f in sorted(Path(model_dir).glob("*.safetensors")):
        t.update({k: v.to(torch.float16).numpy() for k, v in load_file(str(f)).items()})
    out = {}
    for k, v in t.items():
        if k.endswith((".k_proj.weight", ".v_proj.weight", ".up_proj.weight")):
            continue
        if k.endswith(".q_proj.weight"):
            p = k[: -len("q_proj.weight")]
            out[p.replace("self_attn.", "self_attn.c_attn.").rstrip(".") + ".weight"] = np.concatenate(
                [v, t[p + "k_proj.weight"], t[p + "v_proj.weight"]])
        elif k.endswith(".gate_proj.weight"):
            p = k[: -len("gate_proj.weight")]
            out[p + "gate_up_proj.weight"] = np.concatenate([v, t[p + "up_proj.weight"]])
        else:
            out[k] = v
    return out


def quantize(w):
    """MLC q4f16_1 of one float16 [N, K] weight: (q_weight uint32 [N, K/8], q_scale f16 [N, K/32])."""
    n, k = w.shape
    assert k % GROUP == 0, (w.shape, "K must be a multiple of 32")
    g = w.reshape(n, k // GROUP, GROUP)
    max_abs = np.abs(g).max(axis=2)                                     # float16
    scale = (max_abs * np.float16(1 / MAX_INT)).astype(np.float16)
    with np.errstate(divide="ignore", invalid="ignore"):
        x = (g / scale[:, :, None]).astype(np.float16)
        x = (x + np.float16(MAX_INT)).astype(np.float16)
        x = x.astype(np.float32)
        x = np.sign(x) * np.floor(np.abs(x) + 0.5)                      # half away from zero
    x = np.nan_to_num(x, nan=0.0)                                       # a group of zeros: 0/0
    q = np.clip(x, 0, 2 * MAX_INT).astype(np.uint32).reshape(n, k // PER_U32, PER_U32)
    packed = np.zeros((n, k // PER_U32), dtype=np.uint32)
    for j in range(PER_U32):
        packed |= q[:, :, j] << np.uint32(4 * j)
    return packed, scale


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, help="HF model folder (safetensors)")
    ap.add_argument("--layout", required=True, help="mlc-ai's tensor-cache.json for the base model")
    ap.add_argument("--out", required=True)
    ap.add_argument("--check", help="folder with mlc-ai's shards of the same weights")
    a = ap.parse_args()
    layout = json.load(open(a.layout))
    w = hf_weights(a.model)
    done = {}
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    used = set()
    for shard in layout["records"]:
        buf = bytearray(shard["nbytes"])
        for r in shard["records"]:
            name = r["name"]
            if name.endswith((".q_weight", ".q_scale")):
                base = name.rsplit(".", 1)[0] + ".weight"
                if base not in done:
                    done = {base: quantize(w[base])}   # one weight at a time keeps memory low
                    used.add(base)
                arr = done[base][0 if name.endswith(".q_weight") else 1]
            else:
                arr = w[name]
                used.add(name)
            assert list(arr.shape) == r["shape"] and str(arr.dtype) == r["dtype"], (name, arr.shape, arr.dtype, r)
            b = np.ascontiguousarray(arr).tobytes()
            assert len(b) == r["nbytes"], name
            buf[r["byteOffset"]: r["byteOffset"] + len(b)] = b
        (out / shard["dataPath"]).write_bytes(buf)
        shard["md5sum"] = hashlib.md5(buf).hexdigest()
        if a.check:
            ref = (Path(a.check) / shard["dataPath"]).read_bytes()
            diff = int(np.count_nonzero(np.frombuffer(bytes(buf), np.uint8) != np.frombuffer(ref, np.uint8)))
            print(f"check {shard['dataPath']}: {diff} of {len(ref)} bytes differ", flush=True)
        print("wrote", shard["dataPath"], flush=True)
    left = sorted(set(w) - used - {"lm_head.weight"})
    assert not left, f"weights the layout does not hold: {left}"
    json.dump(layout, open(out / "tensor-cache.json", "w"), indent=1)
    print("DONE", out)


if __name__ == "__main__":
    main()
