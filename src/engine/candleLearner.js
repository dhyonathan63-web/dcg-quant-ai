import { paperFill, PAPER_ORDER_USD, workerFeatures } from './paperPolicy.js';

const HORIZON = 4;
const INTERVAL_MS = 900_000;
const WARMUP = 96;
const RATE = 0.08;

function featuresAt(candles, index) {
  const window = candles.slice(Math.max(0, index - 99), index + 1);
  const vector = workerFeatures(window)?.featureVector;
  return vector?.every(Number.isFinite) ? [1, ...vector] : null;
}

export function advanceCandleLearner(candles, previous) {
  const start = previous
    ? candles.findIndex((candle) => candle.time > previous.lastProcessed)
    : Math.max(79, candles.length - WARMUP);
  if (start < 0 || start >= candles.length) return null;
  let next = previous ? { ...previous, pending: [...previous.pending], weights: [...previous.weights] } : {
    weights: Array(9).fill(0), pending: [], historical: 0, live: 0, correct: 0, noGainCorrect: 0,
  };
  for (let index = start; index < candles.length; index++) {
    const candle = candles[index];
    for (const forecast of next.pending) {
      if (forecast.due !== candle.time) continue;
      const entry = paperFill('BUY', PAPER_ORDER_USD, forecast.price);
      const exit = paperFill('SELL', entry.quantity, candle.close);
      const label = Number(exit.quote - exit.fee > entry.quote + entry.fee);
      const error = label - forecast.score;
      next.weights = next.weights.map((weight, i) => weight + RATE * error * forecast.vector[i]);
      if (forecast.historical) next.historical++;
      else {
        next.live++;
        next.correct += Number(Number(forecast.score > 0.5) === label);
        next.noGainCorrect += Number(label === 0);
      }
      next.lastResolved = candle.time;
    }
    next.pending = next.pending.filter(({ due }) => due > candle.time);
    const vector = featuresAt(candles, index);
    if (vector) {
      const logit = next.weights.reduce((sum, weight, i) => sum + weight * vector[i], 0);
      const score = 1 / (1 + Math.exp(-logit));
      next.pending.push({
        due: candle.time + HORIZON * INTERVAL_MS, price: candle.close, score, vector,
        historical: !previous && index < candles.length - 1,
      });
    }
    next.lastProcessed = candle.time;
  }
  return next;
}
