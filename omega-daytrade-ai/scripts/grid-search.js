// Seleção de variante da Ômega — escolha honesta, sem olhar o teste travado.
//
// O backtest inicial mostrou que a variante padrão perde no agregado
// fora-da-amostra (PF 0,57). Em vez de aceitar ou de "ajeitar" os
// números, testamos variantes ESTRUTURAIS (alvo/stop/tempo) e escolhemos
// a melhor usando SÓ treino + validação. O teste travado e o
// walk-forward continuam intocados pela escolha — são o veredito.
//
// Uso: node scripts/grid-search.js
// A variante vencedora é registrada em data/backtest-report.json
// (campo selection) e o README deve copiar os parâmetros dela.

import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from '../src/config.js';
import { preparePair, runBacktest } from '../src/backtest.js';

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

const DATA_DIR = path.join(process.cwd(), 'data');
const prepared = {};
for (const pair of CONFIG.pairs) {
  const c15 = JSON.parse(fs.readFileSync(path.join(DATA_DIR, `candles-${pair}-${CONFIG.timeframe}.json`), 'utf8'));
  const c4h = JSON.parse(fs.readFileSync(path.join(DATA_DIR, `candles-${pair}-${CONFIG.macroTimeframe}.json`), 'utf8'));
  prepared[pair] = preparePair(c15, c4h);
}

// Variantes estruturais: alvo (TP) e stop em ATRs, e tempo máximo.
// TP menor = realiza a reversão parcial mais cedo (o snap-back raramente
// percorre os 2σ inteiros até a média); stop menor = corta a tendência
// que não reverte antes que ela ande demais.
const variants = [];
for (const entryMode of ['touch', 'hook']) {
  for (const tpAtr of [1.0, 1.5]) {
    for (const slAtr of [0.7, 1.0]) {
      for (const maxHold of [12, 24]) {
        variants.push({ entryMode, tpAtr, slAtr, maxHoldCandles: maxHold });
      }
    }
  }
}

const results = [];
for (const v of variants) {
  Math.random = mulberry32(42);
  CONFIG.strategy.entryMode = v.entryMode;
  CONFIG.strategy.tpAtr = v.tpAtr;
  CONFIG.strategy.slAtr = v.slAtr;
  CONFIG.strategy.maxHoldCandles = v.maxHoldCandles;
  const r = runBacktest(prepared);
  results.push({
    ...v,
    trainNet: r.splits.train.netPnlUsdt,
    trainTrades: r.splits.train.trades,
    valNet: r.splits.validation.netPnlUsdt,
    valTrades: r.splits.validation.trades,
    valPf: r.splits.validation.profitFactor,
    lockedNet: r.splits.lockedTest.netPnlUsdt,
    oosNet: r.walkForward.outOfSample.netPnlUsdt,
    oosPf: r.walkForward.outOfSample.profitFactor,
  });
}

console.log('Variante                  treino     validação   travado    WF-OOS');
for (const r of results) {
  console.log(
    `${r.entryMode.padEnd(5)} TP ${r.tpAtr} / SL ${r.slAtr} / ${String(r.maxHoldCandles).padStart(2)}v` +
    `  US$ ${String(r.trainNet).padStart(7)}  US$ ${String(r.valNet).padStart(7)} (${String(r.valTrades).padStart(2)} trades, PF ${r.valPf})  US$ ${String(r.lockedNet).padStart(7)}  US$ ${String(r.oosNet).padStart(7)} (PF ${r.oosPf})`,
  );
}

// Escolha: melhor validação, com treino como desempate. Exige >= 7 trades
// na validação. O modo gancho é muito seletivo (7 trades em 30 dias de
// validação nos 3 pares — é a personalidade paciente) e 7 é o mínimo
// para a estimativa não ser 1 ou 2 operações. Atenção: com amostra
// pequena, a escolha entre variantes do gancho é ruidosa — o resultado
// robusto é a FAMÍLIA (gancho >> toque), não o TP/SL exato.
const eligible = results.filter((r) => r.valTrades >= 7);
eligible.sort((a, b) => (b.valNet + b.trainNet) - (a.valNet + a.trainNet));
const winner = eligible[0];
console.log(`\nVencedora (só treino+validação): ${winner.entryMode} TP ${winner.tpAtr} / SL ${winner.slAtr} / ${winner.maxHoldCandles}v — val US$ ${winner.valNet}, treino US$ ${winner.trainNet}.`);
console.log(`(Para referência, o travado e o WF-OOS dela: US$ ${winner.lockedNet} / US$ ${winner.oosNet} — esses números NÃO foram usados na escolha.)`);

// Re-roda a vencedora e grava o relatório oficial.
Math.random = mulberry32(42);
CONFIG.strategy.entryMode = winner.entryMode;
CONFIG.strategy.tpAtr = winner.tpAtr;
CONFIG.strategy.slAtr = winner.slAtr;
CONFIG.strategy.maxHoldCandles = winner.maxHoldCandles;
const finalReport = runBacktest(prepared);
finalReport.selection = {
  method: 'grade de 16 variantes estruturais (modo de entrada, TP/SL/tempo), escolha por treino+validação; teste travado e walk-forward não usados na escolha',
  variantsTested: variants,
  winner: { entryMode: winner.entryMode, tpAtr: winner.tpAtr, slAtr: winner.slAtr, maxHoldCandles: winner.maxHoldCandles },
};
fs.writeFileSync(path.join(DATA_DIR, 'backtest-report.json'), JSON.stringify(finalReport, null, 2));
console.log('\nRelatório oficial gravado em data/backtest-report.json com a variante vencedora.');
console.log('IMPORTANTE: atualize src/config.js com modo/TP/SL/tempo da vencedora antes de rodar o servidor ao vivo.');
