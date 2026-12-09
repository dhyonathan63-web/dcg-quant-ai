import { calcEMASeries, extractMarketFeatures } from './indicators.js';
import { createInitialBrain, decideAction, learnFromTrade } from './rlAgent.js';

export const PAPER_ORDER_USD = 20;
export const PAPER_FEE = 0.0005;
export const PAPER_SLIPPAGE = 0.0003;

export function paperFill(side, amount, referencePrice) {
  const price = referencePrice * (side === 'BUY' ? 1 + PAPER_SLIPPAGE : 1 - PAPER_SLIPPAGE);
  const quantity = side === 'BUY' ? amount / price : amount;
  const quote = quantity * price;
  return { quantity, quote, fee: quote * PAPER_FEE };
}

export function workerFeatures(candles) {
  const recent = candles.slice(-100);
  const closes = recent.map(({ close }) => close);
  const fast = calcEMASeries(closes, 35).at(-1);
  const slow = calcEMASeries(closes, 80).at(-1);
  return extractMarketFeatures(recent, { macroTrend: Math.max(-1, Math.min(1, (fast / slow - 1) * 200)) });
}

export function workerDecision(brain, features, position, strategy = 'model') {
  if (position) {
    const change = features.price / position.entryPrice - 1;
    if (change <= -0.008) return { action: 'SELL', reason: 'Stop' };
    if (change >= 0.015) return { action: 'SELL', reason: 'Alvo' };
    return { action: 'HOLD', reason: 'Mantendo posição' };
  }
  if (strategy === 'ema') {
    return { action: features.ema9 > features.ema21 && features.price > features.ema50 ? 'BUY' : 'HOLD' };
  }
  return decideAction(brain, features, null, { allowExploration: false, regimeFilter: true });
}

export function positionFromFill(features, quantity, quote, fee, time) {
  return {
    side: 'LONG', quantity, entryPrice: quote / quantity, cost: quote + fee, entryTime: time, entryFee: fee,
    entryStateKey: features.stateKey, entryVector: features.featureVector, entrySignals: features.signals,
  };
}

export function tradeFromFill(position, quantity, quote, fee, reason, time) {
  const cost = position.cost * Math.min(1, quantity / position.quantity);
  const pnlUsd = quote - fee - cost;
  return { ...position, exitPrice: quote / quantity, exitReason: reason, pnlUsd, pnlPct: pnlUsd / cost, time,
    fees: position.entryFee === undefined ? null : position.entryFee + fee };
}

function replay(candles, start, end, brain, { learn = false, strategy } = {}) {
  let position;
  let net = 0;
  let tradesCount = 0;
  let wins = 0;
  let maxDrawdownPct = 0;
  let peak = 1000;
  for (let i = start; i < end; i++) {
    const candle = candles[i];
    const features = workerFeatures(candles.slice(Math.max(0, i - 99), i + 1));
    if (!features) continue;
    const signal = workerDecision(brain, features, position, strategy);
    if (signal.action === 'BUY') {
      const fill = paperFill('BUY', PAPER_ORDER_USD, candle.close);
      position = positionFromFill(features, fill.quantity, fill.quote, fill.fee, candle.time);
    } else if (position && signal.action === 'SELL') {
      const fill = paperFill('SELL', position.quantity, candle.close);
      const trade = tradeFromFill(position, fill.quantity, fill.quote, fill.fee, signal.reason, candle.time);
      net += trade.pnlUsd;
      tradesCount++;
      if (trade.pnlUsd > 0) wins++;
      if (learn) brain = learnFromTrade(brain, trade, features);
      position = null;
    }
    const valuation = position && paperFill('SELL', position.quantity, candle.close);
    const equity = 1000 + net + (valuation ? valuation.quote - valuation.fee - position.cost : 0);
    peak = Math.max(peak, equity);
    maxDrawdownPct = Math.max(maxDrawdownPct, (peak - equity) / peak * 100);
  }
  return { brain, metrics: {
    tradesCount, wins, winRate: tradesCount ? wins * 100 / tradesCount : 0,
    finalBalance: 1000 + net, maxDrawdownPct, openAtEnd: Boolean(position),
  } };
}

export function evaluatePaperHistory(candles) {
  const first = Math.floor(candles.length * 0.6);
  const middle = Math.floor(candles.length * 0.8);
  const fresh = createInitialBrain();
  const initialTraining = replay(candles, 79, first, fresh, { learn: true });
  const windows = [[first, middle], [middle, candles.length]].map(([start, end]) => {
    const trained = start === first ? initialTraining : replay(candles, 79, start, fresh, { learn: true });
    return {
      start: candles[start].time, end: candles[end - 1].time, candles: end - start,
      learned: replay(candles, start, end, trained.brain).metrics,
      baseline: replay(candles, start, end, fresh).metrics,
      ema: replay(candles, start, end, fresh, { strategy: 'ema' }).metrics,
    };
  });
  return { windows, initialTraining, trainCandles: first };
}

export const RESEARCH_BATCH_CANDLES = 96;
export const RESEARCH_TRAIN_CANDLES = 64;

export function advancePaperResearch(candles, previous) {
  const history = candles.slice(0, -1);
  const nextIndex = previous
    ? history.findIndex((candle) => candle.time > previous.lastEvaluated)
    : history.length - RESEARCH_BATCH_CANDLES;
  if (nextIndex < 0) return null;
  const start = Math.max(79, nextIndex);
  const end = start + RESEARCH_BATCH_CANDLES;
  if (start < 79 || end > history.length) return null;
  const split = start + RESEARCH_TRAIN_CANDLES;
  const baseline = previous?.brain ?? createInitialBrain();
  const fitted = replay(history, start, split, baseline, { learn: true });
  const evaluation = replay(history, split, end, fitted.brain).metrics;
  const reference = replay(history, split, end, baseline).metrics;
  const cycle = {
    number: (previous?.cycles[0]?.number ?? 0) + 1,
    from: history[start].time,
    testFrom: history[split].time,
    through: history[end - 1].time,
    trainedTrades: fitted.metrics.tradesCount,
    evaluation, reference,
  };
  return {
    brain: fitted.brain,
    lastEvaluated: cycle.through,
    cycles: [cycle, ...(previous?.cycles || [])].slice(0, 20),
  };
}
