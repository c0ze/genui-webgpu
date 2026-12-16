set -eu
unzip -oq adapters.zip
pip install -q transformers==5.25.0 peft==0.22.0 xgrammar==0.2.9
python -u - <<'PY'
import torch
from importlib.metadata import version
from huggingface_hub import snapshot_download
print(torch.cuda.get_device_name(), [version(p) for p in ['torch','transformers','peft','xgrammar']])
for size in ['1.7B']:
    print(snapshot_download('Qwen/Qwen3-'+size, ignore_patterns=['*.onnx','*.bin']))
    snapshot_download('mlc-ai/Qwen3-'+size+'-q4f16_1-MLC', local_dir='official-'+size.lower(),
                      allow_patterns=['tensor-cache.json','mlc-chat-config.json'])
PY
