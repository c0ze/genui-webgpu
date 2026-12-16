"""One analytic edit of frequently contested rows of the tied embedding."""

import json
from collections import Counter

import torch

from features import SLOTS, load, metrics, probe, split

CHECK = [
    "What is the capital of Japan?",
    "What is 17 plus 25?",
    'Translate "good morning" into Spanish.',
    "In one sentence, why do leaves look green?",
]


def sanity(model, tok):
    out = {}
    for q in CHECK:
        text = tok.apply_chat_template(
            [dict(role="user", content=q)],
            tokenize=False,
            enable_thinking=False,
            add_generation_prompt=True,
        )
        ids = tok(text, add_special_tokens=False, return_tensors="pt").to(model.device)
        gen = model.generate(**ids, max_new_tokens=48, do_sample=False)
        out[q] = tok.decode(gen[0, ids.input_ids.shape[1] :], skip_special_tokens=True)
    return out


def errors(tok, scores, y, vocab):
    pred = scores.argmax(1)
    wrong = (pred != y).reshape(-1, len(SLOTS)).T
    decoded = [tok.decode([i]) for i in vocab.tolist()]
    results = {}
    for slot, bad, a, b in zip(
        SLOTS, wrong, pred.reshape(-1, 10).T, y.reshape(-1, 10).T
    ):
        results[slot] = Counter(
            decoded[i] + " -> " + decoded[j]
            for i, j in zip(a[bad].tolist(), b[bad].tolist())
        ).most_common(5)
    return results


@torch.no_grad()
def main(cpu_pilot=None):
    fit, dev = split()
    if cpu_pilot:
        from transformers import AutoModelForCausalLM, AutoTokenizer

        model = AutoModelForCausalLM.from_pretrained(
            cpu_pilot, dtype=torch.float32
        ).eval()
        tok = AutoTokenizer.from_pretrained(cpu_pilot)
        fit, dev = fit[:64], dev[:20]
    else:
        model, tok = load()
    w = model.lm_head.weight
    assert w.data_ptr() == model.model.embed_tokens.weight.data_ptr()
    out = dict(
        fit=len(fit),
        dev=[r["id"] for r in dev],
        parameters=sum(p.numel() for p in model.parameters()),
        before=sanity(model, tok),
    )
    print("collecting", len(fit), len(dev), flush=True)
    x, v, mask, y = probe(model, tok, fit)
    logits = (x @ w[v].float().T).masked_fill(~mask, -torch.inf)
    out["fit_errors"] = errors(tok, logits, y, v)
    print(out["fit_errors"])
    # Symmetric capped margin repairs for target and its strongest rival.
    t = torch.arange(len(x), device=x.device)
    gold = logits[t, y].clone()
    logits[t, y] = -torch.inf
    other, rival = logits.max(1)
    size = ((other - gold + 4) / 2).clamp(0, 6)
    residual = torch.zeros_like(logits)
    residual[t, y] = size
    residual[t, rival] = -size
    keep = (residual != 0).sum(0) >= (4 if cpu_pilot else 24)
    ids, r = v[keep], residual[:, keep]
    original = w[ids].clone()
    out["rows"] = {i: tok.decode([i]) for i in ids.tolist()}
    # Shared ridge regression. High variance channels otherwise dominate.
    norm = x.square().mean(0).sqrt()
    norm = norm.clamp_min(norm.median())
    z = x / norm
    gram = z.T @ z
    rhs = z.T @ r
    dx, dv, dm, dy = probe(model, tok, dev)
    out["base"] = metrics(dx @ w[dv].float().T, dm, dy)
    print("base", out["base"])
    grid = []
    for reg in [0.01, 0.1, 1.0]:
        a = gram.clone()
        a.diagonal().add_(reg * gram.diagonal().mean())
        delta = torch.linalg.solve(a, rhs).T / norm
        for gain in [1.0, 2.0, 3.0, 4.0]:
            change = gain * delta
            # Bound disturbance to tied input rows.
            cap = (
                0.16 * original.float().norm(dim=1) / change.norm(dim=1).clamp_min(1e-9)
            )
            w[ids] = (original.float() + change * cap.clamp_max(1)[:, None]).to(w.dtype)
            result = metrics(dx @ w[dv].float().T, dm, dy)
            grid.append((dict(reg=reg, gain=gain, **result), w[ids].clone()))
    out["proxy"] = [m for m, _ in grid]
    # Recompute activations after editing the shared input/output table.
    checked = []
    for reg in [0.01, 0.1, 1.0]:
        m, weights = min(
            (g for g in grid if g[0]["reg"] == reg), key=lambda p: p[0]["nll"]
        )
        w[ids] = weights
        h, b, mask, y = probe(model, tok, dev)
        actual = metrics(h @ w[b].float().T, mask, y)
        checked.append((dict(reg=reg, gain=m["gain"], **actual), weights))
        print("dev", checked[-1][0])
    out["checked"] = [m for m, _ in checked]
    out["selected"], weights = min(checked, key=lambda p: p[0]["nll"])
    w[ids] = weights
    out["changed"] = (weights != original).sum().item()
    out["after"] = sanity(model, tok)
    print(out["changed"], out["after"])
    if cpu_pilot:
        json.dump(out, open("../runs/wsp/edit-pilot.json", "w"), indent=2)
        return
    json.dump(out, open("edit.json", "w"), indent=2)
    model.save_pretrained("wsp-bf16")
    tok.save_pretrained("wsp-bf16")


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--cpu-pilot")
    main(parser.parse_args().cpu_pilot)
