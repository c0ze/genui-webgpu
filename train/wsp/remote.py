"""Run from repo root with session.sh active. Use prepare, run, poll, fetch, final."""

import os
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
TRAIN = HERE.parent
OUT = TRAIN / "runs/wsp"
OUT.mkdir(exist_ok=True, parents=True)
sys.path.insert(0, str(TRAIN))
import colab_run as cli

cli.SESSION = os.environ.get("WSP_SESSION", "genui-wsp")
ROOT = "/content/wsp/"


def transfer(local, remote, download=False):
    args = [str(local), ROOT + remote]
    if download:
        args.reverse()
    cli.colab("download" if download else "upload", "-s", cli.SESSION, *args, tries=4)


def launch(job):
    cli.py(
        cli.LAUNCH.replace("/content/genui", ROOT.rstrip("/")).format(
            job="set -euo pipefail\nexport HF_HUB_DISABLE_PROGRESS_BARS=1 PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True\n"
            + "unzip -oq scripts.zip\n"
            + job
            + "\necho ALLDONE\n"
        )
    )


def main(action, *args):
    if action == "poll":
        cli.py(
            cli.POLL.replace("/content/genui", ROOT.rstrip("/")).replace(
                "{offset}", "0"
            )
        )
        return
    if action == "fetch":
        for name in args:
            transfer(OUT / name, name, download=True)
        return
    if action == "prepare":
        cli.py(f"import os; os.makedirs({ROOT!r}, exist_ok=True)")
        transfer(TRAIN / "data/sft_train.jsonl", "sft_train.jsonl")
        transfer(args[0] if args else TRAIN / "runs/colab/adapters.zip", "adapters.zip")
    elif action == "final":
        cli.py("import os; assert os.path.isfile('/content/wsp/frozen.json')")
        transfer(TRAIN / "data/eval.jsonl", "eval.jsonl")
        launch("bash final.sh")
        return
    elif action != "run":
        raise SystemExit(
            "prepare [adapters.zip] | run 'cmd' | poll | fetch FILE... | final"
        )
    archive = OUT / "scripts.zip"
    with zipfile.ZipFile(archive, "w") as z:
        for p in [
            *HERE.glob("*.py"),
            *HERE.glob("*.sh"),
            TRAIN / "vm_eval.py",
            TRAIN / "q4f16.py",
            TRAIN / "q4_dequant.py",
        ]:
            z.write(p, p.name)
    transfer(archive, archive.name)
    archive.unlink()
    launch("bash prepare.sh" if action == "prepare" else args[0])


if __name__ == "__main__":
    main(*sys.argv[1:])
