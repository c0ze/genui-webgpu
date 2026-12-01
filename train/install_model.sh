#!/usr/bin/env bash
# Put a converted model where the page serves it:
#   train/install_model.sh 1.7b   → models/Qwen3-1.7B-genui-q4f16_1-MLC/resolve/main/
# Joins the parts colab_run.py downloaded (made on the VM by vm_convert.sh and q4f16.py)
# and checks each shard's md5 against tensor-cache.json. Only the weights are ours: the
# page reuses WebLLM 0.2.88's prebuilt model library for the same base and quantization,
# so the chat config and tokenizer are mlc-ai's own for that base.
set -euo pipefail
SIZE=${1:-1.7b}
case $SIZE in 1.7b) BASE=Qwen3-1.7B ;; 0.6b) BASE=Qwen3-0.6B ;; *) echo "size: 1.7b or 0.6b"; exit 1 ;; esac
ROOT=$(cd "$(dirname "$0")/.." && pwd)
RUN=$ROOT/train/runs/colab
OUT=$ROOT/models/$BASE-genui-q4f16_1-MLC/resolve/main
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cat "$RUN"/mlc-$SIZE.tar.part* | tar xf - -C "$TMP"
mkdir -p "$OUT"
cp "$TMP/mlc-$SIZE"/params_shard_*.bin "$TMP/mlc-$SIZE"/tensor-cache.json "$OUT/"
python3 - "$OUT" <<'PY'
import hashlib, json, sys
from pathlib import Path
out = Path(sys.argv[1])
for shard in json.load(open(out / "tensor-cache.json"))["records"]:
    got = hashlib.md5((out / shard["dataPath"]).read_bytes()).hexdigest()
    assert got == shard["md5sum"], (shard["dataPath"], got, shard["md5sum"])
print("md5 of every shard as tensor-cache.json says")
PY
for f in mlc-chat-config.json tokenizer.json tokenizer_config.json vocab.json merges.txt; do
  curl -sfL "https://huggingface.co/mlc-ai/$BASE-q4f16_1-MLC/resolve/main/$f" -o "$OUT/$f"
done
du -sh "$OUT"
echo "served at http://localhost:8798/models/$BASE-genui-q4f16_1-MLC/ (python3 -m http.server 8798 --bind 127.0.0.1)"
