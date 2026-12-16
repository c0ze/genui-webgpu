set -euo pipefail
test -s frozen.json
for key in wsp-bf16 wsp-q4 recovered-q4; do
    python vm_eval.py --base "$key" --data eval.jsonl --out "eval-$key.jsonl"
done
