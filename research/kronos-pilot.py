"""Read-only replay; supplied candles and local, pinned Kronos model weights."""
import argparse
import json
import sys
from pathlib import Path
import pandas as pd
import torch

p = argparse.ArgumentParser()
p.add_argument('dataset')
p.add_argument('kronos_source')
p.add_argument('model')
p.add_argument('tokenizer')
a = p.parse_args()
sys.path.insert(0, a.kronos_source)
from model import Kronos, KronosTokenizer, KronosPredictor

torch.set_num_threads(2)
torch.manual_seed(94)
data = json.loads(Path(a.dataset).read_text())
df = pd.DataFrame(data['bars'])
ts = pd.to_datetime(df.time, unit='ms', utc=True)
fee, slip = data['fee'], data['slippage']
cost = ((1-slip)*(1-fee))/((1+slip)*(1+fee))
model = Kronos.from_pretrained(a.model).eval()
tokenizer = KronosTokenizer.from_pretrained(a.tokenizer).eval()
runner = KronosPredictor(model, tokenizer, device='cpu', max_context=128)
scores = {k: [] for k in ['DCG', 'Kronos-mini', 'sem ganho']}
for j in range(0, len(data['cases']), 8):
    batch = data['cases'][j:j+8]
    indices = [x['index'] for x in batch]
    pred = runner.predict_batch(
        [df.iloc[i-127:i+1].copy() for i in indices],
        [ts.iloc[i-127:i+1].reset_index(drop=True) for i in indices],
        [pd.Series(pd.date_range(ts.iloc[i] + pd.Timedelta(minutes=15), periods=4, freq='15min')) for i in indices],
        pred_len=4, T=1, top_p=0.9, sample_count=5, verbose=False,
    )
    for case, fc in zip(batch, pred):
        i = case['index']
        r = cost * df.close.iloc[i+4] / df.open.iloc[i+1] - 1
        expected = cost * fc.close.iloc[-1] / fc.open.iloc[0] - 1
        for k, signal in [('DCG', case['probability'] > 0.5), ('Kronos-mini', expected > 0), ('sem ganho', False)]:
            scores[k].append((bool(signal), float(r)))
out = {'n': len(data['cases']), 'start': str(ts.iloc[data['cases'][0]['index']+1]), 'last': str(ts.iloc[data['cases'][-1]['index']+4])}
for k, records in scores.items():
    equity = peak = 1.
    max_dd = 0.
    for s, r in records:
        if s:
            equity *= 1 + r
            peak = max(peak, equity)
            max_dd = max(max_dd, 1-equity/peak)
    out[k] = dict(acertos=sum(s==(r>0) for s,r in records), trades=sum(s for s,r in records),
        vencedoras=sum(s and r>0 for s,r in records), retorno=equity-1, drawdown=max_dd)
print(json.dumps(out, indent=2))
