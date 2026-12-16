"""Symmetric int4 with optional activation-weighted scale search and GPTQ feedback."""

import torch


def scale_search(weight, diag):
    g = weight.reshape(-1, 32)
    s = g.abs().amax(1, keepdim=True) / 7
    d = diag.reshape(1, -1, 32)
    best = torch.full_like(s, torch.inf)
    scale = s
    for factor in (1.0, 0.975, 0.95, 0.925, 0.9, 0.875, 0.85, 0.8, 0.75, 1.025, 1.05):
        trial = (s * factor).half().float().clamp_min(2**-24)
        levels = (g / trial).round().clamp_(-7, 7)
        err = (
            ((g - levels * trial).square().view(-1, d.size(1), 32) * d)
            .sum(2)
            .reshape(-1, 1)
        )
        scale = torch.where(err < best, trial, scale)
        best = torch.minimum(err, best)
    return scale.reshape(len(weight), -1)


def compensate(weight, hessian, scale, block=128):
    # Upper Cholesky of the damped inverse. Each innovation is propagated
    # first within the current block, then to all remaining columns at once.
    h = hessian.clone()
    h.diagonal().add_(h.diagonal().mean() * 0.01)
    u = torch.linalg.cholesky(
        torch.cholesky_inverse(torch.linalg.cholesky(h)), upper=True
    )
    w = weight.clone()
    q = torch.empty_like(w)
    for start in range(0, w.size(1), block):
        end = min(w.size(1), start + block)
        errors = torch.empty_like(w[:, start:end])
        for i in range(start, end):
            s = scale[:, i // 32]
            level = (w[:, i] / s).round().clamp_(-7, 7)
            q[:, i] = level
            e = (w[:, i] - (level * s).half().float()) / u[i, i]
            errors[:, i - start] = e
            w[:, i:end].addcmul_(e[:, None], u[i, i:end], value=-1.0)
        if end < w.size(1):
            w[:, end:].addmm_(errors, u[start:end, end:], alpha=-1.0)
    return q


def quantize(w, h=None, feedback=False):
    # w arrives in fp16, exactly as in q4f16.hf_weights.
    g = w.view(-1, 32)
    if h is None:
        s = g.abs().amax(1, keepdim=True) * (
            torch.tensor(1 / 7, dtype=w.dtype, device=w.device)
        )
        q = ((g / s + 7).float() + 0.5).floor().nan_to_num(0).clamp_(0, 14) - 7
        return q.view_as(w), s.view(len(w), -1)
    scale = scale_search(w.float(), h.diagonal())
    if feedback:
        q = compensate(w.float(), h, scale)
    else:
        q = (g.float() / scale.view(-1, 1)).round().clamp_(-7, 7).view_as(w)
    return q, scale.half()


def pack(q):
    shifts = torch.arange(0, 32, 4, device=q.device)
    return (
        ((q + 7).long().view(len(q), -1, 8) << shifts)
        .sum(-1)
        .cpu()
        .numpy()
        .astype("uint32")
    )


def unpack(q, s):
    return (q.reshape(-1, 32) * s.float().reshape(-1, 1)).half().view_as(q)
