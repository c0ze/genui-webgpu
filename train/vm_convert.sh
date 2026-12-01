#!/usr/bin/env bash
# On the Colab VM, after training: merge each LoRA into its base (fp16) and write it as
# MLC q4f16_1 weights in mlc-ai's own layout for that base (q4f16.py), then split the
# result into parts small enough for `colab download`.
#
# MLC's own converter is not used: `mlc_llm convert_weight` (nightly 0.26.dev6, mlc_ai
# 0.26.dev246) segfaulted compiling its quantize function on cachyos's CPU and on Colab's
# CPU and CUDA (2026-12-02), with tvm-ffi 0.1.16 and 0.1.13.post3 alike. q4f16.py is
# first run on the base Qwen3-0.6B and compared byte for byte with mlc-ai's published
# shards of it, so the arithmetic is checked before it touches the fine-tuned weights.
set -euo pipefail
cd /content/genui
pip install -q -U huggingface_hub
python - <<'PY'
from huggingface_hub import snapshot_download
for size in ("0.6B", "1.7B"):
    snapshot_download(f"mlc-ai/Qwen3-{size}-q4f16_1-MLC", local_dir=f"official-{size.lower()}",
                      allow_patterns=["tensor-cache.json", "mlc-chat-config.json"] + (["params_shard_*.bin"] if size == "0.6B" else []))
print("official layouts fetched")
PY
BASE06=$(python -c "from huggingface_hub import snapshot_download as s; print(s('Qwen/Qwen3-0.6B'))")
python q4f16.py --model "$BASE06" --layout official-0.6b/tensor-cache.json --out check-0.6b --check official-0.6b | tee check-0.6b.log
for size in 1.7b 0.6b; do
  [ "$size" = 1.7b ] && base=Qwen/Qwen3-1.7B || base=Qwen/Qwen3-0.6B
  [ -f "merged-$size/config.json" ] || python - "$base" "lora-$size" "merged-$size" <<'PY'
import sys, torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer
base, adapter, out = sys.argv[1:]
m = AutoModelForCausalLM.from_pretrained(base, dtype=torch.float16)
m = PeftModel.from_pretrained(m, adapter).merge_and_unload()
m.save_pretrained(out, safe_serialization=True)
AutoTokenizer.from_pretrained(base).save_pretrained(out)
print("merged", out)
PY
  python q4f16.py --model "merged-$size" --layout "official-$size/tensor-cache.json" --out "mlc-$size"
  cp "official-$size/mlc-chat-config.json" "mlc-$size/"
  tar cf "mlc-$size.tar" "mlc-$size"
  split -b 100M -d -a 2 "mlc-$size.tar" "mlc-$size.tar.part"
  ls -la mlc-$size.tar.part*
done
echo CONVERTED
