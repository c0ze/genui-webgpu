set -euo pipefail
python -u edit.py
python q4f16.py --model wsp-bf16 --layout official-1.7b/tensor-cache.json --out mlc-edit
python q4_dequant.py --mlc mlc-edit --base Qwen/Qwen3-1.7B --out wsp-q4
python -u recover.py
python q4_dequant.py --mlc mlc-1.7b-wsp --base Qwen/Qwen3-1.7B --out recovered-q4
python - <<'PY'
from recover import verify,Path,json
from edit import load,sanity
e = json.load(open('edit.json'))
r = json.load(open('recovery.json'))
frozen = dict(wsp=e['selected'],recovery=r['selected'])
for key in ['mlc-edit','mlc-1.7b-wsp']:
    frozen[key] = verify(Path('official-1.7b'),Path(key))
frozen['q4_sanity'] = sanity(*load('wsp-q4'))
Path('frozen.json').write_text(json.dumps(frozen,indent=2))
PY
tar cf - mlc-1.7b-wsp | split -b 100M -d -a 2 - mlc-1.7b-wsp.tar.part
