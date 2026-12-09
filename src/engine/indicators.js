/**
 * Technical indicators, Market Regime (ADX/ATR), and continuous feature vector for IA v2.0.
 */

export function calcEMASeries(values, period) {
  if (!values || values.length === 0) return [];
  const k = 2 / (period + 1);
  const ema = [values[0]];
  for (let i = 1; i < values.length; i++) {
    ema.push(values[i] * k + ema[i - 1] * (1 - k));
  }
  return ema;
}

export function calcRSI(closes, period = 14) {
  if (!closes || closes.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  const start = closes.length - period;
  for (let i = start; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function calcMACD(closes) {
  if (!closes || closes.length < 26) {
    return { macd: 0, signal: 0, histogram: 0 };
  }
  const ema12 = calcEMASeries(closes, 12);
  const ema26 = calcEMASeries(closes, 26);
  const macdLine = ema12.map((v, i) => v - ema26[i]);
  const signalLine = calcEMASeries(macdLine, 9);
  const lastIdx = macdLine.length - 1;
  const macd = macdLine[lastIdx];
  const signal = signalLine[lastIdx];
  return {
    macd,
    signal,
    histogram: macd - signal,
  };
}

export function calcBollinger(closes, period = 20, mult = 2) {
  if (!closes || closes.length < period) {
    const last = closes[closes.length - 1] || 0;
    return { upper: last, middle: last, lower: last, percentB: 0.5 };
  }
  const slice = closes.slice(-period);
  const mean = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / period;
  const std = Math.sqrt(variance);
  const upper = mean + mult * std;
  const lower = mean - mult * std;
  const last = closes[closes.length - 1];
  const percentB = upper === lower ? 0.5 : (last - lower) / (upper - lower);
  return { upper, middle: mean, lower, percentB };
}

export function calcVolumeRatio(volumes, period = 20) {
  if (!volumes || volumes.length < 3) return 1;
  const slice = volumes.slice(-period - 2, -2);
  if (slice.length === 0) return 1;
  const avg = slice.reduce((a, b) => a + b, 0) / slice.length;
  // Use max(openCandleVol, lastClosedCandleVol) so live open candles match closed-candle backtests 1:1
  const current = Math.max(volumes[volumes.length - 1], volumes[volumes.length - 2]);
  return avg > 0 ? current / avg : 1;
}

/**
 * Average True Range (ATR) for volatility-aware dynamic Stop Loss & Take Profit.
 */
export function calcATR(candles, period = 14) {
  if (!candles || candles.length < period + 1) return 0;
  let sumTR = 0;
  const start = candles.length - period;
  for (let i = start; i < candles.length; i++) {
    const cur = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    sumTR += tr;
  }
  return sumTR / period;
}

/**
 * Average Directional Index (ADX) to distinguish Trending vs Sideways/Choppy regimes.
 */
export function calcADX(candles, period = 14) {
  if (!candles || candles.length < period + 2) {
    return { adx: 20, plusDI: 20, minusDI: 20 };
  }
  let trSum = 0;
  let plusDM = 0;
  let minusDM = 0;
  const start = candles.length - period;

  for (let i = start; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
    trSum += tr;
    if (upMove > downMove && upMove > 0) plusDM += upMove;
    if (downMove > upMove && downMove > 0) minusDM += downMove;
  }

  if (trSum === 0) return { adx: 15, plusDI: 0, minusDI: 0 };
  const plusDI = (plusDM / trSum) * 100;
  const minusDI = (minusDM / trSum) * 100;
  const diSum = plusDI + minusDI;
  const dx = diSum > 0 ? (Math.abs(plusDI - minusDI) / diSum) * 100 : 0;

  return { adx: dx, plusDI, minusDI };
}

/**
 * Volume Weighted Average Price (VWAP) over recent session candles.
 */
export function calcVWAP(candles, period = 60) {
  if (!candles || candles.length === 0) return 0;
  const slice = candles.slice(-period);
  let pvSum = 0;
  let volSum = 0;
  for (const c of slice) {
    const typical = (c.high + c.low + c.close) / 3;
    pvSum += typical * c.volume;
    volSum += c.volume;
  }
  return volSum > 0 ? pvSum / volSum : slice[slice.length - 1].close;
}

/**
 * Extracts normalized signals [-1, 1], regime (ADX/ATR), continuous 8-feature vector, and discrete stateKey.
 */
export function extractMarketFeatures(candles, extraContext = {}) {
  if (!candles || candles.length < 26) {
    return null;
  }

  const { macroTrend = 0, trend4h = 0, orderBookImbalance = 0, btcMomentum = 0 } = extraContext;

  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);
  const lastPrice = closes[closes.length - 1];

  const ema9Arr = calcEMASeries(closes, 9);
  const ema21Arr = calcEMASeries(closes, 21);
  const ema50Arr = calcEMASeries(closes, Math.min(50, closes.length));
  const ema9 = ema9Arr[ema9Arr.length - 1];
  const ema21 = ema21Arr[ema21Arr.length - 1];
  const ema50 = ema50Arr[ema50Arr.length - 1];

  const lastCandle = candles[candles.length - 1];
  const isBullCandle = lastCandle.close > lastCandle.open;
  const isBearCandle = lastCandle.close < lastCandle.open;

  // Wick Rejection & Candle Body Strength
  const candleRange = Math.max(1e-9, lastCandle.high - lastCandle.low);
  const bodyRatio = Math.abs(lastCandle.close - lastCandle.open) / candleRange;
  const upperWickRatio = (lastCandle.high - Math.max(lastCandle.open, lastCandle.close)) / candleRange;
  const lowerWickRatio = (Math.min(lastCandle.open, lastCandle.close) - lastCandle.low) / candleRange;

  // Automatic Support & Resistance (Swing High / Low over last 40 candles, excluding current)
  const srWindow = candles.slice(Math.max(0, candles.length - 41), Math.max(1, candles.length - 1));
  let resistance = lastCandle.high;
  let support = lastCandle.low;
  if (srWindow.length > 0) {
    resistance = Math.max(...srWindow.map((c) => c.high));
    support = Math.min(...srWindow.map((c) => c.low));
  }
  const distToResistancePct = lastPrice > 0 ? (resistance - lastPrice) / lastPrice : 1;
  const distToSupportPct = lastPrice > 0 ? (lastPrice - support) / lastPrice : 1;

  const rsi = calcRSI(closes, 14);
  const macdObj = calcMACD(closes);
  const bb = calcBollinger(closes, 20, 2);
  const volRatio = calcVolumeRatio(volumes, 20);
  const atr = calcATR(candles, 14);
  const atrPct = lastPrice > 0 ? atr / lastPrice : 0;

  // Rolling ATR ratio vs 50-bar baseline (detects HIGHVOL spikes > 1.85x normal volatility)
  let atrRatio = 1.0;
  if (candles.length >= 30) {
    const startIdx = Math.max(14, candles.length - 50);
    let sumTrPct = 0;
    let countTr = 0;
    for (let i = startIdx; i < candles.length; i++) {
      const c = candles[i];
      const prevClose = candles[i - 1].close;
      const tr = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
      if (c.close > 0) {
        sumTrPct += tr / c.close;
        countTr++;
      }
    }
    const meanAtrPct = countTr > 0 ? sumTrPct / countTr : atrPct;
    atrRatio = meanAtrPct > 0 ? atrPct / meanAtrPct : 1.0;
  }
  const isHighVol = atrRatio > 1.85;
  const adxObj = calcADX(candles, 14);
  const vwap = calcVWAP(candles, 60);
  const vwapDiffPct = vwap > 0 ? (lastPrice - vwap) / vwap : 0;
  const vwapSignal = Math.max(-1, Math.min(1, vwapDiffPct * 200));

  // Normalized signals in [-1, 1]
  const emaDiffPct = ema21 > 0 ? (ema9 - ema21) / ema21 : 0;
  const emaSignal = Math.max(-1, Math.min(1, emaDiffPct * 250));

  // Smart RSI: deadzone [38..62] = 0 so RSI never fights trend-following EMA during normal momentum
  let rsiSignal = 0;
  if (rsi < 38) rsiSignal = Math.min(1, (38 - rsi) / 18);
  else if (rsi > 62) rsiSignal = -Math.min(1, (rsi - 62) / 18);

  const macdNorm = lastPrice > 0 ? (macdObj.histogram / lastPrice) * 1500 : 0;
  const macdSignal = Math.max(-1, Math.min(1, macdNorm));

  // Smart Bollinger: deadzone [0.25..0.75] = 0 to avoid fighting trends in the middle band
  let bbSignal = 0;
  if (bb.percentB < 0.25) bbSignal = Math.min(1, (0.25 - bb.percentB) * 3.5);
  else if (bb.percentB > 0.75) bbSignal = -Math.min(1, (bb.percentB - 0.75) * 3.5);

  const trendDir = emaSignal + macdSignal >= 0 ? 1 : -1;
  const volStrength = Math.max(0, Math.min(1, (volRatio - 0.8) / 1.5));
  const volSignal = volStrength * trendDir;

  // Count EMA 9/21 crossovers over the last 40 candles (chop / sawtooth detector)
  let emaCrosses40 = 0;
  const crossStart = Math.max(1, ema9Arr.length - 40);
  let prevEmaSign = ema9Arr[crossStart - 1] >= ema21Arr[crossStart - 1] ? 1 : -1;
  for (let i = crossStart; i < ema9Arr.length; i++) {
    const curSign = ema9Arr[i] >= ema21Arr[i] ? 1 : -1;
    if (curSign !== prevEmaSign) {
      emaCrosses40++;
      prevEmaSign = curSign;
    }
  }

  // Regime classification: Volatility floor (ATR >= 0.42%) + Anti-Sawtooth (<= 2 EMA crosses in 40 candles)
  // ADX is kept as an informational feature only (removed from regime blocking).
  const adxNorm = Math.max(-1, Math.min(1, (adxObj.adx - 20) / 30));
  const regime = atrPct >= 0.0042 && emaCrosses40 <= 2 ? 'TRENDING' : 'SIDEWAYS';

  // Continuous 8-dim feature vector for MLP Neural Network
  const featureVector = [
    Number(emaSignal.toFixed(4)),
    Number(rsiSignal.toFixed(4)),
    Number(macdSignal.toFixed(4)),
    Number(bbSignal.toFixed(4)),
    Number(volSignal.toFixed(4)),
    Number(adxNorm.toFixed(4)),
    Number(Math.max(-1, Math.min(1, macroTrend)).toFixed(4)),
    Number(Math.max(-1, Math.min(1, orderBookImbalance)).toFixed(4)),
  ];

  // Discretized state for Q-Learning
  const trendBucket = emaDiffPct > 0.0004 ? 'UP' : emaDiffPct < -0.0004 ? 'DOWN' : 'FLAT';
  const rsiBucket = rsi < 35 ? 'OVERSOLD' : rsi > 65 ? 'OVERBOUGHT' : 'NEUTRAL';
  const momBucket = macdObj.histogram > 0 ? 'POS' : 'NEG';
  const regimeBucket = regime === 'TRENDING' ? 'TREND' : 'CHOP';

  const stateKey = `${trendBucket}_${rsiBucket}_${momBucket}_${regimeBucket}`;

  return {
    price: lastPrice,
    open: lastCandle.open,
    high: lastCandle.high,
    low: lastCandle.low,
    isBullCandle,
    isBearCandle,
    bodyRatio,
    upperWickRatio,
    lowerWickRatio,
    resistance,
    support,
    distToResistancePct,
    distToSupportPct,
    btcMomentum,
    ema9,
    ema21,
    ema50,
    rsi,
    macd: macdObj.macd,
    macdSignalLine: macdObj.signal,
    macdHistogram: macdObj.histogram,
    bbUpper: bb.upper,
    bbMiddle: bb.middle,
    bbLower: bb.lower,
    percentB: bb.percentB,
    volRatio,
    atr,
    atrPct,
    atrRatio,
    isHighVol,
    emaCrosses40,
    adx: adxObj.adx,
    vwap,
    vwapSignal,
    regime,
    macroTrend,
    trend4h,
    orderBookImbalance,
    featureVector,
    stateKey,
    signals: {
      ema: emaSignal,
      rsi: rsiSignal,
      macd: macdSignal,
      bollinger: bbSignal,
      volume: volSignal,
      macro: Math.max(-1, Math.min(1, macroTrend)),
      orderbook: Math.max(-1, Math.min(1, orderBookImbalance)),
      vwap: vwapSignal,
    },
  };
}
