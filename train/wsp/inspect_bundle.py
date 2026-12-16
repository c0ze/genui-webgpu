"""Read-only local validation of an MLC tar split and its official manifest."""

import hashlib
import json
import subprocess
import sys
import tarfile
from pathlib import Path


def check(run, name):
    parts = sorted(run.glob(name + ".tar.part*"))
    assert parts and parts == [
        run / f"{name}.tar.part{i:02d}" for i in range(len(parts))
    ]
    expected = json.loads((run / "official-1.7b/tensor-cache.json").read_text())
    hashes = {}
    seen = set()
    with subprocess.Popen(["cat", *parts], stdout=subprocess.PIPE) as p:
        with tarfile.open(mode="r|", fileobj=p.stdout) as archive:
            for entry in archive:
                if entry.isdir():
                    continue
                assert entry.isfile() and Path(entry.name).parent == Path(name)
                f = archive.extractfile(entry)
                key = Path(entry.name).name
                assert key not in seen
                seen.add(key)
                if key == "tensor-cache.json":
                    actual = json.load(f)
                elif key == "mlc-chat-config.json":
                    assert json.load(f) == json.loads(
                        (run / "official-1.7b" / key).read_text()
                    )
                else:
                    assert key not in hashes
                    hashes[key] = (
                        entry.size,
                        hashlib.file_digest(f, "md5").hexdigest(),
                    )
        p.stdout.read()
        assert p.wait() == 0
    assert {"mlc-chat-config.json", "tensor-cache.json"} <= seen
    for a, b in zip(actual["records"], expected["records"], strict=True):
        assert hashes.pop(a["dataPath"]) == (b["nbytes"], a["md5sum"])
        b["md5sum"] = a["md5sum"]
    assert expected == actual and not hashes
    print(
        name, len(parts), "parts", len(actual["records"]), "shards", actual["metadata"]
    )


if __name__ == "__main__":
    check(Path(__file__).resolve().parents[1] / "runs/wsp", sys.argv[1])
