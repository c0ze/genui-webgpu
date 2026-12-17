
import json, torch
from pathlib import Path
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer
from huggingface_hub import snapshot_download
from recover import pack_model, projections, verify, write

BASE = "Qwen/Qwen3-1.7B"
ADAPTER = "lora-miniui-1.7b"
SFT = [json.loads(l) for l in open("sft_train.jsonl")]

snapshot_download("mlc-ai/Qwen3-1.7B-q4f16_1-MLC", local_dir="official-1.7b",
                  allow_patterns=["tensor-cache.json", "mlc-chat-config.json"])

tok = AutoTokenizer.from_pretrained(BASE)
base_m = AutoModelForCausalLM.from_pretrained(BASE, dtype=torch.float16, device_map="cuda")
model = PeftModel.from_pretrained(base_m, ADAPTER).merge_and_unload()
model.eval()
model.save_pretrained("merged-miniui-1.7b", safe_serialization=True)
tok.save_pretrained("merged-miniui-1.7b")


def calibrate_sft(model, tok, rows, batch_size=4, max_len=1400):
    """Schema-agnostic activation Gram calibration for MiniUI SFT sequences."""
    grams = {}
    valid_mask = [None]

    def hook(key):
        def capture(module, args):
            x = args[0][valid_mask[0]].float()
            if key not in grams:
                grams[key] = x.T @ x
            else:
                grams[key].addmm_(x.T, x)
        return capture

    handles = [mods[0].register_forward_pre_hook(hook(key)) for key, mods in projections(model)]
    seqs = []
    for r in rows:
        p = tok.apply_chat_template(r["messages"], tokenize=False, add_generation_prompt=True, enable_thinking=False)
        ids = tok(p + r["completion"], add_special_tokens=False)["input_ids"][:max_len]
        seqs.append(ids)
    for i in range(0, len(seqs), batch_size):
        chunk = seqs[i:i + batch_size]
        sizes = [len(s) for s in chunk]
        max_n = max(sizes)
        pad_id = tok.pad_token_id if tok.pad_token_id is not None else tok.eos_token_id
        ids = torch.tensor([s + [pad_id] * (max_n - len(s)) for s in chunk], device=model.device)
        valid_mask[0] = torch.arange(max_n, device=model.device) < torch.tensor(sizes, device=model.device)[:, None]
        model.model(ids, use_cache=False)
    for h in handles:
        h.remove()
    return grams


original = {m: m.weight.cpu().clone() for _, mods in projections(model) for m in mods}
with torch.no_grad():
    grams = calibrate_sft(model, tok, SFT[:128])
    arrays, stats = pack_model(model, original, grams, "gptq")
write(arrays, Path("official-1.7b"), Path("mlc-miniui-1.7b"))
verify(Path("official-1.7b"), Path("mlc-miniui-1.7b"))
Path("pack_stats.json").write_text(json.dumps(stats, indent=2))
print("PACKED MINIUI Q4-RECOVERED OK", flush=True)
