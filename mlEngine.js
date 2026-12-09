/**
 * FreqAI / Qlib-inspired Gradient Boosted Decision Trees (GBDT) Engine in pure Node.js.
 * - Downloads 10,000+ real historical candles from Binance (paginated) to Drive D:
 * - Labels samples using Triple-Barrier Method (TP before SL within N bars)
 * - Trains 40-tree GBDT ensembles for LONG and SHORT with 70/30 Blind Out-of-Sample validation
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractMarketFeatures, calcEMASeries } from './src/engine/indicators.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const MODEL_FILE = path.join(DATA_DIR, 'gbdt_model.json');

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function sigmoid(x) {
  const c = Math.max(-15, Math.min(15, x));
  return 1 / (1 + Math.exp(-c));
}

/**
 * Fetches paginated historical klines from Binance (up to count candles).
 */
export async function fetchPaginatedKlines(symbol = 'ETHUSDT', interval = '15m', count = 3000) {
  let all = [];
  let endTime = Date.now();

  while (all.length < count) {
    const limit = Math.min(1000, count - all.length);
    const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}&endTime=${endTime}`;
    const res = await fetch(url);
    if (!res.ok) break;
    const raw = await res.json();
    if (!Array.isArray(raw) || raw.length === 0) break;

    const batch = raw.map((k) => ({
      time: k[0],
      timeLabel: new Date(k[0]).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
    }));

    all = [...batch, ...all];
    endTime = batch[0].time - 1;
    if (raw.length < limit) break;
  }

  return all;
}

/**
 * Extracts 12 quantitative alpha features from a candle window.
 */
export function buildAlphaVector(features) {
  if (!features) return null;
  const p = features.price || 1;
  return [
    (features.ema9 - features.ema21) / p * 100,
    (features.ema21 - features.ema50) / p * 100,
    (features.rsi - 50) / 50,
    features.signals.macd,
    features.percentB - 0.5,
    Math.min(3, features.volRatio) - 1,
    features.atrPct * 100,
    (features.adx - 20) / 30,
    features.signals.vwap,
    features.macroTrend,
    features.upperWickRatio || 0,
    features.lowerWickRatio || 0,
  ];
}

/**
 * Fits a single shallow regression tree (depth 2, 4 leaves) on residuals for GBDT.
 */
function fitTree(X, residuals, depth = 0, maxDepth = 2) {
  const n = X.length;
  if (n < 20 || depth >= maxDepth) {
    const mean = residuals.reduce((a, b) => a + b, 0) / (n || 1);
    return { leaf: true, value: Number(mean.toFixed(5)) };
  }

  const numFeatures = X[0].length;
  let bestGain = 1e-6;
  let bestFeat = -1;
  let bestThresh = 0;
  let bestLeftIdx = null;
  let bestRightIdx = null;

  const totalSum = residuals.reduce((a, b) => a + b, 0);
  const parentScore = (totalSum * totalSum) / n;

  for (let f = 0; f < numFeatures; f++) {
    // Sample 7 quantile-like thresholds for speed
    const vals = X.map((row) => row[f]).sort((a, b) => a - b);
    for (let q = 1; q <= 7; q++) {
      const thresh = vals[Math.floor((q / 8) * n)];
      let lSum = 0;
      let lCount = 0;
      for (let i = 0; i < n; i++) {
        if (X[i][f] <= thresh) {
          lSum += residuals[i];
          lCount++;
        }
      }
      const rCount = n - lCount;
      if (lCount < 10 || rCount < 10) continue;
      const rSum = totalSum - lSum;
      const gain = (lSum * lSum) / lCount + (rSum * rSum) / rCount - parentScore;
      if (gain > bestGain) {
        bestGain = gain;
        bestFeat = f;
        bestThresh = thresh;
      }
    }
  }

  if (bestFeat === -1) {
    return { leaf: true, value: Number((totalSum / n).toFixed(5)) };
  }

  const leftX = [];
  const leftR = [];
  const rightX = [];
  const rightR = [];
  for (let i = 0; i < n; i++) {
    if (X[i][bestFeat] <= bestThresh) {
      leftX.push(X[i]);
      leftR.push(residuals[i]);
    } else {
      rightX.push(X[i]);
      rightR.push(residuals[i]);
    }
  }

  return {
    leaf: false,
    feature: bestFeat,
    threshold: Number(bestThresh.toFixed(5)),
    left: fitTree(leftX, leftR, depth + 1, maxDepth),
    right: fitTree(rightX, rightR, depth + 1, maxDepth),
  };
}

function predictTree(tree, x) {
  let node = tree;
  while (!node.leaf) {
    node = x[node.feature] <= node.threshold ? node.left : node.right;
  }
  return node.value;
}

function trainGBDT(X, y, numTrees = 35, lr = 0.12) {
  const n = X.length;
  const posRate = y.reduce((a, b) => a + b, 0) / (n || 1);
  const clampedP = Math.max(0.05, Math.min(0.95, posRate));
  const baseLogOdds = Math.log(clampedP / (1 - clampedP));
  const preds = new Array(n).fill(baseLogOdds);
  const trees = [];

  for (let t = 0; t < numTrees; t++) {
    const residuals = new Array(n);
    for (let i = 0; i < n; i++) {
      residuals[i] = y[i] - sigmoid(preds[i]);
    }
    const tree = fitTree(X, residuals, 0, 2);
    trees.push(tree);
    for (let i = 0; i < n; i++) {
      preds[i] += lr * predictTree(tree, X[i]);
    }
  }

  return { baseLogOdds: Number(baseLogOdds.toFixed(5)), lr, trees };
}

export function predictGBDT(model, x) {
  if (!model || !model.trees || !x) return 0.5;
  let logOdds = model.baseLogOdds || 0;
  for (const tree of model.trees) {
    logOdds += (model.lr || 0.12) * predictTree(tree, x);
  }
  return sigmoid(logOdds);
}

/**
 * Trains GBDT LONG & SHORT models on 10,000+ real Binance candles across ETH, SOL, BNB, BTC.
 */
export async function trainLargeGBDTModel() {
  ensureDir();
  const symbols = ['ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'BTCUSDT'];
  const perSymbol = 2600; // 4 * 2600 = 10,400 real 15m candles (~27 days x 4 pairs)

  const X_train = [];
  const yLong_train = [];
  const yShort_train = [];
  const X_blind = [];
  const yLong_blind = [];
  const yShort_blind = [];
  let totalCandles = 0;

  for (const sym of symbols) {
    const candles = await fetchPaginatedKlines(sym, '15m', perSymbol);
    totalCandles += candles.length;
    if (candles.length < 150) continue;

    const closes = candles.map((c) => c.close);
    const ema50 = calcEMASeries(closes, 35);
    const ema100 = calcEMASeries(closes, 80);
    const splitIdx = Math.floor(candles.length * 0.72);

    // Stride by 2 candles to reduce autocorrelation
    for (let i = 85; i < candles.length - 18; i += 2) {
      const win = candles.slice(i - 60, i + 1);
      const macroDiff = ema100[i] > 0 ? (ema50[i] - ema100[i]) / ema100[i] : 0;
      const f = extractMarketFeatures(win, { macroTrend: Math.max(-1, Math.min(1, macroDiff * 200)) });
      if (!f) continue;

      const vec = buildAlphaVector(f);
      const entry = candles[i].close;
      const atr = Math.max(0.003, f.atrPct);
      const tp = Math.max(0.006, atr * 2.2);
      const sl = Math.max(0.004, atr * 1.5);

      // Triple-Barrier Labeling over next 16 bars (4 hours on 15m)
      let longWin = 0;
      let shortWin = 0;
      for (let j = i + 1; j <= i + 16; j++) {
        const hi = candles[j].high;
        const lo = candles[j].low;
        if ((lo - entry) / entry <= -sl) { longWin = 0; break; }
        if ((hi - entry) / entry >= tp) { longWin = 1; break; }
      }
      for (let j = i + 1; j <= i + 16; j++) {
        const hi = candles[j].high;
        const lo = candles[j].low;
        if ((entry - hi) / entry <= -sl) { shortWin = 0; break; }
        if ((entry - lo) / entry >= tp) { shortWin = 1; break; }
      }

      if (i < splitIdx) {
        X_train.push(vec);
        yLong_train.push(longWin);
        yShort_train.push(shortWin);
      } else {
        X_blind.push(vec);
        yLong_blind.push(longWin);
        yShort_blind.push(shortWin);
      }
    }
  }

  const longModel = trainGBDT(X_train, yLong_train, 35, 0.12);
  const shortModel = trainGBDT(X_train, yShort_train, 35, 0.12);

  // Evaluate high-confidence predictions (prob >= 0.52) on Blind 28% Out-of-Sample set
  let blindHits = 0;
  let blindTotal = 0;
  for (let i = 0; i < X_blind.length; i++) {
    const pL = predictGBDT(longModel, X_blind[i]);
    const pS = predictGBDT(shortModel, X_blind[i]);
    if (pL >= 0.52 && pL > pS) {
      blindTotal++;
      if (yLong_blind[i] === 1) blindHits++;
    } else if (pS >= 0.52 && pS > pL) {
      blindTotal++;
      if (yShort_blind[i] === 1) blindHits++;
    }
  }

  const blindPrecision = blindTotal > 0 ? Number(((blindHits / blindTotal) * 100).toFixed(1)) : 0;

  const artifact = {
    version: 1,
    trainedAt: new Date().toISOString(),
    totalCandles,
    trainSamples: X_train.length,
    blindSamples: X_blind.length,
    blindHighConfTrades: blindTotal,
    blindPrecisionPct: blindPrecision,
    longModel,
    shortModel,
  };

  fs.writeFileSync(MODEL_FILE, JSON.stringify(artifact), 'utf-8');
  return artifact;
}

export function loadGBDTModel() {
  try {
    if (!fs.existsSync(MODEL_FILE)) return null;
    return JSON.parse(fs.readFileSync(MODEL_FILE, 'utf-8'));
  } catch {
    return null;
  }
}
