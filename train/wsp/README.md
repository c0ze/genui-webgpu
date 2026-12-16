# Qwen3-1.7B weight edits and Q4 recovery

Run from the repo root. Keep the first terminal open with `bash train/wsp/session.sh`. It tries L4, G4 and A100 in order. Type `exit` in that terminal to release the VM. The script also stops it on EOF or interrupt.

In a second terminal run these commands one stage at a time. Wait for `POLL done` before starting the next job. A failed job reports `POLL dead` and prints the log tail. The optional path after `prepare` can point to the ignored adapters archive in the main checkout.

```sh
python train/wsp/remote.py prepare
python train/wsp/remote.py poll
python train/wsp/remote.py run 'bash develop.sh'
python train/wsp/remote.py poll
python train/wsp/remote.py fetch edit.json recovery.json frozen.json
```

Inspect the four general answers in edit.json and frozen.json. Selection uses the mean negative log probability of the reference first token among the candidate first tokens at each slot. Repeated prefixes count once. This diagnostic uses teacher forcing, so an exact field match can be lower. The 85 development examples are distinct from the 1,452 fitting examples by dataset seed. The historical LoRA saw all 1,537 examples. Its development numbers measure retention on seen data.

Only `final` uploads the held-out data. It runs the unchanged vm_eval.py once per frozen candidate. Then download results and score locally with Python and NumPy.

```sh
python train/wsp/remote.py final
python train/wsp/remote.py poll
python train/wsp/remote.py fetch eval-wsp-bf16.jsonl eval-wsp-q4.jsonl eval-recovered-q4.jsonl
python train/wsp/benchmark.py
python train/wsp/remote.py fetch mlc-1.7b-wsp.tar.part{00..09}
```

For a local byte check, download the official tensor-cache.json and mlc-chat-config.json from mlc-ai/Qwen3-1.7B-q4f16_1-MLC into train/runs/wsp/official-1.7b. Run `python train/wsp/inspect_bundle.py mlc-1.7b-wsp`. Keep the bundle separate from the shipped model. To stage it for WebLLM, concatenate the numbered parts in order and extract the tar into a new directory. Beside its shards, copy tokenizer.json, tokenizer_config.json, vocab.json and merges.txt from the installed 1.7B model. Use the same prebuilt Qwen3-1.7B-q4f16_1 library.

## CPU diagnostics

Use Python with PyTorch, PEFT, transformers and NumPy. Set BASE to a local Qwen/Qwen3-1.7B snapshot. Extract lora-1.7b under train/runs/wsp and fetch the two official metadata files as above. No CPU step opens the final benchmark.

```sh
python train/wsp/test_quant.py
cd train/data
python ../wsp/pilot.py "$BASE" ../runs/wsp/lora-1.7b
python ../wsp/edit.py --cpu-pilot "$BASE"
cd ../runs/wsp
python ../../wsp/pack_pilot.py "$BASE"
python ../../q4_dequant.py --mlc mlc-1.7b-pilot --base "$BASE" --out dequant-pilot
tar cf - mlc-1.7b-pilot | split -b 100M -d -a 2 - mlc-1.7b-pilot.tar.part
python ../../wsp/inspect_bundle.py mlc-1.7b-pilot
```

For the matched training-slice comparison, set SHIPPED to the installed 1.7B resolve/main directory and run from train/runs/wsp.

```sh
python ../../q4_dequant.py --mlc "$SHIPPED" --base "$BASE" --out dequant-stock
cd ../../data
python ../wsp/retention.py "$BASE" ../runs/wsp/dequant-stock ../runs/wsp/dequant-pilot
```

Run `python ../../wsp/diff_pack.py "$SHIPPED"` from train/runs/wsp with both dequantized snapshots present to count the exact parameter changes.
