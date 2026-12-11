import { paperFill, PAPER_ORDER_USD, workerFeatures } from './paperPolicy.js';

const HORIZON = 4;
export const CANDLE_INTERVAL_MS = 900_000;
const WARMUP = 96;
const RATE = 0.08;

function featuresAt(candles, index) {
  const window = candles.slice(Math.max(0, index - 99), index + 1);
  const vector = workerFeatures(window)?.featureVector;
  return vector?.every(Number.isFinite) ? [1, ...vector] : null;
}

export function advanceCandleLearner(candles, previous, observedAt = Date.now()) {
  const start = previous
    ? candles.findIndex((candle) => candle.time > previous.lastProcessed)
    : Math.max(79, candles.length - WARMUP);
  if (start < 0 || start >= candles.length) return null;
  const next = previous ? { ...previous, pending: [...previous.pending], weights: [...previous.weights] } : {
    weights: Array(9).fill(0), pending: [], historical: 0, live: 0, correct: 0, noGainCorrect: 0,
  };
  next.recentLive = [...(next.recentLive || [])];
  next.missing = next.missing || 0;
  next.catchUp = next.catchUp || 0;
  next.initial = next.initial || 0;
  for (let index = start; index < candles.length; index++) {
    const candle = candles[index];
    for (const forecast of next.pending) {
      if (forecast.due < candle.time) {
        next.missing++;
        continue;
      }
      if (forecast.due !== candle.time) continue;
      const entry = paperFill('BUY', PAPER_ORDER_USD, forecast.price);
      const exit = paperFill('SELL', entry.quantity, candle.close);
      const netReturn = (exit.quote - exit.fee) / (entry.quote + entry.fee) - 1;
      const label = Number(netReturn > 0);
      const error = label - forecast.score;
      next.weights = next.weights.map((weight, i) => weight + RATE * error * forecast.vector[i]);
      if (forecast.origin === 'catch-up') next.catchUp++;
      else if (forecast.origin === 'initial') next.initial++;
      else if (forecast.historical) next.historical++;
      else {
        const correct = Number(forecast.score > 0.5) === label;
        next.live++;
        next.correct += Number(correct);
        next.noGainCorrect += Number(label === 0);
        next.recentLive.unshift({
          predictedAt: forecast.due - HORIZON * CANDLE_INTERVAL_MS,
          evaluatedAt: candle.time, predictedGain: forecast.score > 0.5,
          actualGain: Boolean(label), correct, netReturn,
        });
        next.recentLive.length = Math.min(next.recentLive.length, 24);
      }
      next.lastResolved = candle.time;
    }
    next.pending = next.pending.filter(({ due }) => due > candle.time);
    const vector = featuresAt(candles, index);
    if (vector) {
      const logit = next.weights.reduce((sum, weight, i) => sum + weight * vector[i], 0);
      const score = 1 / (1 + Math.exp(-logit));
      const fresh = index === candles.length - 1 &&
        observedAt >= candle.time + CANDLE_INTERVAL_MS &&
        observedAt < candle.time + 2 * CANDLE_INTERVAL_MS;
      const origin = fresh ? 'live' : previous ? 'catch-up' : 'initial';
      next.pending.push({
        due: candle.time + HORIZON * CANDLE_INTERVAL_MS, price: candle.close, score, vector,
        origin, historical: origin !== 'live',
      });
    }
    next.lastProcessed = candle.time;
  }
  return next;
}
