/**
 * IA v2.0 Hybrid Engine:
 * - MLP Neural Network (8 -> 12 -> 3) with Backpropagation & Experience Replay
 * - Q-Table tabular memory
 * - Adaptive Indicator Weights (EMA, RSI, MACD, Bollinger, Volume, Macro 15m, Order Book)
 * - Market Regime Filter (ADX) & Anti-Tilt Loss Streak Protection
 */
import { createNeuralNet, forwardMLP, recordAndReplay } from './neuralNet.js';

const BRAIN_STORAGE_KEY = 'alphabot_rl_brain_v3';

export const DEFAULT_WEIGHTS = {
  ema: 0.22,
  rsi: 0.16,
  macd: 0.18,
  bollinger: 0.10,
  volume: 0.06,
  macro: 0.16,
  orderbook: 0.12,
};

export function createInitialBrain() {
  return {
    version: 3,
    qTable: {},
    weights: { ...DEFAULT_WEIGHTS },
    neuralNet: createNeuralNet(),
    epsilon: 0.22,
    learningRate: 0.18,
    discountFactor: 0.88,
    totalTrades: 0,
    wins: 0,
    losses: 0,
    lossStreak: 0,
    bestWinStreak: 0,
    currentWinStreak: 0,
    totalNetPnlPct: 0,
    generation: 1,
    lessonsLearned: [],
  };
}

export function loadBrain() {
  try {
    const raw = localStorage.getItem(BRAIN_STORAGE_KEY);
    if (!raw) return createInitialBrain();
    const parsed = JSON.parse(raw);
    const fresh = createInitialBrain();
    return {
      ...fresh,
      ...parsed,
      weights: { ...DEFAULT_WEIGHTS, ...(parsed.weights || {}) },
      neuralNet: parsed.neuralNet && parsed.neuralNet.w1 ? parsed.neuralNet : fresh.neuralNet,
    };
  } catch {
    return createInitialBrain();
  }
}

export function saveBrain(brain) {
  try {
    // Keep browser localStorage compact (full archive is persisted on Drive D: via /api/memory/save)
    const compact = {
      ...brain,
      neuralNet: brain.neuralNet
        ? {
            ...brain.neuralNet,
            replayBuffer: (brain.neuralNet.replayBuffer || []).slice(-300),
          }
        : undefined,
    };
    localStorage.setItem(BRAIN_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // ignore storage quota errors
  }
}

export function resetBrainStorage() {
  const fresh = createInitialBrain();
  saveBrain(fresh);
  return fresh;
}

export function exportBrainJSON(brain) {
  return JSON.stringify(brain, null, 2);
}

export function importBrainJSON(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || !parsed.weights || !parsed.qTable) {
    throw new Error('Arquivo de cérebro inválido.');
  }
  const merged = {
    ...createInitialBrain(),
    ...parsed,
    weights: { ...DEFAULT_WEIGHTS, ...parsed.weights },
    neuralNet: parsed.neuralNet && parsed.neuralNet.w1 ? parsed.neuralNet : createNeuralNet(),
  };
  saveBrain(merged);
  return merged;
}

function normalizeWeights(weights) {
  const keys = Object.keys(DEFAULT_WEIGHTS);
  const clamped = {};
  let sum = 0;
  for (const k of keys) {
    clamped[k] = Math.max(0.03, Math.min(0.45, weights[k] ?? DEFAULT_WEIGHTS[k]));
    sum += clamped[k];
  }
  for (const k of keys) {
    clamped[k] = Number((clamped[k] / sum).toFixed(4));
  }
  return clamped;
}

/**
 * Ensemble decision combining MLP Neural Net + Q-Table + Weighted Signals + Regime Filter + Anti-Tilt.
 */
export function decideAction(brain, features, openPosition = null, options = {}) {
  const { allowExploration = true, regimeFilter = true, dna = null } = options;
  const g = {
    minAtrPct: dna?.minAtrPct ?? 0.0042,
    maxAtrRatio: dna?.maxAtrRatio ?? 1.85,
    maxEmaCrosses40: dna?.maxEmaCrosses40 ?? 2,
    rsiLongMin: dna?.rsiLongMin ?? 50,
    rsiLongMax: dna?.rsiLongMax ?? 68,
    rsiShortMin: dna?.rsiShortMin ?? 32,
    rsiShortMax: dna?.rsiShortMax ?? 52,
    macroMin: dna?.macroMin ?? 0.04,
    volBreakoutMult: dna?.volBreakoutMult ?? 1.4,
    enableTrend: dna?.enableTrend ?? true,
    enableVwap: dna?.enableVwap ?? true,
    enableBreakout: dna?.enableBreakout ?? true,
  };

  if (!features) {
    return {
      action: 'HOLD',
      confidence: 0,
      sizeMultiplier: 1,
      reason: 'Aguardando velas suficientes...',
      stateKey: 'INIT',
      weightedScore: 0,
      mlpScores: { BUY: 0, SELL: 0, HOLD: 0 },
    };
  }

  const { signals, stateKey, featureVector, regime, adx } = features;
  const w = brain.weights;

  // 1. Weighted Technical + Macro + Order Book score in [-1, 1]
  const weightedScore =
    (signals.ema || 0) * w.ema +
    (signals.rsi || 0) * w.rsi +
    (signals.macd || 0) * w.macd +
    (signals.bollinger || 0) * w.bollinger +
    (signals.volume || 0) * w.volume +
    (signals.macro || 0) * w.macro +
    (signals.orderbook || 0) * w.orderbook;

  // 2. Q-Table lookup
  const qEntry = brain.qTable[stateKey] || { BUY: 0, SELL: 0, HOLD: 0 };

  // 3. MLP Neural Network forward pass
  const mlpOut = brain.neuralNet ? forwardMLP(brain.neuralNet, featureVector).output : [0, 0, 0];
  const mlpScores = { BUY: mlpOut[0], SELL: mlpOut[1], HOLD: mlpOut[2] };

  // 4. Ensemble score (MLP + Q-Table + Weighted Signals)
  const buyScore = mlpScores.BUY * 0.45 + qEntry.BUY * 0.35 + Math.max(0, weightedScore) * 1.4;
  const sellScore = mlpScores.SELL * 0.45 + qEntry.SELL * 0.35 + Math.max(0, -weightedScore) * 1.4;
  const holdScore = mlpScores.HOLD * 0.45 + qEntry.HOLD * 0.35 + (1 - Math.abs(weightedScore)) * 0.32;

  // Anti-Tilt: require stronger conviction after consecutive losses
  const antiTiltActive = (brain.lossStreak || 0) >= 3;

  let action = 'HOLD';
  let setupName = '';
  let isExploration = false;
  let blockedByRegime = false;
  let blockedByAI = false;
  let precisionBlockReason = '';

  if (openPosition) {
    // IA v4.1: Do NOT exit prematurely on candle noise — let Partial TP / ATR TP / Break-Even / Stop Loss manage the trade!
    action = 'HOLD';
  } else if (regimeFilter && (features.atrPct || 0) < g.minAtrPct) {
    blockedByRegime = true;
    precisionBlockReason = `Filtro Regime ATR (${((features.atrPct || 0) * 100).toFixed(2)}% < ${(g.minAtrPct * 100).toFixed(2)}%): volatilidade comprimida.`;
    action = 'HOLD';
  } else if (regimeFilter && (features.atrRatio || 0) > g.maxAtrRatio) {
    blockedByRegime = true;
    precisionBlockReason = `Filtro Alta Volatilidade (ATR ${(features.atrRatio || 0).toFixed(2)}x > ${g.maxAtrRatio.toFixed(2)}x): mercado instável.`;
    action = 'HOLD';
  } else if (regimeFilter && (features.emaCrosses40 ?? 0) > g.maxEmaCrosses40) {
    blockedByRegime = true;
    precisionBlockReason = `Filtro Anti-Serrote (${features.emaCrosses40} cruzamentos EMA/40v > ${g.maxEmaCrosses40}): mercado lateral em chop.`;
    action = 'HOLD';
  } else {
    // 3 Institutional Setups dynamically controlled by Evolved Champion DNA (IA v5.2 — Regime by ATR + Anti-Sawtooth, no ADX block)
    const trendAlignedLong = features.ema9 > features.ema21 && features.ema21 > features.ema50 && features.macroTrend >= g.macroMin;
    const trendAlignedShort = features.ema9 < features.ema21 && features.ema21 < features.ema50 && features.macroTrend <= -g.macroMin * 0.5;

    const pureTrendLong = g.enableTrend && trendAlignedLong && features.isBullCandle && features.rsi >= g.rsiLongMin && features.rsi <= g.rsiLongMax;
    const pureTrendShort = g.enableTrend && trendAlignedShort && features.isBearCandle && features.rsi <= g.rsiShortMax && features.rsi >= g.rsiShortMin;

    const vwapLong = g.enableVwap && features.macroTrend >= g.macroMin && features.low <= features.vwap && features.price > features.vwap && features.isBullCandle && features.macdHistogram > 0;
    const vwapShort = g.enableVwap && features.macroTrend <= -g.macroMin * 0.5 && features.high >= features.vwap && features.price < features.vwap && features.isBearCandle && features.macdHistogram < 0;

    const breakoutLong = g.enableBreakout && trendAlignedLong && features.percentB > 0.85 && features.volRatio > g.volBreakoutMult;
    const breakoutShort = g.enableBreakout && trendAlignedShort && features.percentB < 0.15 && features.volRatio > g.volBreakoutMult;

    let candidate = 'HOLD';
    if (vwapLong) { candidate = 'BUY'; setupName = 'VWAP+Macro'; }
    else if (vwapShort) { candidate = 'SELL'; setupName = 'VWAP+Macro'; }
    else if (pureTrendLong) { candidate = 'BUY'; setupName = 'Tendência EMA'; }
    else if (pureTrendShort) { candidate = 'SELL'; setupName = 'Tendência EMA'; }
    else if (breakoutLong) { candidate = 'BUY'; setupName = 'Rompimento Vol'; }
    else if (breakoutShort) { candidate = 'SELL'; setupName = 'Rompimento Vol'; }

    // IA v4.1 Surgical Precision Gates: 4h Macro Alignment, Wick Rejection, Support/Resistance Barrier, BTC Leader
    if (candidate === 'BUY') {
      if ((features.trend4h || 0) < 0) {
        precisionBlockReason = 'Filtro Macro 4h: tendência macro 4h em baixa — compra contra-tendência bloqueada.';
        candidate = 'HOLD';
      } else if ((features.upperWickRatio || 0) > 0.45) {
        precisionBlockReason = 'Filtro Pavio: rejeição vendedora no topo da vela (>45%).';
        candidate = 'HOLD';
      } else if ((features.distToResistancePct ?? 1) >= 0 && (features.distToResistancePct ?? 1) < 0.0020 && features.volRatio < 1.5) {
        precisionBlockReason = 'Filtro Resistência: preço colado no topo recente sem volume de rompimento.';
        candidate = 'HOLD';
      } else if ((features.btcMomentum || 0) < -0.0025) {
        precisionBlockReason = `Filtro Líder BTC: Bitcoin em queda (${(features.btcMomentum * 100).toFixed(2)}%) — compra bloqueada.`;
        candidate = 'HOLD';
      }
    } else if (candidate === 'SELL') {
      if ((features.trend4h || 0) > 0) {
        precisionBlockReason = 'Filtro Macro 4h: tendência macro 4h em alta — venda contra-tendência bloqueada.';
        candidate = 'HOLD';
      } else if ((features.lowerWickRatio || 0) > 0.45) {
        precisionBlockReason = 'Filtro Pavio: rejeição compradora no fundo da vela (>45%).';
        candidate = 'HOLD';
      } else if ((features.distToSupportPct ?? 1) >= 0 && (features.distToSupportPct ?? 1) < 0.0020 && features.volRatio < 1.5) {
        precisionBlockReason = 'Filtro Suporte: preço colado no fundo recente sem volume de rompimento.';
        candidate = 'HOLD';
      } else if ((features.btcMomentum || 0) > 0.0025) {
        precisionBlockReason = `Filtro Líder BTC: Bitcoin em alta (${(features.btcMomentum * 100).toFixed(2)}%) — venda bloqueada.`;
        candidate = 'HOLD';
      }
    }

    if (candidate === 'HOLD') {
      if (!precisionBlockReason && regimeFilter && regime === 'SIDEWAYS') blockedByRegime = true;
      action = 'HOLD';
    } else if (dna) {
      // When a validated DNA is active, preserve 100% live-vs-backtest parity (legacy Q-Table does not veto DNA signals)
      action = candidate;
    } else {
      // Strict Q-Table + MLP Veto (legacy fallback when no DNA is loaded)
      const qVal = candidate === 'BUY' ? qEntry.BUY : qEntry.SELL;
      const aiScore = candidate === 'BUY'
        ? (mlpScores.BUY * 0.5 + qEntry.BUY * 0.5)
        : (mlpScores.SELL * 0.5 + qEntry.SELL * 0.5);

      const vetoThreshold = antiTiltActive ? 0.0 : -0.10;
      if ((qVal < -0.10 || aiScore < vetoThreshold) && !(allowExploration && Math.random() < brain.epsilon * 0.25)) {
        action = 'HOLD';
        blockedByAI = true;
      } else {
        action = candidate;
      }
    }
  }

  const maxScore = Math.max(buyScore, sellScore, holdScore, 0.01);

  // IA v3.2: Forecast Direction & Estimated Win Probability (%) + Conviction Sizing (1x / 1.5x / 2x Sniper)
  const dirBonus =
    action === 'BUY'
      ? (features.macroTrend > 0.15 ? 8 : 0) + (features.orderBookImbalance > 0.1 ? 6 : 0) + (qEntry.BUY > 0.2 ? 8 : 0) + (mlpScores.BUY > 0.2 ? 6 : 0)
      : action === 'SELL'
        ? (features.macroTrend < -0.15 ? 8 : 0) + (features.orderBookImbalance < -0.1 ? 6 : 0) + (qEntry.SELL > 0.2 ? 8 : 0) + (mlpScores.SELL > 0.2 ? 6 : 0)
        : 0;

  const rawConf = action !== 'HOLD'
    ? Math.min(96, Math.max(60, Math.round(62 + Math.abs(weightedScore) * 24 + dirBonus)))
    : Math.min(58, Math.max(15, Math.round(Math.abs(weightedScore) * 55)));

  // Conviction Tier Position Sizing (capped safely — never bets 100% of account on a single trade)
  let sizeMultiplier = 1.0;
  let convictionTier = 'NORMAL';
  if (action !== 'HOLD') {
    if (rawConf >= 87 && !antiTiltActive) {
      sizeMultiplier = 2.0; // SNIPER 2x (max 50% of account with ATR Stop Loss)
      convictionTier = 'SNIPER 2.0x';
    } else if (rawConf >= 76 && !antiTiltActive) {
      sizeMultiplier = 1.5;
      convictionTier = 'ALTA 1.5x';
    } else {
      sizeMultiplier = 1.0;
      convictionTier = 'NORMAL 1.0x';
    }
  }
  if (antiTiltActive) {
    sizeMultiplier = Math.min(sizeMultiplier, 0.5);
    convictionTier = 'DEFENSIVA 0.5x';
  }

  // Short-term Price Forecast (expected move direction & ATR target)
  const forecastDir = weightedScore > 0.08 ? 'ALTA' : weightedScore < -0.08 ? 'BAIXA' : 'LATERAL';
  const expectedMovePct = Number((Math.max(0.003, features.atrPct || 0.003) * 1.8 * 100).toFixed(2));
  const forecast = {
    direction: forecastDir,
    expectedMovePct,
    probability: rawConf,
    convictionTier,
  };

  const stateLabel = stateKey.replace(/_/g, ' · ');
  const reason = openPosition
    ? `Posição ${openPosition.side}${openPosition.symbol ? ` em ${openPosition.symbol}` : ''} protegida por Realização Parcial 50% + ATR TP + Break-Even.`
    : precisionBlockReason
      ? `🛡️ ${precisionBlockReason}`
      : blockedByAI
      ? `Veto Neural IA v3.2: bloqueou ${setupName} no estado [${stateLabel}] por histórico negativo.`
      : blockedByRegime
        ? `Filtro Regime (ATR ${((features.atrPct || 0) * 100).toFixed(2)}% | Serrote ${features.emaCrosses40 ?? 0} cruz./40v): aguardando tendência limpa.`
        : action === 'BUY'
          ? `[${convictionTier}] Setup ${setupName} COMPRA (Prob ${rawConf}% | Alvo +${expectedMovePct}% | ADX=${adx.toFixed(0)})`
          : action === 'SELL'
            ? `[${convictionTier}] Setup ${setupName} VENDA (Prob ${rawConf}% | Alvo -${expectedMovePct}% | ADX=${adx.toFixed(0)})`
            : `Previsão: ${forecastDir} (~${expectedMovePct}%) | Escaneando setups institucionais [${stateLabel}]`;

  return {
    action,
    confidence: rawConf,
    sizeMultiplier,
    convictionTier,
    forecast,
    antiTiltActive,
    weightedScore,
    stateKey,
    qValues: qEntry,
    mlpScores,
    isExploration,
    blockedByRegime,
    reason,
  };
}

/**
 * Updates Q-Table, runs MLP Backpropagation + Experience Replay, and adapts indicator weights.
 */
export function learnFromTrade(brain, closedTrade, nextFeatures) {
  const { entryStateKey, entryVector, side, pnlPct, entrySignals, exitReason } = closedTrade;
  const entryAction = side === 'LONG' ? 'BUY' : 'SELL';
  const actionIdx = side === 'LONG' ? 0 : 1;
  const nextStateKey = nextFeatures ? nextFeatures.stateKey : entryStateKey;
  const nextVector = nextFeatures ? nextFeatures.featureVector : null;

  // Risk-averse reward: profit gets +200x, loss gets -225x
  const reward = pnlPct >= 0 ? pnlPct * 200 : pnlPct * 225;

  // 1. Q-Table Bellman TD update
  const qTable = { ...brain.qTable };
  const currentQ = { ...(qTable[entryStateKey] || { BUY: 0, SELL: 0, HOLD: 0 }) };
  const nextQ = qTable[nextStateKey] || { BUY: 0, SELL: 0, HOLD: 0 };
  const maxNextQ = Math.max(nextQ.BUY, nextQ.SELL, nextQ.HOLD);

  const oldQ = currentQ[entryAction];
  const updatedQ = oldQ + brain.learningRate * (reward + brain.discountFactor * maxNextQ - oldQ);
  currentQ[entryAction] = Number(updatedQ.toFixed(4));
  qTable[entryStateKey] = currentQ;

  // 2. MLP Neural Network Backpropagation + Experience Replay
  const updatedNet = recordAndReplay(
    brain.neuralNet || createNeuralNet(),
    entryVector
      ? {
          input: entryVector,
          actionIdx,
          reward: Math.max(-2.5, Math.min(2.5, reward)),
          nextInput: nextVector,
        }
      : null,
    brain.discountFactor,
    0.025
  );

  // 3. Adaptive Indicator Weights
  const dir = side === 'LONG' ? 1 : -1;
  const newWeights = { ...brain.weights };
  const weightDeltas = {};

  if (entrySignals) {
    for (const key of Object.keys(DEFAULT_WEIGHTS)) {
      const sig = entrySignals[key] || 0;
      const aligned = sig * dir;
      if (aligned > 0.05) {
        const delta = (pnlPct >= 0 ? 1 : -1) * brain.learningRate * 0.07 * Math.min(1, aligned);
        newWeights[key] = (newWeights[key] ?? DEFAULT_WEIGHTS[key]) + delta;
        weightDeltas[key] = delta;
      }
    }
  }

  const normalizedWeights = normalizeWeights(newWeights);
  const isWin = pnlPct > 0;
  const totalTrades = brain.totalTrades + 1;
  const wins = brain.wins + (isWin ? 1 : 0);
  const losses = brain.losses + (isWin ? 0 : 1);
  const lossStreak = isWin ? 0 : (brain.lossStreak || 0) + 1;
  const currentWinStreak = isWin ? (brain.currentWinStreak || 0) + 1 : 0;
  const bestWinStreak = Math.max(brain.bestWinStreak || 0, currentWinStreak);
  const nextEpsilon = Math.max(0.04, Number((brain.epsilon * 0.985).toFixed(4)));

  let topIndicator = 'ema';
  let maxAbsDelta = -1;
  for (const [k, d] of Object.entries(weightDeltas)) {
    if (Math.abs(d) > maxAbsDelta) {
      maxAbsDelta = Math.abs(d);
      topIndicator = k;
    }
  }

  const outcomeLabel = isWin ? `GAIN +${(pnlPct * 100).toFixed(2)}%` : `LOSS ${(pnlPct * 100).toFixed(2)}%`;
  const lesson = `${side} (${exitReason}) → ${outcomeLabel} | MLP Loss=${updatedNet.lastLoss.toFixed(3)} (Replay=${updatedNet.replayBuffer.length}) | Peso ${topIndicator.toUpperCase()}→${(normalizedWeights[topIndicator] * 100).toFixed(1)}%`;

  const lessonsLearned = [
    {
      id: Date.now() + Math.random(),
      time: new Date().toLocaleTimeString('pt-BR'),
      stateKey: entryStateKey,
      outcome: isWin ? 'WIN' : 'LOSS',
      text: lesson,
    },
    ...(brain.lessonsLearned || []).slice(0, 39),
  ];

  const updatedBrain = {
    ...brain,
    qTable,
    weights: normalizedWeights,
    neuralNet: updatedNet,
    epsilon: nextEpsilon,
    totalTrades,
    wins,
    losses,
    lossStreak,
    currentWinStreak,
    bestWinStreak,
    totalNetPnlPct: brain.totalNetPnlPct + pnlPct,
    generation: brain.generation + 1,
    lessonsLearned,
  };

  saveBrain(updatedBrain);
  return updatedBrain;
}
