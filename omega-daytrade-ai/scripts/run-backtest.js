// Roda o backtest da Ômega: 60/20/20 + walk-forward de 3 dobras.
// Uso: npm run backtest
// RNG com seed fixa: o resultado é reproduzível (mesmo número toda vez).

import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from '../src/config.js';
import { preparePair, runBacktest } from '../src/backtest.js';

// RNG determinístico (mulberry32) para reproduzir o resultado.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
Math.random = mulberry32(42);

const DATA_DIR = path.join(process.cwd(), 'data');
const prepared = {};
for (const pair of CONFIG.pairs) {
  const c15 = JSON.parse(fs.readFileSync(path.join(DATA_DIR, `candles-${pair}-${CONFIG.timeframe}.json`), 'utf8'));
  const c4h = JSON.parse(fs.readFileSync(path.join(DATA_DIR, `candles-${pair}-${CONFIG.macroTimeframe}.json`), 'utf8'));
  prepared[pair] = preparePair(c15, c4h);
}

const report = runBacktest(prepared);
fs.writeFileSync(path.join(DATA_DIR, 'backtest-report.json'), JSON.stringify(report, null, 2));

function line(title, s) {
  console.log(
    `${title.padEnd(14)} trades ${String(s.trades).padStart(4)} · acerto ${String(s.winRatePct).padStart(5)}% · PF ${String(s.profitFactor).padStart(5)} · líquido US$ ${String(s.netPnlUsdt).padStart(9)} · banca US$ ${String(s.bankrollUsdt).padStart(9)} · DD máx ${s.maxDrawdownPct}%`,
  );
}
console.log(`\nΩ Ômega v${report.version} — backtest ${report.period.from.slice(0, 10)} a ${report.period.to.slice(0, 10)} (${report.candlesPerPair} velas/par, 15m)`);
console.log('Taxas: 0,05% por lado. Banca inicial US$ 1.000 por fase.\n');
line('Treino 60%', report.splits.train);
line('Validação 20%', report.splits.validation);
line('Teste travado', report.splits.lockedTest);
console.log('\nWalk-forward (fora-da-amostra):');
for (const f of report.walkForward.folds) line(`  dobra ${f.fold}`, f);
const oos = report.walkForward.outOfSample;
console.log(`  OOS agregado  trades ${oos.trades} · acerto ${oos.winRatePct}% · PF ${oos.profitFactor} · líquido US$ ${oos.netPnlUsdt}`);
console.log(`\nBuy & hold no período do teste travado: ${Object.entries(report.buyHoldLockedTestPct).map(([p, v]) => `${p} ${v}%`).join(' · ')}`);
console.log('\nMotivos de bloqueio mais comuns (teste travado):');
for (const [reason, count] of Object.entries(report.blockReasons).sort((a, b) => b[1] - a[1]).slice(0, 8)) {
  console.log(`  ${String(count).padStart(4)}x  ${reason}`);
}
console.log(`\nQ-learning: ${report.q.states} estados, ${report.q.updates} atualizações, limiares RSI long ${report.q.thresholds.rsiLong} / short ${report.q.thresholds.rsiShort}.`);
console.log(`\n${report.note}`);
console.log('Relatório completo em data/backtest-report.json');
