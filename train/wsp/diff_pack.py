"""Count changed codes, scales and effective fp16 parameters against the shipped model."""

import json
import sys
from pathlib import Path

import numpy as np
from safetensors import safe_open

from recover import verify


def main(shipped):
    pilot = Path("mlc-1.7b-pilot")
    official = Path("official-1.7b")
    for root in (shipped, pilot):
        verify(official, root)
    stats = {k: [0, 0] for k in ["codes", "scales", "norms", "effective"]}
    for shard in json.loads((official / "tensor-cache.json").read_text())["records"]:
        a, b = [
            np.memmap(root / shard["dataPath"], mode="r", dtype="uint8")
            for root in (shipped, pilot)
        ]
        for record in shard["records"]:
            i = record["byteOffset"]
            j = i + record["nbytes"]
            name = record["name"]
            if name.endswith(".q_weight"):
                xor = a[i:j] ^ b[i:j]
                changed = np.count_nonzero(xor & 15) + np.count_nonzero(xor >> 4)
                total = 2 * len(xor)
                key = "codes"
            else:
                changed = np.count_nonzero(
                    a[i:j].view("float16") != b[i:j].view("float16")
                )
                total = (j - i) // 2
                key = "scales" if name.endswith(".q_scale") else "norms"
            if "embed_tokens" in name:
                assert changed == 0
            stats[key][0] += changed
            stats[key][1] += total
    with (
        safe_open("dequant-stock/model.safetensors", framework="np") as a,
        safe_open("dequant-pilot/model.safetensors", framework="np") as b,
    ):
        assert a.keys() == b.keys()
        for k in a.keys():
            x, y = a.get_tensor(k), b.get_tensor(k)
            assert x.shape == y.shape and x.dtype == y.dtype == np.float16
            assert np.isfinite(y).all()
            stats["effective"][0] += np.count_nonzero(x != y)
            stats["effective"][1] += x.size
    print(stats)
    Path("changes.json").write_text(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
