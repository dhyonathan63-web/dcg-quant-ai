// Motor de backtest da Ômega — validação honesta, sem autoengano.
//
// Procedimento (o mesmo padrão que a Ômega cobra do DCG Quant AI):
//   1. Treino (60%): o Q-learning aprende com exploração (epsilon 15%),
//      os limiares de RSI são ajustados pela experiência.
//   2. Validação (20%): Q e limiares CONGELADOS, epsilon só 5% (ao vivo).
//      É aqui que se escolhe se a estratégia presta.
//   3. Teste travado (20%): Q e limiares CONGELADOS. Só reporta —
//      nunca escolhe nem salva nada. É o número que vale.
//   4. Walk-forward (3 dobras, janela expansiva): treina até X, testa o
//      trecho seguinte que nunca viu, rola para frente. O agregado
//      fora-da-amostra é o veredito final.
//
// Taxas de 0,05% por lado em todas as fases. Banca reiniciada em
// US$ 1.000 no início de cada fase (o aprendizado é o que carrega).

import { CONFIG } from './config.js';
import { bollinger, rsi, atr, volumeRatio, ema } from './indicators.js';
import { QLearner } from './qlearning.js';
import { evaluateSignal } from './strategy.js';
import { RiskManager } from './risk.js';
import { PaperBroker } from './paperBroker.js';

// Prepara indicadores de um par: 15m + macro 4h alinhado por tempo.
export function preparePair(candles15, candles4h) {
  const closes = candles15.map((c) => c.c);
  const vols = candles15.map((c) => c.v);
  const bb = bollinger(closes, CONFIG.strategy.bbPeriod, CONFIG.strategy.bbMult);
  const rsiArr = rsi(closes, CONFIG.strategy.rsiPeriod);
  const atrArr = atr(candles15, CONFIG.strategy.atrPeriod);
  const volArr = volumeRatio(vols, CONFIG.strategy.volPeriod);
  const closes4h = candles4h.map((c) => c.c);
  const ema200 = ema(closes4h, 200);
  // Macro por vela 15m: última vela 4h fechada até aquele instante.
  const macro = new Array(candles15.length).fill(null);
  let j = 0;
  for (let i = 0; i < candles15.length; i++) {
    while (j + 1 < candles4h.length && candles4h[j + 1].t <= candles15[i].t) j++;
    if (candles4h[j].t <= candles15[i].t && ema200[j] != null) {
      macro[i] = candles15[i].c > ema200[j] ? 'alta' : 'baixa';
    }
  }
  return { candles: candles15, bb, rsiArr, atrArr, volArr, macro };
}

// Roda uma fase (treino/validação/teste/dobra) sobre os pares preparados.
export function runPhase(prepared, broker, q, { training, fromIdx, toIdx }) {
  const startIdx = {};
  for (const pair of Object.keys(prepared)) {
    const p = prepared[pair];
    const from = Math.max(fromIdx, 100); // aquecimento dos indicadores
    for (let i = from; i < toIdx && i < p.candles.length; i++) {
      const c = p.candles[i];
      // 1) Saídas da posição aberta, se houver.
      broker.checkExits(pair, c, i, p.rsiArr[i], p.bb.mid[i], p.bb.upper[i], p.bb.lower[i]);
      // 2) Candidata nova: só quando o preço está esticado.
      //    'touch': toca a banda agora. 'hook': tocou na vela anterior e
      //    voltou para dentro agora (a reversão já começou).
      if (!broker.positions[pair] && p.bb.lower[i] != null) {
        const touched = CONFIG.strategy.entryMode === 'hook'
          ? (p.candles[i - 1].c <= p.bb.lower[i - 1] || p.candles[i - 1].c >= p.bb.upper[i - 1])
          : (c.c <= p.bb.lower[i] || c.c >= p.bb.upper[i]);
        if (!touched) continue;
        const sig = evaluateSignal({
          close: c.c, rsi: p.rsiArr[i], lower: p.bb.lower[i], upper: p.bb.upper[i],
          mid: p.bb.mid[i], atr: p.atrArr[i], volRatio: p.volArr[i], macro: p.macro[i], q,
          prev: { close: p.candles[i - 1].c, lower: p.bb.lower[i - 1], upper: p.bb.upper[i - 1], rsi: p.rsiArr[i - 1] },
        });
        const qd = sig.side
          ? q.decide({
              side: sig.side, rsi: p.rsiArr[i], close: c.c,
              upper: p.bb.upper[i], lower: p.bb.lower[i],
              atr: p.atrArr[i], volRatio: p.volArr[i], macro: p.macro[i],
            }, training)
          : { action: 'skip', qEnter: 0, qSkip: 0 };
        broker.tryOpen(pair, { ...sig, atr: p.atrArr[i], mid: p.bb.mid[i], rsi: p.rsiArr[i] }, c.c, c.t, i, qd);
      }
    }
    startIdx[pair] = fromIdx;
  }
  // Fecha posições abertas no fim da fase, no último fechamento.
  for (const pair of Object.keys(prepared)) {
    const p = prepared[pair];
    const pos = broker.positions[pair];
    if (pos) {
      const last = p.candles[Math.min(toIdx, p.candles.length) - 1];
      broker._close(pair, last.c, last.t, Math.min(toIdx, p.candles.length) - 1, 'fim da fase');
    }
  }
  return broker.scoreboard();
}

function summarize(sb) {
  return {
    trades: sb.trades,
    wins: sb.wins,
    losses: sb.losses,
    winRatePct: sb.winRatePct,
    profitFactor: sb.profitFactor === Infinity ? '∞' : sb.profitFactor,
    grossProfitUsdt: sb.grossProfitUsdt,
    grossLossUsdt: sb.grossLossUsdt,
    netPnlUsdt: sb.netPnlUsdt,
    bankrollUsdt: sb.bankrollUsdt,
    maxDrawdownPct: sb.maxDrawdownPct,
    perPair: sb.perPair,
  };
}

// Backtest completo: 60/20/20 + walk-forward de 3 dobras.
export function runBacktest(prepared, { persist = false } = {}) {
  const pairs = Object.keys(prepared);
  const n = Math.min(...pairs.map((p) => prepared[p].candles.length));
  const i60 = Math.floor(n * 0.6);
  const i80 = Math.floor(n * 0.8);

  const fresh = () => {
    const q = new QLearner();
    q.q = {};
    q.thresholds = { rsiLong: CONFIG.strategy.rsiLong, rsiShort: CONFIG.strategy.rsiShort };
    q.bucketStats = {};
    q.updates = 0;
    const risk = new RiskManager(CONFIG.startingBankrollUsdt);
    const broker = new PaperBroker(CONFIG.startingBankrollUsdt, q, risk);
    return { q, risk, broker };
  };

  // --- Fase 1: treino (Q aprende) ---
  let s = fresh();
  runPhase(prepared, s.broker, s.q, { training: true, fromIdx: 0, toIdx: i60 });
  const train = summarize(s.broker.scoreboard());
  if (persist) s.q.save();

  // --- Fase 2: validação (Q congelado) ---
  const valBroker = new PaperBroker(CONFIG.startingBankrollUsdt, s.q, new RiskManager(CONFIG.startingBankrollUsdt));
  valBroker.learningEnabled = false;
  runPhase(prepared, valBroker, s.q, { training: false, fromIdx: i60, toIdx: i80 });
  const validation = summarize(valBroker.scoreboard());

  // --- Fase 3: teste travado (Q congelado, só reporta) ---
  const testBroker = new PaperBroker(CONFIG.startingBankrollUsdt, s.q, new RiskManager(CONFIG.startingBankrollUsdt));
  testBroker.learningEnabled = false;
  runPhase(prepared, testBroker, s.q, { training: false, fromIdx: i80, toIdx: n });
  const lockedTest = summarize(testBroker.scoreboard());

  // --- Walk-forward: 3 dobras, janela expansiva ---
  const folds = [
    { trainTo: 0.5, testFrom: 0.5, testTo: 0.65 },
    { trainTo: 0.65, testFrom: 0.65, testTo: 0.8 },
    { trainTo: 0.8, testFrom: 0.8, testTo: 0.95 },
  ];
  const wfResults = [];
  for (const [k, f] of folds.entries()) {
    const fs = fresh();
    runPhase(prepared, fs.broker, fs.q, { training: true, fromIdx: 0, toIdx: Math.floor(n * f.trainTo) });
    const tb = new PaperBroker(CONFIG.startingBankrollUsdt, fs.q, new RiskManager(CONFIG.startingBankrollUsdt));
    tb.learningEnabled = false;
    runPhase(prepared, tb, fs.q, { training: false, fromIdx: Math.floor(n * f.testFrom), toIdx: Math.floor(n * f.testTo) });
    wfResults.push({ fold: k + 1, ...summarize(tb.scoreboard()) });
  }
  const oosTrades = wfResults.reduce((a, f) => a + f.trades, 0);
  const oosNet = wfResults.reduce((a, f) => a + f.netPnlUsdt, 0);
  const oosWins = wfResults.reduce((a, f) => a + f.wins, 0);
  const oosGrossProfit = wfResults.reduce((a, f) => a + f.grossProfitUsdt, 0);
  const oosGrossLoss = wfResults.reduce((a, f) => a + f.grossLossUsdt, 0);

  // Buy & hold no mesmo período do teste travado, para referência honesta.
  const buyHold = {};
  for (const pair of pairs) {
    const p = prepared[pair];
    const first = p.candles[i80].c;
    const last = p.candles[n - 1].c;
    buyHold[pair] = +(((last - first) / first) * 100).toFixed(2);
  }

  // Motivos de bloqueio mais comuns (da fase de teste travado).
  const blockReasons = {};
  for (const d of testBroker.decisions) {
    if (d.type === 'bloqueio') {
      const key = (d.reason || 'sem motivo').slice(0, 60);
      blockReasons[key] = (blockReasons[key] || 0) + 1;
    }
  }

  return {
    bot: CONFIG.name,
    version: CONFIG.version,
    mode: CONFIG.mode,
    pairs,
    timeframe: CONFIG.timeframe,
    candlesPerPair: n,
    period: {
      from: new Date(prepared[pairs[0]].candles[0].t).toISOString(),
      to: new Date(prepared[pairs[0]].candles[n - 1].t).toISOString(),
    },
    splits: { train, validation, lockedTest },
    walkForward: {
      folds: wfResults,
      outOfSample: {
        trades: oosTrades,
        wins: oosWins,
        winRatePct: oosTrades ? +(oosWins / oosTrades * 100).toFixed(1) : 0,
        profitFactor: oosGrossLoss > 0 ? +(oosGrossProfit / oosGrossLoss).toFixed(2) : 0,
        netPnlUsdt: +oosNet.toFixed(2),
      },
    },
    buyHoldLockedTestPct: buyHold,
    blockReasons,
    q: s.q.snapshot(),
    fees: `0,05% por lado (0,10% ida e volta)`,
    note: 'Backtest não é resultado ao vivo. Números do teste travado e do walk-forward fora-da-amostra são o veredito; treino e validação são diagnóstico.',
  };
}
