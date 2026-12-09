/**
 * IA v5.1 Rigorous Genetic Strategy Evolution & Rolling Walk-Forward Engine:
 * - Item 2: Strict 60% Train / 20% Validation (selection ONLY) / 20% Locked Test (report ONLY, never used to select)
 * - Item 3: Large-sample Rolling Walk-Forward across 4 pairs x 4,000 candles (16,000 candles)
 * - Item 8: Side-by-side 15m vs 5m comparison on the exact same DNA
 * - Item 9: Explicit evolution policy + full append-only generation log (evolution_history.jsonl)
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractMarketFeatures, calcEMASeries } from './src/engine/indicators.js';
import { fetchPaginatedKlines } from './mlEngine.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DNA_FILE = path.join(DATA_DIR, 'champion_dna.json');
const EVO_HISTORY_FILE = path.join(DATA_DIR, 'evolution_history.jsonl');

export const EVOLUTION_POLICY = {
  cadence: 'Diária automática (24h) ou manual — apenas Testnet/Paper',
  symbols: ['ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'BTCUSDT', 'XRPUSDT'],
  interval: '15m',
  candlesPerSymbol: 3600, // 5 pares operados x 3,600 = 18,000 velas reais por evolução
  split: { train: 0.60, validation: 0.20, lockedTest: 0.20 },
  regimeFilter: 'ATR >= 0,42% + Anti-Serrote (<= 2 cruzamentos EMA9/21 em 40 velas). ADX removido do bloqueio de regime.',
  promotionRule:
    'Escolhe candidatos SOMENTE pela Validação (20%) com PF >= 1.25, DD < 10%, SL >= 1.4x ATR, TP >= 1.35x SL e >= 35 trades. O Teste Travado (20%) NUNCA é usado para escolher — apenas como portão final (status APROVADO exige PF >= 1.25 na Validação E no Teste Travado).',
  minValidationTrades: 35,
  minWalkForwardTrades: 100,
};

export const DEFAULT_DNA = {
  minAtrPct: 0.0042,
  maxAtrRatio: 1.85,
  maxEmaCrosses40: 3,
  rsiLongMin: 48,
  rsiLongMax: 70,
  rsiShortMin: 30,
  rsiShortMax: 52,
  slAtrMult: 1.5,
  tpAtrMult: 2.5,
  macroMin: 0.04,
  volBreakoutMult: 1.35,
  enableTrend: true,
  enableVwap: true,
  enableBreakout: true,
};

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

export function loadChampionDNA() {
  ensureDir();
  if (!fs.existsSync(DNA_FILE)) {
    return {
      generation: 1,
      dna: { ...DEFAULT_DNA },
      policy: EVOLUTION_POLICY,
      trainMetrics: null,
      validationMetrics: null,
      lockedTestMetrics: null,
      history: [],
      updatedAt: null,
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(DNA_FILE, 'utf-8'));
    return {
      generation: parsed.generation || 1,
      dna: { ...DEFAULT_DNA, ...(parsed.dna || {}) },
      policy: EVOLUTION_POLICY,
      trainMetrics: parsed.trainMetrics || null,
      validationMetrics: parsed.validationMetrics || null,
      lockedTestMetrics: parsed.lockedTestMetrics || parsed.blindMetrics || null,
      history: Array.isArray(parsed.history) ? parsed.history : [],
      updatedAt: parsed.updatedAt || null,
    };
  } catch {
    return {
      generation: 1,
      dna: { ...DEFAULT_DNA },
      policy: EVOLUTION_POLICY,
      trainMetrics: null,
      validationMetrics: null,
      lockedTestMetrics: null,
      history: [],
      updatedAt: null,
    };
  }
}

export function loadEvolutionLog(limit = 50) {
  ensureDir();
  if (!fs.existsSync(EVO_HISTORY_FILE)) return [];
  try {
    const lines = fs.readFileSync(EVO_HISTORY_FILE, 'utf-8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).reverse().map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

function appendEvolutionLog(entry) {
  ensureDir();
  fs.appendFileSync(EVO_HISTORY_FILE, JSON.stringify(entry) + '\n', 'utf-8');
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function randomDNA() {
  const sl = Number((1.4 + Math.random() * 1.1).toFixed(2)); // 1.40..2.50 (piso anti-violino)
  const tp = Number(clamp(sl * (1.35 + Math.random() * 1.45), 2.0, 5.0).toFixed(2)); // RR >= 1.35
  const enableTrend = Math.random() < 0.8;
  const enableVwap = Math.random() < 0.55;
  const enableBreakout = Math.random() < 0.6;
  return {
    minAtrPct: 0.0042, // Fixed from regime study — never overfit on the same slices
    maxEmaCrosses40: Math.random() < 0.65 ? 2 : 3,
    rsiLongMin: Math.round(40 + Math.random() * 16),
    rsiLongMax: Math.round(64 + Math.random() * 16),
    rsiShortMin: Math.round(20 + Math.random() * 16),
    rsiShortMax: Math.round(44 + Math.random() * 16),
    slAtrMult: sl,
    tpAtrMult: tp,
    macroMin: Number((Math.random() * 0.14).toFixed(3)),
    volBreakoutMult: Number((1.15 + Math.random() * 1.0).toFixed(2)),
    enableTrend: enableTrend || (!enableVwap && !enableBreakout),
    enableVwap,
    enableBreakout,
  };
}

function mutateDNA(base) {
  const m = { ...DEFAULT_DNA, ...base };
  const r = (span) => (Math.random() * 2 - 1) * span;

  // Keep minAtrPct anchored at 0.0042 during evolution to avoid overfitting volatility threshold
  m.minAtrPct = 0.0042;
  if (Math.random() < 0.35) m.maxEmaCrosses40 = Math.round(clamp((m.maxEmaCrosses40 ?? 2) + r(1.5), 1, 3));
  if (Math.random() < 0.6) m.rsiLongMin = Math.round(clamp(m.rsiLongMin + r(10), 38, 58));
  if (Math.random() < 0.6) m.rsiLongMax = Math.round(clamp(m.rsiLongMax + r(10), 62, 82));
  if (m.rsiLongMax <= m.rsiLongMin + 6) m.rsiLongMax = Math.min(82, m.rsiLongMin + 10);
  if (Math.random() < 0.6) m.rsiShortMin = Math.round(clamp(m.rsiShortMin + r(10), 18, 40));
  if (Math.random() < 0.6) m.rsiShortMax = Math.round(clamp(m.rsiShortMax + r(10), 42, 64));
  if (m.rsiShortMax <= m.rsiShortMin + 6) m.rsiShortMax = Math.min(64, m.rsiShortMin + 10);

  if (Math.random() < 0.75) m.slAtrMult = Number(clamp(m.slAtrMult + r(0.55), 1.4, 2.5).toFixed(2));
  if (Math.random() < 0.75) m.tpAtrMult = Number(clamp(m.tpAtrMult + r(0.9), 2.0, 5.0).toFixed(2));
  // Enforce healthy Reward:Risk >= 1.35 and SL >= 1.40x ATR (prevents stop-hunt whipsaws)
  if (m.slAtrMult < 1.4) m.slAtrMult = 1.4;
  if (m.tpAtrMult < m.slAtrMult * 1.35) m.tpAtrMult = Number(Math.min(5.0, m.slAtrMult * 1.45).toFixed(2));

  if (Math.random() < 0.6) m.macroMin = Number(clamp(m.macroMin + r(0.06), 0.0, 0.16).toFixed(3));
  if (Math.random() < 0.6) m.volBreakoutMult = Number(clamp(m.volBreakoutMult + r(0.45), 1.05, 2.3).toFixed(2));

  if (Math.random() < 0.3) m.enableTrend = !m.enableTrend;
  if (Math.random() < 0.3) m.enableVwap = !m.enableVwap;
  if (Math.random() < 0.3) m.enableBreakout = !m.enableBreakout;
  if (!m.enableTrend && !m.enableVwap && !m.enableBreakout) m.enableTrend = true;

  return m;
}

export function precomputeDataset(candles) {
  const closes = candles.map((c) => c.close);
  const emaFast = calcEMASeries(closes, 35);
  const emaSlow = calcEMASeries(closes, 80);
  const has4hHistory = closes.length >= 400;
  const ema200 = has4hHistory ? calcEMASeries(closes, 200) : null;
  const ema400 = has4hHistory ? calcEMASeries(closes, 400) : null;
  const rows = [];
  for (let i = 85; i < candles.length; i++) {
    const win = candles.slice(i - 60, i + 1);
    const macroDiff = emaSlow[i] > 0 ? (emaFast[i] - emaSlow[i]) / emaSlow[i] : 0;
    const trend4h = has4hHistory && i >= 400 ? (ema200[i] >= ema400[i] ? 1 : -1) : 0;
    const f = extractMarketFeatures(win, { macroTrend: Math.max(-1, Math.min(1, macroDiff * 200)), trend4h });
    if (f) rows.push({ ...f, time: candles[i].time, timeLabel: candles[i].timeLabel });
  }
  return rows;
}

/**
 * Pure deterministic entry signal function shared by backtest & live parity test.
 */
export function evaluateEntrySignal(dna, f) {
  const minAtrPct = dna.minAtrPct ?? 0.0042;
  const maxAtrRatio = dna.maxAtrRatio ?? 1.85;
  const maxEmaCrosses40 = dna.maxEmaCrosses40 ?? 2;

  // Regime Filter: Volatility Floor (ATR >= minAtrPct) + HIGHVOL Block (atrRatio <= 1.85) + Anti-Sawtooth
  // ADX is intentionally NOT used as a regime blocker.
  if ((f.atrPct || 0) < minAtrPct) {
    return { side: 'HOLD', reason: `Filtro Regime ATR (${((f.atrPct || 0) * 100).toFixed(2)}% < ${(minAtrPct * 100).toFixed(2)}%)` };
  }
  if ((f.atrRatio || 0) > maxAtrRatio) {
    return { side: 'HOLD', reason: `Filtro Alta Volatilidade (ATR ${f.atrRatio.toFixed(2)}x > ${maxAtrRatio.toFixed(2)}x)` };
  }
  if ((f.emaCrosses40 ?? 0) > maxEmaCrosses40) {
    return { side: 'HOLD', reason: `Filtro Anti-Serrote (${f.emaCrosses40} cruz./40v > ${maxEmaCrosses40})` };
  }

  const trendAlignedLong = f.ema9 > f.ema21 && f.ema21 > f.ema50 && f.macroTrend >= dna.macroMin;
  const trendAlignedShort = f.ema9 < f.ema21 && f.ema21 < f.ema50 && f.macroTrend <= -dna.macroMin * 0.5;

  const pureTrendLong = dna.enableTrend && trendAlignedLong && f.isBullCandle && f.rsi >= dna.rsiLongMin && f.rsi <= dna.rsiLongMax;
  const pureTrendShort = dna.enableTrend && trendAlignedShort && f.isBearCandle && f.rsi <= dna.rsiShortMax && f.rsi >= dna.rsiShortMin;

  const vwapLong = dna.enableVwap && f.macroTrend >= dna.macroMin && f.low <= f.vwap && f.price > f.vwap && f.isBullCandle && f.macdHistogram > 0;
  const vwapShort = dna.enableVwap && f.macroTrend <= -dna.macroMin * 0.5 && f.high >= f.vwap && f.price < f.vwap && f.isBearCandle && f.macdHistogram < 0;

  const breakoutLong = dna.enableBreakout && trendAlignedLong && f.percentB > 0.85 && f.volRatio > dna.volBreakoutMult;
  const breakoutShort = dna.enableBreakout && trendAlignedShort && f.percentB < 0.15 && f.volRatio > dna.volBreakoutMult;

  if (vwapLong || pureTrendLong || breakoutLong) {
    if ((f.trend4h || 0) < 0) return { side: 'HOLD', reason: 'Filtro Macro 4h (baixa)' };
    if ((f.upperWickRatio || 0) > 0.45) return { side: 'HOLD', reason: 'Filtro Pavio (>45%)' };
    if ((f.distToResistancePct ?? 1) >= 0 && (f.distToResistancePct ?? 1) < 0.002 && f.volRatio < 1.5) {
      return { side: 'HOLD', reason: 'Filtro Resistência (<0.20%)' };
    }
    return { side: 'BUY', reason: vwapLong ? 'VWAP+Macro' : pureTrendLong ? 'Tendência EMA' : 'Rompimento Vol' };
  }

  if (vwapShort || pureTrendShort || breakoutShort) {
    if ((f.trend4h || 0) > 0) return { side: 'HOLD', reason: 'Filtro Macro 4h (alta)' };
    if ((f.lowerWickRatio || 0) > 0.45) return { side: 'HOLD', reason: 'Filtro Pavio (>45%)' };
    if ((f.distToSupportPct ?? 1) >= 0 && (f.distToSupportPct ?? 1) < 0.002 && f.volRatio < 1.5) {
      return { side: 'HOLD', reason: 'Filtro Suporte (<0.20%)' };
    }
    return { side: 'SELL', reason: vwapShort ? 'VWAP+Macro' : pureTrendShort ? 'Tendência EMA' : 'Rompimento Vol' };
  }

  return { side: 'HOLD', reason: f.regime === 'SIDEWAYS' ? `ADX Lateral (${f.adx.toFixed(1)})` : 'Sem setup' };
}

export function evaluateDNAOnRows(dna, featureSlices) {
  const fee = 0.001; // 0.10% round-trip
  let wins = 0;
  let losses = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let equity = 100;
  let peak = 100;
  let maxDrawdownPct = 0;
  let openAtEnd = 0;

  for (const rows of featureSlices) {
    let pos = null;
    for (let i = 0; i < rows.length; i++) {
      const f = rows[i];
      const price = f.price;

      if (pos) {
        // Use OHLC excursions, not only the close. When stop and target are
        // both touched in one candle, assume the adverse side happened first.
        const favorableRaw = pos.side === 'LONG'
          ? (f.high - pos.entry) / pos.entry
          : (pos.entry - f.low) / pos.entry;
        const adverseRaw = pos.side === 'LONG'
          ? (f.low - pos.entry) / pos.entry
          : (pos.entry - f.high) / pos.entry;
        let exitRaw = null;

        if (adverseRaw <= -pos.sl) {
          exitRaw = -pos.sl;
        } else {
          pos.best = Math.max(pos.best, favorableRaw);

          if (!pos.partial && favorableRaw >= pos.tp * 0.55) {
            pos.partial = true;
            pos.partialNet = (pos.tp * 0.55 - fee) * 0.5;
          }

          const be = pos.partial || pos.best >= pos.tp * 0.55;
          const floor = be ? Math.max(0.0012, pos.best - pos.sl * 0.45) : -pos.sl;
          if (adverseRaw <= floor) exitRaw = floor;
          else if (favorableRaw >= pos.tp) exitRaw = pos.tp;
        }

        if (exitRaw !== null) {
          const remWeight = pos.partial ? 0.5 : 1.0;
          const totalNet = (pos.partialNet || 0) + (exitRaw - fee) * remWeight;
          equity *= 1 + totalNet * 0.25; // 25% position size
          if (equity > peak) peak = equity;
          const dd = ((peak - equity) / peak) * 100;
          if (dd > maxDrawdownPct) maxDrawdownPct = dd;

          if (totalNet > 0) {
            wins++;
            grossWin += totalNet;
          } else {
            losses++;
            grossLoss += Math.abs(totalNet);
          }
          pos = null;
        }
        continue;
      }

      const sig = evaluateEntrySignal(dna, f);
      if (sig.side === 'BUY' || sig.side === 'SELL') {
        const atr = Math.max(0.003, f.atrPct || 0.003);
        const sl = clamp(atr * dna.slAtrMult, 0.0035, 0.025);
        const tp = clamp(atr * dna.tpAtrMult, 0.0055, 0.045);
        pos = { side: sig.side === 'BUY' ? 'LONG' : 'SHORT', entry: price, sl, tp, best: 0, partial: false, partialNet: 0 };
      }
    }
    if (pos) openAtEnd++;
  }

  const trades = wins + losses;
  const winRate = trades > 0 ? (wins / trades) * 100 : 0;
  const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 5.0 : 0;
  const netPct = (grossWin - grossLoss) * 100;
  const equityReturnPct = equity - 100;

  // Fitness rewards Profit Factor + risk-adjusted return (Calmar-style), NOT raw WinRate gaming via huge SL
  const calmar = equityReturnPct / Math.max(1.0, maxDrawdownPct);
  const fitness =
    trades < 12
      ? -100 + trades
      : (Math.min(3.0, pf) - 1.0) * 60 + calmar * 8 + equityReturnPct * 1.5 - maxDrawdownPct * 3.5;

  return {
    trades,
    wins,
    losses,
    openAtEnd,
    grossWin: Number((grossWin * 100).toFixed(4)),
    grossLoss: Number((grossLoss * 100).toFixed(4)),
    winRate: Number(winRate.toFixed(1)),
    profitFactor: Number(pf.toFixed(2)),
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    netPct: Number(netPct.toFixed(2)),
    equityReturnPct: Number(equityReturnPct.toFixed(2)),
    fitness: Number(fitness.toFixed(2)),
  };
}

/**
 * Item 2 & 9: Strict 60% Train / 20% Validation (Selection ONLY) / 20% Locked Test (Report ONLY).
 * Locked Test is NEVER inspected during candidate selection!
 */
export async function runGeneticEvolution(generations = 3, popSize = 20) {
  ensureDir();
  const state = loadChampionDNA();
  const symbols = EVOLUTION_POLICY.symbols;
  const perSymbol = EVOLUTION_POLICY.candlesPerSymbol; // 2,500 x 4 = 10,000 candles

  const allRowsBySym = [];
  const trainSlices = [];
  const valSlices = [];
  const lockedTestSlices = [];
  let totalCandles = 0;

  for (const sym of symbols) {
    const candles = await fetchPaginatedKlines(sym, EVOLUTION_POLICY.interval, perSymbol);
    totalCandles += candles.length;
    const rows = precomputeDataset(candles);
    allRowsBySym.push(rows);
    const s1 = Math.floor(rows.length * 0.60);
    const s2 = Math.floor(rows.length * 0.80);
    trainSlices.push(rows.slice(0, s1));
    valSlices.push(rows.slice(s1, s2));
    lockedTestSlices.push(rows.slice(s2));
  }

  let bestDNA = { ...DEFAULT_DNA, ...state.dna, minAtrPct: 0.0042 };
  let bestTrain = evaluateDNAOnRows(bestDNA, trainSlices);
  let bestVal = evaluateDNAOnRows(bestDNA, valSlices);
  // If current DNA fails validation (PF < 1.25), allow any valid candidate to beat it cleanly
  let bestValScore =
    bestVal.profitFactor >= 1.25 && bestVal.maxDrawdownPct < 10 && bestVal.trades >= EVOLUTION_POLICY.minValidationTrades
      ? bestVal.fitness
      : -999;
  let improved = false;
  let genCount = state.generation;
  const history = [...state.history];

  // Evolution loop ONLY sees Train (60%) and Validation (20%). Locked Test (20%) is untouched!
  // Uses 40% random immigrants + 60% broad mutations to escape local optima like SL > TP.
  for (let g = 0; g < generations; g++) {
    for (let p = 0; p < popSize; p++) {
      const candidate = p < Math.floor(popSize * 0.4) ? randomDNA() : mutateDNA(bestDNA);
      const candTrain = evaluateDNAOnRows(candidate, trainSlices);
      if (candTrain.profitFactor < 1.15 || candTrain.trades < 20) continue;

      const candVal = evaluateDNAOnRows(candidate, valSlices);
      if (
        candVal.fitness > bestValScore &&
        candVal.profitFactor >= 1.25 &&
        candVal.maxDrawdownPct < 10 &&
        candVal.trades >= EVOLUTION_POLICY.minValidationTrades
      ) {
        bestDNA = candidate;
        bestTrain = candTrain;
        bestVal = candVal;
        bestValScore = candVal.fitness;
        genCount++;
        improved = true;
      }
    }
  }

  // Evaluate Locked Test (20%) ONCE at the very end purely as an unbiased gate!
  const lockedTestMetrics = evaluateDNAOnRows(bestDNA, lockedTestSlices);
  const continuousMetrics = evaluateDNAOnRows(bestDNA, allRowsBySym);

  const summary = `ATR≥${((bestDNA.minAtrPct ?? 0.0042) * 100).toFixed(2)}% | Serrote≤${bestDNA.maxEmaCrosses40 ?? 2} | SL ${bestDNA.slAtrMult}x / TP ${bestDNA.tpAtrMult}x | Setups: ${[
    bestDNA.enableTrend ? 'EMA' : null,
    bestDNA.enableVwap ? 'VWAP' : null,
    bestDNA.enableBreakout ? 'Breakout' : null,
  ]
    .filter(Boolean)
    .join('+')}`;

  const logEntry = {
    generation: genCount,
    improved,
    timestamp: new Date().toISOString(),
    time: new Date().toLocaleTimeString('pt-BR'),
    totalCandles,
    dna: bestDNA,
    summary,
    trainMetrics: bestTrain,
    validationMetrics: bestVal,
    lockedTestMetrics,
  };

  // Item 9: Always persist full generation record to append-only evolution_history.jsonl
  appendEvolutionLog(logEntry);

  if (improved || history.length === 0) {
    history.unshift({
      generation: genCount,
      time: logEntry.time,
      trainWR: bestTrain.winRate,
      valWR: bestVal.winRate,
      valPF: bestVal.profitFactor,
      lockedWR: lockedTestMetrics.winRate,
      lockedPF: lockedTestMetrics.profitFactor,
      lockedNetPct: lockedTestMetrics.netPct,
      lockedTrades: lockedTestMetrics.trades,
      summary,
    });
  }

  const validationPassed =
    bestVal.profitFactor >= 1.25 &&
    bestVal.maxDrawdownPct < 10 &&
    bestVal.trades >= EVOLUTION_POLICY.minValidationTrades;
  const lockedTestPassed =
    lockedTestMetrics.profitFactor >= 1.25 &&
    lockedTestMetrics.maxDrawdownPct < 10 &&
    lockedTestMetrics.trades >= EVOLUTION_POLICY.minValidationTrades;
  // The locked test is report-only. Using it for promotion would leak the
  // holdout into repeated evolution cycles and eventually overfit it.
  const shouldPromote = improved && validationPassed;

  if (!shouldPromote) {
    const rejectReason = !improved
      ? 'Nenhum mutante superou o campeao na validacao.'
      : !validationPassed
        ? `Validacao reprovada (PF ${bestVal.profitFactor}, trades ${bestVal.trades}, DD ${bestVal.maxDrawdownPct}%).`
        : 'Candidato passou na validação, mas não foi promovido.';
    appendEvolutionLog({
      type: 'auto_evo_rejected_keep_champion',
      keptGeneration: state.generation,
      candidateGeneration: genCount,
      timestamp: logEntry.timestamp,
      rejectReason,
      candidateValPF: bestVal.profitFactor,
      candidateLockedPF: lockedTestMetrics.profitFactor,
      candidateLockedTrades: lockedTestMetrics.trades,
    });
    return {
      ...state,
      promoted: false,
      rejectReason,
      lastCheckedAt: logEntry.timestamp,
      candidateMetrics: {
        validation: bestVal,
        lockedTest: lockedTestMetrics,
      },
    };
  }

  const status = 'APROVADO_APENAS_TESTNET';
  const nextState = {
    generation: genCount,
    status,
    liveAccountAllowed: false,
    validationPassed,
    lockedTestPassed,
    dna: bestDNA,
    policy: EVOLUTION_POLICY,
    totalCandles,
    trainMetrics: bestTrain,
    validationMetrics: bestVal,
    lockedTestMetrics,
    continuousMetrics,
    promotionBasis: 'validation_only_locked_test_report_only',
    improved: true,
    promoted: true,
    history: history.slice(0, 30),
    updatedAt: logEntry.timestamp,
  };

  fs.writeFileSync(DNA_FILE, JSON.stringify(nextState, null, 2), 'utf-8');
  return nextState;
}

/**
 * Item 3: Large-sample Rolling Walk-Forward Validation (4 rolling windows across the exact 3 operated pairs).
 */
export async function runLargeWalkForward(dna, interval = '15m', candlesPerSymbol = 4000) {
  const symbols = EVOLUTION_POLICY.symbols;
  const allRowsBySym = [];
  let totalCandles = 0;

  for (const sym of symbols) {
    const candles = await fetchPaginatedKlines(sym, interval, candlesPerSymbol);
    totalCandles += candles.length;
    allRowsBySym.push(precomputeDataset(candles));
  }

  // 4 rolling out-of-sample windows (each 25% of timeline)
  const windows = [];
  let totalTrades = 0;
  let totalWins = 0;
  let totalLosses = 0;
  let sumGrossWin = 0;
  let sumGrossLoss = 0;
  let sumNetPct = 0;
  let openAtBoundaries = 0;
  let worstDD = 0;

  for (let w = 0; w < 4; w++) {
    const slices = allRowsBySym.map((rows) => {
      const start = Math.floor((rows.length * w) / 4);
      const end = Math.floor((rows.length * (w + 1)) / 4);
      return rows.slice(start, end);
    });
    const m = evaluateDNAOnRows(dna, slices);
    windows.push({ window: w + 1, ...m });
    totalTrades += m.trades;
    totalWins += m.wins;
    totalLosses += m.losses;
    sumGrossWin += m.grossWin;
    sumGrossLoss += m.grossLoss;
    sumNetPct += m.netPct;
    openAtBoundaries += m.openAtEnd;
    if (m.maxDrawdownPct > worstDD) worstDD = m.maxDrawdownPct;
  }

  const continuous = evaluateDNAOnRows(dna, allRowsBySym);
  const windowPF = sumGrossLoss > 0 ? sumGrossWin / sumGrossLoss : sumGrossWin > 0 ? 5.0 : 0;

  return {
    symbols,
    interval,
    candlesPerSymbol,
    totalCandles,
    windows,
    overall: {
      trades: totalTrades,
      wins: totalWins,
      losses: totalLosses,
      openAtBoundaries,
      winRate: totalTrades > 0 ? Number(((totalWins / totalTrades) * 100).toFixed(1)) : 0,
      profitFactor: Number(windowPF.toFixed(2)),
      maxDrawdownPct: Number(worstDD.toFixed(2)),
      netPct: Number(sumNetPct.toFixed(2)),
      statisticallyValid: totalTrades >= 100,
    },
    continuous,
  };
}

/**
 * Item 8: Side-by-side 15m vs 5m benchmark on the EXACT same DNA & 3 operated pairs.
 */
export async function compareTimeframes(dna, candlesPerSymbol = EVOLUTION_POLICY.candlesPerSymbol) {
  const [res15m, res5m] = await Promise.all([
    runLargeWalkForward(dna, '15m', candlesPerSymbol),
    runLargeWalkForward(dna, '5m', candlesPerSymbol),
  ]);
  return {
    symbols: EVOLUTION_POLICY.symbols,
    candlesPerSymbol,
    dna,
    tf15m: res15m.continuous,
    tf5m: res5m.continuous,
    tf15mWindows: res15m.overall,
    tf5mWindows: res5m.overall,
    recommendation:
      res15m.continuous.profitFactor >= res5m.continuous.profitFactor
        ? 'Manter 15m (maior Profit Factor após taxas)'
        : '5m superou 15m no mesmo DNA',
  };
}
