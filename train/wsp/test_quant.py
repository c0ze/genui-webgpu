"""CPU parity tests. No model or dataset required."""

import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import q4f16
import q4_dequant
from quant import pack, quantize, unpack


def test_round_trip():
    torch.manual_seed(17)
    w = (torch.randn(64, 256) * 0.02).half()
    w[0, :32] = 0
    x = torch.randn(2048, 256)
    x[:, ::7] *= 10
    h = x.T @ x
    errors = []
    for mode in ["stock", "clip", "feedback"]:
        q, s = quantize(w, None if mode == "stock" else h, mode == "feedback")
        packed = pack(q)
        if mode == "stock":
            ref, scale = q4f16.quantize(w.numpy())
            np.testing.assert_array_equal(ref, packed)
            np.testing.assert_array_equal(scale, s.numpy())
        result = unpack(q, s)
        np.testing.assert_array_equal(
            q4_dequant.dequant(packed, s.numpy()), result.numpy()
        )
        errors.append(((w.float() - result.float()) @ x.T).square().mean().item())
    print("output MSE", errors)
    assert max(errors[1:]) < errors[0]


if __name__ == "__main__":
    test_round_trip()
