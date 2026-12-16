"""Training-only contrasts. No held-out prompts or scorer import here."""

import json
import random
import re

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

SLOTS = (
    "layout style primary secondary badge image date sort_by sort_desc group_by".split()
)
BASE = "Qwen/Qwen3-1.7B"


def split():
    rows = [json.loads(x) for x in open("sft_train.jsonl")]
    group = lambda r: r["id"].rsplit("-", 1)[0]
    groups = sorted(set(map(group, rows)))
    rng = random.Random(20261217)
    dev = set(rng.sample(groups, 72))
    fit = [r for r in rows if group(r) not in dev]
    rng.shuffle(fit)
    return fit, [r for r in rows if group(r) in dev]


def choices(r):
    # First-token diagnostic only. No decoding constraints are installed by this probe.
    fields = dict(
        re.findall(r"^- (.+?): ([^,\n]+), ", r["messages"][1]["content"], re.M)
    )
    keys = [k for k, v in fields.items() if v not in ("image", "link")]
    cat = [k for k, v in fields.items() if v in ("boolean", "short text")] + ["none"]
    layouts = ["list", "cards", "table"]
    if "date" in fields.values():
        layouts.append("timeline")
    if "image" in fields.values():
        layouts.append("gallery")
    return dict(
        layout=layouts,
        style=["paper", "editorial", "terminal", "workbench"],
        primary=keys,
        secondary=keys + ["none"],
        badge=cat,
        group_by=cat,
        sort_desc=["true", "false"],
        sort_by=[k for k in keys if fields[k] != "long text"] + ["none"],
        **{
            s: [k for k, v in fields.items() if v == s] + ["none"]
            for s in ("image", "date")
        },
    )


def encode(tok, r):
    prompt = tok.apply_chat_template(
        r["messages"], tokenize=False, add_generation_prompt=True, enable_thinking=False
    )
    enc = tok(
        prompt + r["completion"], add_special_tokens=False, return_offsets_mapping=True
    )
    ids = enc.input_ids
    indices, candidates = [], []
    options_by_slot = choices(r)
    for k in SLOTS:
        options = options_by_slot[k]
        at = len(prompt) + re.search('"' + k + '": "?', r["completion"]).end()
        pos = next(i for i, (a, b) in enumerate(enc.offset_mapping) if a <= at < b)
        # Include any punctuation fused into the token at the boundary.
        prefix = (prompt + r["completion"])[enc.offset_mapping[pos][0] : at]
        pool = {tok.encode(prefix + x, add_special_tokens=False)[0] for x in options}
        pool.add(ids[pos])
        indices.append(pos - 1)
        candidates.append([ids[pos]] + sorted(pool - {ids[pos]}))
    return ids, indices, candidates


def batch(rows, tok, n=6, device="cuda"):
    data = [encode(tok, r) for r in rows]
    for start in range(0, len(data), n):
        seq, idx, cand = zip(*data[start : start + n])
        ids = torch.nn.utils.rnn.pad_sequence(
            [torch.tensor(s) for s in seq],
            batch_first=True,
            padding_value=tok.pad_token_id,
        ).to(device)
        yield ids, torch.tensor(idx, device=device), sum(cand, []), list(map(len, seq))


def probe(model, tok, rows):
    device = model.device
    states, candidates = [], []
    for ids, idx, cand, _ in batch(rows, tok, device=device):
        h = model.model(ids, use_cache=False).last_hidden_state
        states.append(
            h[torch.arange(len(ids), device=device)[:, None], idx].flatten(0, 1)
        )
        candidates.extend(cand)
    x = torch.cat(states).float()
    vocab = sorted(set(i for row in candidates for i in row))
    mask = torch.zeros(len(x), len(vocab), dtype=torch.bool)
    indices = {v: i for i, v in enumerate(vocab)}
    for i, row in enumerate(candidates):
        mask[i, [indices[v] for v in row]] = True
    targets = torch.tensor([indices[row[0]] for row in candidates], device=device)
    return x, torch.tensor(vocab, device=device), mask.to(device), targets


def metrics(logits, mask, y):
    scores = logits.masked_fill(~mask, -torch.inf)
    correct = (scores.argmax(1) == y).float().reshape(-1, len(SLOTS))
    nll = -scores.log_softmax(1).gather(1, y[:, None]).mean()
    return dict(
        acc=correct.mean().item(),
        nll=nll.item(),
        slots=dict(zip(SLOTS, correct.mean(0).tolist())),
    )


def load(base=BASE, adapter=None):
    model = AutoModelForCausalLM.from_pretrained(
        base, dtype=torch.float16 if adapter else torch.bfloat16, device_map="cuda"
    )
    if adapter:
        from peft import PeftModel

        model = PeftModel.from_pretrained(model, adapter).merge_and_unload()
    return model.eval(), AutoTokenizer.from_pretrained(base)
