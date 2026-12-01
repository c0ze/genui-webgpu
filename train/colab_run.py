#!/usr/bin/env python3
"""Train the LoRAs and run the offline eval on a Colab GPU, from the terminal.

    python3 train/colab_run.py [--gpu G4] [--keep] [--attach | --reuse]

Follows ~/projects/automation/gand-style-loras/tools/colab_train.py: a named session
(`colab new --gpu`), small uploads, the work detached on the VM (a long `colab exec`
dies when its websocket drops) and polled, downloads, `colab stop`. The
adapters, the eval answers and the converted weights come back; the merge and the
q4f16_1 conversion run on the VM too (vm_convert.sh, q4f16.py). The converted weights
come back in 100 MB parts; train/install_model.sh puts them where the page serves them.
The L4 (22 GB) is enough: the trainer accumulates its batch of 16 from micro-batches.

On the VM: LoRA on Qwen3-1.7B and Qwen3-0.6B (vm_train.py), then every model answers
eval.jsonl under its schemas' grammars (vm_eval.py): the two bases, the two LoRAs and
Qwen3-4B. Results land in train/runs/<name>/.
"""
import argparse
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
SESSION = "genui-lora"
RUN = HERE / "runs" / "colab"

JOB = r"""set -e
cd /content/genui
export PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
pip install -q -U "transformers>=4.56" peft xgrammar 2>&1 | tail -2
python -c "import torch; from importlib.metadata import version as v; print('versions', *[v(p) for p in ('transformers', 'peft', 'xgrammar', 'torch')], torch.cuda.get_device_name())"
python vm_train.py --base Qwen/Qwen3-1.7B --data sft_train.jsonl --out lora-1.7b
python vm_train.py --base Qwen/Qwen3-0.6B --data sft_train.jsonl --out lora-0.6b
python vm_eval.py --base Qwen/Qwen3-1.7B --adapter lora-1.7b --data eval.jsonl --out eval-lora-1.7b.jsonl
python vm_eval.py --base Qwen/Qwen3-1.7B --data eval.jsonl --out eval-base-1.7b.jsonl
python vm_eval.py --base Qwen/Qwen3-0.6B --adapter lora-0.6b --data eval.jsonl --out eval-lora-0.6b.jsonl
python vm_eval.py --base Qwen/Qwen3-0.6B --data eval.jsonl --out eval-base-0.6b.jsonl
python vm_eval.py --base Qwen/Qwen3-4B --data eval.jsonl --out eval-base-4b.jsonl
cd /content/genui && zip -qr adapters.zip lora-1.7b lora-0.6b
echo EVALDONE
bash vm_convert.sh || echo CONVERT FAILED
echo ALLDONE
"""

LAUNCH = """
import os, subprocess
if os.system("pgrep -f '^bash /content/genui/job.sh' > /dev/null") == 0:
    print("STARTED already")  # a retried launch whose first try got through
else:
    open("/content/genui/job.sh", "w").write({job!r})
    _log = open("/content/genui/job.log", "wb")
    JOB = subprocess.Popen(["bash", "/content/genui/job.sh"], cwd="/content/genui", stdout=_log, stderr=subprocess.STDOUT, start_new_session=True)
    print("STARTED", JOB.pid)
"""

POLL = """
import os
_d = open("/content/genui/job.log", "rb").read()
_done = b"ALLDONE" in _d
_alive = os.system("pgrep -f '^bash /content/genui/job.sh' > /dev/null") == 0
print("POLL", "done" if _done else ("running" if _alive else "dead"), len(_d))
print(_d[{offset}:].decode(errors="replace")[-4000:])
"""


def colab(*args, check=True, capture=False, code=None, tries=1):
    cmd = ["colab", *args]
    for n in range(1, tries + 1):
        print("+", " ".join(cmd), f"(try {n})" if n > 1 else "", flush=True)
        try:
            r = subprocess.run(cmd, text=True, input=code, stdin=None if code is not None else subprocess.DEVNULL,
                               stdout=subprocess.PIPE if capture else None, timeout=300 if tries > 1 else None)
        except subprocess.TimeoutExpired:
            r = subprocess.CompletedProcess(cmd, 124, "", None)
        if r.returncode == 0 or n == tries:
            break
        time.sleep(15 * n)
    if check and r.returncode:
        raise subprocess.CalledProcessError(r.returncode, cmd)
    return r.stdout if capture else r.returncode


def py(code, capture=False, check=True):
    return colab("exec", "-s", SESSION, capture=capture, code=code, tries=5, check=check)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gpu", default="G4")
    ap.add_argument("--keep", action="store_true")
    ap.add_argument("--attach", action="store_true", help="poll and fetch a job that is already running")
    ap.add_argument("--reuse", action="store_true", help="use the session that is already up: upload and start the job")
    a = ap.parse_args()
    if not (a.attach or a.reuse):
        for n in range(1, 7):
            if any(colab("new", "-s", SESSION, "--gpu", g, check=False) == 0 for g in dict.fromkeys([a.gpu, "G4", "A100", "L4"])):
                break
            print(f"no GPU (try {n}); retrying in 10 min", flush=True)
            time.sleep(600)
        else:
            sys.exit("no GPU")
    try:
        if not a.attach:
            py("import os; os.makedirs('/content/genui', exist_ok=True)")
            for f in ["vm_train.py", "vm_eval.py", "vm_convert.sh", "q4f16.py", "data/sft_train.jsonl", "data/eval.jsonl"]:
                colab("upload", "-s", SESSION, str(HERE / f), f"/content/genui/{Path(f).name}", tries=5)
            out = py(LAUNCH.format(job=JOB), capture=True)
            if "STARTED" not in out:
                sys.exit(f"could not start: {out}")
        offset = 0
        while True:
            time.sleep(60)
            r = py(POLL.replace("{offset}", str(offset)), capture=True, check=False) or ""
            head = next((l for l in r.splitlines() if l.startswith("POLL")), "")
            print(r.split(head, 1)[-1].strip("\n") if head else r, flush=True)
            if not head:
                continue
            offset = int(head.split()[-1])
            if head.split()[1] != "running":
                break
        RUN.mkdir(parents=True, exist_ok=True)
        for f in ["job.log", "adapters.zip", "eval-lora-1.7b.jsonl", "eval-base-1.7b.jsonl", "eval-lora-0.6b.jsonl",
                  "eval-base-0.6b.jsonl", "eval-base-4b.jsonl"]:
            colab("download", "-s", SESSION, f"/content/genui/{f}", str(RUN / f), tries=5, check=False)
        parts = py("import glob; print('PARTS', *sorted(glob.glob('/content/genui/mlc-*.tar.part*')))", capture=True, check=False) or ""
        for f in next((l for l in parts.splitlines() if l.startswith("PARTS")), "PARTS").split()[1:]:
            colab("download", "-s", SESSION, f, str(RUN / Path(f).name), tries=5, check=False)
        print("downloaded to", RUN)
    finally:
        if not a.keep:
            colab("stop", "-s", SESSION, check=False)


if __name__ == "__main__":
    main()
