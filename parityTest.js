/**
 * Item 4: Live vs Backtest Signal Parity Test.
 * Runs the exact same Champion DNA through both backtest (evaluateEntrySignal)
 * and live engine (decideAction) candle-by-candle and reports every divergence.
 */
import { fetchHistoricalCandles } from './src/engine/marketFeed.js';
import { createInitialBrain, decideAction } from './src/engine/rlAgent.js';
import { loadChampionDNA, precomputeDataset, evaluateEntrySignal } from './evolutionEngine.js';

export async function runParityTest(symbol = 'ETHUSDT', interval = '15m', limit = 300) {
  const { dna, generation } = loadChampionDNA();
  const candles = await fetchHistoricalCandles(symbol, interval, limit);
  const rows = precomputeDataset(candles);
  const cleanBrain = createInitialBrain();

  let matched = 0;
  let buySignals = 0;
  let sellSignals = 0;
  const divergences = [];

  for (let i = 0; i < rows.length; i++) {
    const f = rows[i];
    const bt = evaluateEntrySignal(dna, f);
    const live = decideAction(cleanBrain, f, null, {
      allowExploration: false,
      regimeFilter: true,
      dna,
    });

    if (bt.side === 'BUY') buySignals++;
    if (bt.side === 'SELL') sellSignals++;

    if (bt.side === live.action) {
      matched++;
    } else {
      divergences.push({
        time: f.timeLabel,
        price: f.price,
        backtest: bt.side,
        backtestReason: bt.reason,
        live: live.action,
        liveReason: live.reason,
      });
    }
  }

  const total = rows.length;
  const parityPct = total > 0 ? Number(((matched / total) * 100).toFixed(2)) : 100;

  return {
    symbol,
    interval,
    dnaGeneration: generation,
    candlesChecked: total,
    buySignals,
    sellSignals,
    matched,
    divergencesCount: divergences.length,
    parityPct,
    divergences: divergences.slice(0, 15),
  };
}

// Allow direct CLI execution
if (process.argv[1] && process.argv[1].endsWith('parityTest.js')) {
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  const report = await runParityTest('ETHUSDT', '15m', 300);
  console.log('=== ITEM 4: LIVE vs BACKTEST PARITY REPORT ===');
  console.log(JSON.stringify(report, null, 2));
}
