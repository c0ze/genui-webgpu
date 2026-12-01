#!/usr/bin/env python3
"""Turn MLC q4f16_1 weights back into a Hugging Face model, to evaluate what the page runs.

    python q4_dequant.py --mlc mlc-1.7b --base Qwen/Qwen3-1.7B --out q4-1.7b

Each q_weight/q_scale pair becomes (q - 7) * scale in float16; c_attn is split back into
q, k and v by the base config's head counts, gate_up_proj into gate and up halves. The
result has the q4 rounding of the shipped shards, so vm_eval.py on it measures the
quantized model (in float16 arithmetic, not WebGPU's kernels) and catches a layout error
in q4f16.py, which would wreck the answers.
"""
import argparse
import json
from pathlib import Path

import numpy as np
import torch
from transformers import AutoConfig, AutoModelForCausalLM, AutoTokenizer


def load_mlc(d):
    d = Path(d)
    out = {}
    for shard in json.load(open(d / "tensor-cache.json"))["records"]:
        raw = (d / shard["dataPath"]).read_bytes()
        for r in shard["records"]:
            out[r["name"]] = np.frombuffer(raw, r["dtype"], count=int(np.prod(r["shape"])),
                                           offset=r["byteOffset"]).reshape(r["shape"])
    return out


def dequant(q, scale):
    vals = np.stack([(q >> np.uint32(4 * j)) & np.uint32(15) for j in range(8)], -1).reshape(q.shape[0], -1)
    return ((vals.astype(np.float32) - 7) * np.repeat(scale.astype(np.float32), 32, axis=1)).astype(np.float16)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mlc", required=True)
    ap.add_argument("--base", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    cfg = AutoConfig.from_pretrained(a.base)
    hd = getattr(cfg, "head_dim", None) or cfg.hidden_size // cfg.num_attention_heads
    nq, nkv = cfg.num_attention_heads * hd, cfg.num_key_value_heads * hd
    m = load_mlc(a.mlc)
    sd = {}
    for name in m:
        if name.endswith(".q_scale"):
            continue
        if name.endswith(".q_weight"):
            base = name[: -len(".q_weight")]
            w = dequant(m[name], m[base + ".q_scale"])
            if base.endswith(".c_attn"):
                p = base[: -len("c_attn")]
                sd[p + "q_proj.weight"], sd[p + "k_proj.weight"], sd[p + "v_proj.weight"] = np.split(w, [nq, nq + nkv])
            elif base.endswith(".gate_up_proj"):
                p = base[: -len("gate_up_proj")]
                sd[p + "gate_proj.weight"], sd[p + "up_proj.weight"] = np.split(w, 2)
            else:
                sd[base + ".weight"] = w
        else:
            sd[name] = m[name]
    model = AutoModelForCausalLM.from_pretrained(a.base, dtype=torch.float16)
    state = {k: torch.from_numpy(np.array(v)) for k, v in sd.items()}
    if cfg.tie_word_embeddings:
        state["lm_head.weight"] = state["model.embed_tokens.weight"]
    missing, unexpected = model.load_state_dict(state, strict=False)
    missing = [k for k in missing if k != "lm_head.weight"]
    assert not missing and not unexpected, (missing, unexpected)
    model.save_pretrained(a.out, safe_serialization=True)
    AutoTokenizer.from_pretrained(a.base).save_pretrained(a.out)
    print("DEQUANT", a.out, len(state), "tensors")


if __name__ == "__main__":
    main()
