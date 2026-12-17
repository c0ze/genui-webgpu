#!/usr/bin/env python3
"""Train a Qwen3-1.7B MiniUI + Style-Contract LoRA on Colab and pack it using
GPT-6.3 Astra's activation-aware Hessian Q4 recovery (train/wsp/quant.py + recover.py).

    python3 train/miniui/colab_train_recover.py [--gpu T4] [--epochs 3] [--keep]
"""
import argparse
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
TRAIN = HERE.parent
WSP = TRAIN / "wsp"
RUN = HERE / "runs"
SESSION = "genui-miniui"

VM_PACK = r'''
import json, torch
from pathlib import Path
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer
from huggingface_hub import snapshot_download
from recover import pack_model, projections, verify, write

BASE = "Qwen/Qwen3-1.7B"
ADAPTER = "lora-miniui-1.7b"
SFT = [json.loads(l) for l in open("sft_train.jsonl")]

snapshot_download("mlc-ai/Qwen3-1.7B-q4f16_1-MLC", local_dir="official-1.7b",
                  allow_patterns=["tensor-cache.json", "mlc-chat-config.json"])

tok = AutoTokenizer.from_pretrained(BASE)
base_m = AutoModelForCausalLM.from_pretrained(BASE, dtype=torch.float16, device_map="cuda")
model = PeftModel.from_pretrained(base_m, ADAPTER).merge_and_unload()
model.eval()
model.save_pretrained("merged-miniui-1.7b", safe_serialization=True)
tok.save_pretrained("merged-miniui-1.7b")


def calibrate_sft(model, tok, rows, batch_size=4, max_len=1400):
    """Schema-agnostic activation Gram calibration for MiniUI SFT sequences."""
    grams = {}
    valid_mask = [None]

    def hook(key):
        def capture(module, args):
            x = args[0][valid_mask[0]].float()
            if key not in grams:
                grams[key] = x.T @ x
            else:
                grams[key].addmm_(x.T, x)
        return capture

    handles = [mods[0].register_forward_pre_hook(hook(key)) for key, mods in projections(model)]
    seqs = []
    for r in rows:
        p = tok.apply_chat_template(r["messages"], tokenize=False, add_generation_prompt=True, enable_thinking=False)
        ids = tok(p + r["completion"], add_special_tokens=False)["input_ids"][:max_len]
        seqs.append(ids)
    for i in range(0, len(seqs), batch_size):
        chunk = seqs[i:i + batch_size]
        sizes = [len(s) for s in chunk]
        max_n = max(sizes)
        pad_id = tok.pad_token_id if tok.pad_token_id is not None else tok.eos_token_id
        ids = torch.tensor([s + [pad_id] * (max_n - len(s)) for s in chunk], device=model.device)
        valid_mask[0] = torch.arange(max_n, device=model.device) < torch.tensor(sizes, device=model.device)[:, None]
        model.model(ids, use_cache=False)
    for h in handles:
        h.remove()
    return grams


original = {m: m.weight.cpu().clone() for _, mods in projections(model) for m in mods}
with torch.no_grad():
    grams = calibrate_sft(model, tok, SFT[:128])
    arrays, stats = pack_model(model, original, grams, "gptq")
write(arrays, Path("official-1.7b"), Path("mlc-miniui-1.7b"))
verify(Path("official-1.7b"), Path("mlc-miniui-1.7b"))
Path("pack_stats.json").write_text(json.dumps(stats, indent=2))
print("PACKED MINIUI Q4-RECOVERED OK", flush=True)
'''

JOB_TMPL = r"""set -euo pipefail
cd /content/miniui
export PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
export HF_HUB_DISABLE_PROGRESS_BARS=1
pip install -q -U "transformers>=4.56" peft xgrammar huggingface_hub 2>&1 | tail -3
python -c "import torch; print('GPU:', torch.cuda.get_device_name(0), 'VRAM:', round(torch.cuda.get_device_properties(0).total_memory/1e9, 2))"
python vm_train.py --base Qwen/Qwen3-1.7B --data sft_train.jsonl --out lora-miniui-1.7b --epochs {epochs} --micro 2 --batch 16 --max-len 1400
python vm_pack_miniui.py
python q4_dequant.py --mlc mlc-miniui-1.7b --base Qwen/Qwen3-1.7B --out q4rec-miniui-1.7b
python q4f16.py --model merged-miniui-1.7b --layout official-1.7b/tensor-cache.json --out mlc-miniui-stock-1.7b
python q4_dequant.py --mlc mlc-miniui-stock-1.7b --base Qwen/Qwen3-1.7B --out q4stock-miniui-1.7b
python vm_eval.py --base Qwen/Qwen3-1.7B --adapter lora-miniui-1.7b --data eval.jsonl --out eval-miniui-lora-bf16.jsonl
python vm_eval.py --base q4rec-miniui-1.7b --data eval.jsonl --out eval-miniui-lora-q4rec.jsonl
python vm_eval.py --base q4stock-miniui-1.7b --data eval.jsonl --out eval-miniui-lora-q4stock.jsonl
python vm_eval.py --base Qwen/Qwen3-1.7B --data eval.jsonl --out eval-miniui-base-1.7b.jsonl
tar cf - mlc-miniui-1.7b | split -b 100M -d -a 2 - mlc-miniui-1.7b.tar.part
zip -qr lora-miniui-1.7b.zip lora-miniui-1.7b
echo ALLDONE
"""


def colab(*args, check=True, capture=False, code=None, tries=5):
    cmd = ["colab", *args]
    for n in range(1, tries + 1):
        try:
            r = subprocess.run(cmd, text=True, input=code, stdin=None if code is not None else subprocess.DEVNULL,
                               stdout=subprocess.PIPE if capture else None, timeout=180)
        except subprocess.TimeoutExpired:
            r = subprocess.CompletedProcess(cmd, 124, "", "")
        if r.returncode == 0 or n == tries:
            break
        time.sleep(10 * n)
    if check and r.returncode:
        raise subprocess.CalledProcessError(r.returncode, cmd)
    return r.stdout if capture else r.returncode


def py(code, capture=False, check=True):
    return colab("exec", "-s", SESSION, capture=capture, code=code, check=check)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gpu", default="T4")
    ap.add_argument("--high-mem", action="store_true", default=True)
    ap.add_argument("--epochs", type=float, default=3)
    ap.add_argument("--keep", action="store_true")
    a = ap.parse_args()

    sft = HERE / "data" / "sft_train.jsonl"
    ev = HERE / "data" / "eval.jsonl"
    if not sft.exists() or not ev.exists():
        sys.exit("Run train/miniui/build.mjs, label.py, and make_sft.py first.")

    candidates = [
        [a.gpu, *(["--high-mem"] if a.high_mem and a.gpu in ("T4", "A100") else [])],
        ["T4", "--high-mem"],
        ["L4"],
        ["G4"],
        ["A100"],
        ["T4"],
    ]
    seen = set()
    allocated = False
    for spec in candidates:
        key = tuple(spec)
        if key in seen:
            continue
        seen.add(key)
        gpu, *extra = spec
        print(f"Allocating Colab GPU: {gpu} {' '.join(extra)}", flush=True)
        if colab("new", "-s", SESSION, "--gpu", gpu, *extra, check=False, tries=1) == 0:
            allocated = True
            break
    if not allocated:
        sys.exit("Could not allocate any Colab GPU")

    try:
        py("import os; os.makedirs('/content/miniui', exist_ok=True)")
        pack_script = HERE / "vm_pack_miniui.py"
        pack_script.write_text(VM_PACK)
        uploads = [
            TRAIN / "vm_train.py",
            TRAIN / "vm_eval.py",
            TRAIN / "q4f16.py",
            TRAIN / "q4_dequant.py",
            WSP / "quant.py",
            WSP / "recover.py",
            WSP / "features.py",
            pack_script,
            sft,
            ev,
        ]
        for p in uploads:
            colab("upload", "-s", SESSION, str(p), f"/content/miniui/{p.name}")
        job = JOB_TMPL.format(epochs=a.epochs)
        launch_code = (
            "import os, subprocess\n"
            "if os.system(\"pgrep -f '^bash /content/miniui/job.sh' > /dev/null\") == 0:\n"
            "    print('STARTED already')\n"
            "else:\n"
            f"    open('/content/miniui/job.sh', 'w').write({job!r})\n"
            "    _f = open('/content/miniui/job.log', 'wb')\n"
            "    _p = subprocess.Popen(['bash', '/content/miniui/job.sh'], cwd='/content/miniui', "
            "stdin=subprocess.DEVNULL, stdout=_f, stderr=subprocess.STDOUT, start_new_session=True)\n"
            "    print('STARTED', _p.pid)\n"
        )
        out = py(launch_code, capture=True)
        print(out.strip(), flush=True)
        offset = 0
        while True:
            time.sleep(60)
            out = py(
                f"import os; d=open('/content/miniui/job.log','rb').read(); "
                f"done=b'ALLDONE' in d; alive=os.system(\"pgrep -f '^bash /content/miniui/job.sh'>/dev/null\")==0; "
                f"print('POLL','done' if done else ('running' if alive else 'dead'),len(d)); "
                f"print(d[{offset}:].decode(errors='replace')[-4000:])",
                capture=True, check=False,
            ) or ""
            head = next((l for l in out.splitlines() if l.startswith("POLL")), "")
            if head:
                tail = out.split(head, 1)[-1].strip("\n")
                if tail:
                    print(tail, flush=True)
                offset = int(head.split()[-1])
                if head.split()[1] != "running":
                    break
        RUN.mkdir(parents=True, exist_ok=True)
        for name in [
            "job.log", "pack_stats.json", "lora-miniui-1.7b.zip",
            "eval-miniui-lora-bf16.jsonl",
            "eval-miniui-lora-q4rec.jsonl",
            "eval-miniui-lora-q4stock.jsonl",
            "eval-miniui-base-1.7b.jsonl",
        ]:
            colab("download", "-s", SESSION, f"/content/miniui/{name}", str(RUN / name), check=False)
        parts = py("import glob; print('PARTS', *sorted(glob.glob('/content/miniui/mlc-miniui-1.7b.tar.part*')))", capture=True, check=False) or ""
        for f in next((l for l in parts.splitlines() if l.startswith("PARTS")), "PARTS").split()[1:]:
            colab("download", "-s", SESSION, f, str(RUN / Path(f).name), check=False)
        print("Downloaded MiniUI run artifacts to", RUN, flush=True)
    finally:
        if not a.keep:
            colab("stop", "-s", SESSION, check=False, tries=1)


if __name__ == "__main__":
    main()
