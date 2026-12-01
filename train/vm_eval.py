#!/usr/bin/env python3
"""Answer the eval prompts with one model, constrained by each prompt's own JSON schema
through XGrammar (the grammar engine WebLLM uses), greedy. Runs on the Colab VM.

    python vm_eval.py --base Qwen/Qwen3-1.7B [--adapter lora-1.7b] --data eval.jsonl --out out.jsonl

The prompt is the model's chat template with thinking off, as WebLLM renders it. The
schema is compiled as WebLLM 0.2.88 compiles it: any whitespace, strict mode, at most
16 whitespace characters in a row.
Models run in bf16 here; the page runs them in q4f16_1.
"""
import argparse
import json
import time

import torch
import xgrammar as xgr
import xgrammar.contrib.hf  # noqa: F401  (the HF logits processor)
from transformers import AutoModelForCausalLM, AutoTokenizer


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--adapter")
    ap.add_argument("--data", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    tok = AutoTokenizer.from_pretrained(a.base)
    model = AutoModelForCausalLM.from_pretrained(a.base, dtype=torch.bfloat16, device_map="cuda")
    if a.adapter:
        from peft import PeftModel
        model = PeftModel.from_pretrained(model, a.adapter).merge_and_unload()
    model.eval()
    info = xgr.TokenizerInfo.from_huggingface(tok, vocab_size=model.config.vocab_size)
    compiler = xgr.GrammarCompiler(info)
    with open(a.out, "w") as out:
        for line in open(a.data):
            ex = json.loads(line)
            t0 = time.time()
            grammar = compiler.compile_json_schema(json.dumps(ex["schema"]), any_whitespace=True, strict_mode=True,
                                                   max_whitespace_cnt=16)
            prompt = tok.apply_chat_template(ex["messages"], tokenize=False, add_generation_prompt=True, enable_thinking=False)
            ids = tok(prompt, return_tensors="pt", add_special_tokens=False).to("cuda")
            with torch.no_grad():
                gen = model.generate(**ids, max_new_tokens=400, do_sample=False,
                                     logits_processor=[xgr.contrib.hf.LogitsProcessor(grammar)])
            text = tok.decode(gen[0][ids["input_ids"].shape[1]:], skip_special_tokens=True)
            try:
                spec = json.loads(text)
            except json.JSONDecodeError:
                spec = None
            out.write(json.dumps({"id": ex["id"], "raw": text, "spec": spec, "tokens": int(gen.shape[1] - ids["input_ids"].shape[1]),
                                  "seconds": round(time.time() - t0, 2)}, ensure_ascii=False) + "\n")
            out.flush()
    print("DONE", a.out, flush=True)


if __name__ == "__main__":
    main()
