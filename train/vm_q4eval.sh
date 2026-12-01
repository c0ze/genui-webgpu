#!/usr/bin/env bash
# On the Colab VM, after vm_convert.sh: unpack the shipped q4f16_1 shards back into HF
# models (q4_dequant.py) and run the eval on them, to measure what the page runs.
set -euo pipefail
cd /content/genui
while pgrep -f 'vm_eval.py' > /dev/null; do sleep 20; done   # the 4B re-run, if any
for size in 1.7b 0.6b; do
  [ "$size" = 1.7b ] && base=Qwen/Qwen3-1.7B || base=Qwen/Qwen3-0.6B
  python q4_dequant.py --mlc "mlc-$size" --base "$base" --out "q4-$size"
  python vm_eval.py --base "q4-$size" --data eval.jsonl --out "eval-q4-lora-$size.jsonl"
done
echo Q4DONE
