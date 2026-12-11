import fs from 'node:fs';
import { advanceCandleLearner } from '../src/engine/candleLearner.js';
import { PAPER_FEE, PAPER_SLIPPAGE } from '../src/engine/paperPolicy.js';

const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const rows = Object.values(input.result).find(Array.isArray).slice(0, -1);
const step = 900000;
const bars = rows.map(([t, o, h, l, c, vwap, v]) => ({ time: t * 1000, open: +o, high: +h, low: +l, close: +c, volume: +v, amount: +vwap * +v }));
if (bars.length < 300 || bars.some((bar, i) => Object.values(bar).some(x => !Number.isFinite(x)) ||
  bar.open <= 0 || bar.close <= 0 || (i && bar.time - bars[i - 1].time !== step))) throw Error('Amostra incompleta ou inválida');
let state;
const cases = [];
for (let i = 159; i < bars.length - 4; i++) {
  state = advanceCandleLearner(bars.slice(0, i + 1), state, bars[i].time + step);
  if (i >= 255 && (i - 255) % 4 === 0) {
    cases.push({ index: i, probability: state.pending.at(-1).score });
  }
}
console.log(JSON.stringify({ bars, cases, fee: PAPER_FEE, slippage: PAPER_SLIPPAGE }));
