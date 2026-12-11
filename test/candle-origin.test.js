import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceCandleLearner, CANDLE_INTERVAL_MS as step } from '../src/engine/candleLearner.js';

const candles = Array.from({ length: 250 }, (_, i) => {
  const open = 100 + 0.05 * i + Math.sin(0.33 * i);
  const close = open + 0.25 * Math.cos(0.37 * i);
  return { time: (i + 1) * step, open, close, high: Math.max(open, close) + 0.4,
    low: Math.min(open, close) - 0.4, volume: 30 + 10 * Math.sin(0.31 * i) };
});
const advance = (length, state) => advanceCandleLearner(candles.slice(0, length), state, (length + 1) * step);

test('catch-up learns the same weights but never credits replay as live', () => {
  const initial = advance(230);
  const caughtUp = advance(250, initial);
  let streaming = initial;
  for (let length = 231; length <= 250; length++) streaming = advance(length, streaming);
  assert.equal(initial.initial, 92);
  assert.equal(caughtUp.initial, 95);
  assert.equal(caughtUp.live, 1);
  assert.equal(caughtUp.catchUp, 16);
  assert.equal(streaming.live, 17);
  assert.deepEqual(caughtUp.weights, streaming.weights);
  assert.equal(advance(250, caughtUp), null);
});

test('even the newest candle is replay when there is newer time already elapsed', () => {
  const stale = advanceCandleLearner(candles, advance(230), 252 * step);
  assert.equal(stale.pending.at(-1).origin, 'catch-up');
});

test('legacy pending remains auditable and legacy counts are retained', () => {
  const initial = advance(230);
  const previous = { ...initial, initial: undefined, historical: 55,
    pending: initial.pending.map(({ origin, ...rest }) => rest) };
  const next = advance(234, previous);
  assert.equal(next.historical, 58);
  assert.equal(next.live, 1);
  assert.equal(next.catchUp, 0);
});
