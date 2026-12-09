import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateEntrySignal } from '../evolutionEngine.js';

const dna = {
  minAtrPct: 0.0042,
  maxAtrRatio: 1.85,
  maxEmaCrosses40: 2,
  macroMin: 0.04,
  rsiLongMin: 48,
  rsiLongMax: 70,
  rsiShortMin: 30,
  rsiShortMax: 52,
  volBreakoutMult: 1.35,
  enableTrend: true,
  enableVwap: true,
  enableBreakout: true,
};

function features(overrides = {}) {
  return {
    atrPct: 0.006,
    atrRatio: 1.1,
    emaCrosses40: 0,
    ema9: 110,
    ema21: 105,
    ema50: 100,
    macroTrend: 0.08,
    isBullCandle: true,
    isBearCandle: false,
    rsi: 55,
    low: 104,
    high: 111,
    price: 110,
    vwap: 106,
    macdHistogram: 1,
    percentB: 0.7,
    volRatio: 1.2,
    trend4h: 1,
    upperWickRatio: 0.1,
    lowerWickRatio: 0.1,
    distToResistancePct: 0.01,
    distToSupportPct: 0.01,
    regime: 'TRENDING',
    adx: 30,
    ...overrides,
  };
}

test('blocks compressed volatility', () => {
  assert.equal(evaluateEntrySignal(dna, features({ atrPct: 0.002 })).side, 'HOLD');
});

test('blocks abnormal volatility spikes', () => {
  const result = evaluateEntrySignal(dna, features({ atrRatio: 2.2 }));
  assert.equal(result.side, 'HOLD');
  assert.match(result.reason, /Alta Volatilidade/);
});

test('allows a valid trend setup', () => {
  assert.equal(evaluateEntrySignal(dna, features()).side, 'BUY');
});
