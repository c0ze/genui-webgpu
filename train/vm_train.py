#!/usr/bin/env python3
"""LoRA fine-tune of a Qwen3 model on the layout specs. Runs on the Colab VM.

    python vm_train.py --base Qwen/Qwen3-1.7B --data sft_train.jsonl --out lora-1.7b [--epochs 3]

The prompt is rendered with the model's own chat template with thinking off, the way
WebLLM renders it (it ends in an empty <think></think>); the loss is on the spec and
the closing <|im_end|> only.
"""
import argparse
import json
import math
import random
import time

import torch
from peft import LoraConfig, get_peft_model
from transformers import AutoModelForCausalLM, AutoTokenizer, get_cosine_schedule_with_warmup


def encode(tok, ex, max_len):
    prompt = tok.apply_chat_template(ex["messages"], tokenize=False, add_generation_prompt=True, enable_thinking=False)
    p = tok(prompt, add_special_tokens=False)["input_ids"]
    c = tok(ex["completion"] + "<|im_end|>", add_special_tokens=False)["input_ids"]
    ids = (p + c)[:max_len]
    labels = ([-100] * len(p) + c)[:max_len]
    return ids, labels


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--data", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--epochs", type=float, default=3)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--rank", type=int, default=16)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--micro", type=int, default=4, help="sequences per forward pass; the batch is accumulated from these")
    ap.add_argument("--max-len", type=int, default=1024)
    a = ap.parse_args()
    torch.manual_seed(0)
    random.seed(0)
    tok = AutoTokenizer.from_pretrained(a.base)
    model = AutoModelForCausalLM.from_pretrained(a.base, dtype=torch.bfloat16, device_map="cuda")
    model.gradient_checkpointing_enable()
    model.enable_input_require_grads()
    model = get_peft_model(model, LoraConfig(r=a.rank, lora_alpha=2 * a.rank, lora_dropout=0.05, task_type="CAUSAL_LM",
                                             target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]))
    model.print_trainable_parameters()
    data = [encode(tok, json.loads(l), a.max_len) for l in open(a.data)]
    print("examples", len(data), "max tokens", max(len(x[0]) for x in data), flush=True)
    steps = math.ceil(len(data) / a.batch * a.epochs)
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=a.lr, weight_decay=0.0)
    sched = get_cosine_schedule_with_warmup(opt, int(0.05 * steps), steps)
    model.train()
    order, step, t0 = [], 0, time.time()
    while step < steps:
        if not order:
            order = list(range(len(data)))
            random.shuffle(order)
        idx, order = order[:a.batch], order[a.batch:]
        batch = [data[i] for i in idx]
        # The loss is the mean over the batch's completion tokens: each micro-batch's
        # summed token loss is divided by the batch's token count, so accumulating
        # micro-batches gives the same gradient as one pass of the whole batch.
        ntok = sum(sum(1 for t in x[1][1:] if t != -100) for x in batch)
        total = 0.0
        for k in range(0, len(batch), a.micro):
            mb = batch[k:k + a.micro]
            n = max(len(x[0]) for x in mb)
            ids = torch.tensor([x[0] + [tok.pad_token_id] * (n - len(x[0])) for x in mb], device="cuda")
            lab = torch.tensor([x[1] + [-100] * (n - len(x[1])) for x in mb], device="cuda")
            att = torch.tensor([[1] * len(x[0]) + [0] * (n - len(x[0])) for x in mb], device="cuda")
            logits = model(input_ids=ids, attention_mask=att).logits[:, :-1].float()
            part = torch.nn.functional.cross_entropy(logits.reshape(-1, logits.shape[-1]), lab[:, 1:].reshape(-1),
                                                     ignore_index=-100, reduction="sum") / ntok
            part.backward()
            total += part.item()
            del logits, part
        loss = torch.tensor(total)
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step(); sched.step(); opt.zero_grad()
        step += 1
        if step % 10 == 0 or step == steps:
            print(f"step {step}/{steps} loss {loss.item():.4f} lr {sched.get_last_lr()[0]:.2e} {time.time() - t0:.0f}s", flush=True)
    model.save_pretrained(a.out)
    tok.save_pretrained(a.out)
    print("SAVED", a.out, flush=True)


if __name__ == "__main__":
    main()
