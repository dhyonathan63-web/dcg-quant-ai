/**
 * DUEL ARENA (Paper Trading ONLY — NO LIVE ORDERS):
 * DCG Quant AI (Evolved DNA #24: ATR >= 0.42% + Anti-Sawtooth + Macro 4h)
 *   vs
 * Beta (Pure Trend Follower: EMA 9/21 Crossover + ADX >= 20 + Macro 4h, NO genetic evolution)
 *
 * Identical rules for both rivals:
 * - Pairs: ETHUSDT, SOLUSDT, BNBUSDT (15m)
 * - Initial Bankroll: $1,000.00 each
 * - Fees: 0.05% per side (0.10% round-trip)
 * - Risk Limits: Daily Max Loss 5%, Max Drawdown 8%, Max Position Size 35% (base 25%)
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractMarketFeatures, calcEMASeries } from './src/engine/indicators.js';
import { loadChampionDNA, evaluateEntrySignal } from './evolutionEngine.js';
import { fetchPaginatedKlines } from './mlEngine.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SCOREBOARD_FILE = path.join(DATA_DIR, 'duel_scoreboard.json');
const DUEL_TRADES_FILE = path.join(DATA_DIR, 'duel_trades.jsonl');

export const DUEL_RULES = {
  mode: 'PAPER_ONLY',
  symbols: ['ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'BTCUSDT', 'XRPUSDT'],
  interval: '15m',
  initialBalance: 1000,
  feePerSide: 0.0005, // 0.10% round-trip
  positionSizePct: 25,
  maxPositionPct: 35,
  dailyMaxLossPct: 5.0,
  maxDrawdownPct: 8.0,
};

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * Beta Strategy: Pure Trend Follower (EMA 9/21 crossover + ADX >= 20 + Macro 4h), NO genetic evolution.
 * Requires current features (f) and previous candle's EMA9/EMA21 (prevEma9, prevEma21).
 */
export function evaluateBetaSignal(f, prevEma9, prevEma21) {
  if (!f || !Number.isFinite(prevEma9) || !Number.isFinite(prevEma21)) {
    return { side: 'HOLD', reason: 'Aguardando velas para cruzamento EMA 9/21.' };
  }
  const adx = Number(f.adx || 0);
  if (adx < 20) {
    return { side: 'HOLD', reason: `Beta ADX (${adx.toFixed(1)} < 20): sem tendência.` };
  }

  const crossUp = f.ema9 > f.ema21 && prevEma9 <= prevEma21;
  const crossDown = f.ema9 < f.ema21 && prevEma9 >= prevEma21;

  if (crossUp) {
    if ((f.trend4h || 0) < 0) {
      return { side: 'HOLD', reason: 'Beta Macro 4h em baixa: cruzamento de compra bloqueado.' };
    }
    return { side: 'BUY', reason: `Cruzamento EMA 9/21 ALTA + ADX ${adx.toFixed(1)} + Macro 4h` };
  }

  if (crossDown) {
    if ((f.trend4h || 0) > 0) {
      return { side: 'HOLD', reason: 'Beta Macro 4h em alta: cruzamento de venda bloqueado.' };
    }
    return { side: 'SELL', reason: `Cruzamento EMA 9/21 BAIXA + ADX ${adx.toFixed(1)} + Macro 4h` };
  }

  return { side: 'HOLD', reason: `Sem cruzamento EMA 9/21 (ADX ${adx.toFixed(1)}).` };
}

function createBotState(name, strategyDesc) {
  return {
    name,
    strategy: strategyDesc,
    mode: 'PAPER_ONLY',
    initialBalance: DUEL_RULES.initialBalance,
    balance: DUEL_RULES.initialBalance,
    dayDateKey: new Date().toISOString().slice(0, 10),
    dayStartEquity: DUEL_RULES.initialBalance,
    peakEquity: DUEL_RULES.initialBalance,
    maxDrawdownPct: 0,
    wins: 0,
    losses: 0,
    lossStreak: 0,
    grossWinsUsd: 0,
    grossLossesUsd: 0,
    trades: 0,
    currentPositionPct: 15,
    riskHaltedReason: null,
    openPosition: null,
    lastDecision: 'Inicializando...',
    lastUpdate: new Date().toISOString(),
  };
}

function checkRiskLimits(bot) {
  const today = new Date().toISOString().slice(0, 10);
  if (bot.dayDateKey !== today) {
    bot.dayDateKey = today;
    bot.dayStartEquity = bot.balance;
    if (bot.riskHaltedReason && bot.riskHaltedReason.includes('diária')) {
      bot.riskHaltedReason = null;
    }
  }
  const dailyLossPct = Math.max(0, ((bot.dayStartEquity - bot.balance) / (bot.dayStartEquity || 1)) * 100);
  const ddPct = Math.max(0, ((bot.peakEquity - bot.balance) / (bot.peakEquity || 1)) * 100);
  if (ddPct > bot.maxDrawdownPct) bot.maxDrawdownPct = Number(ddPct.toFixed(2));

  if (dailyLossPct >= DUEL_RULES.dailyMaxLossPct) {
    bot.riskHaltedReason = `Limite de perda diária atingido (${dailyLossPct.toFixed(2)}% >= ${DUEL_RULES.dailyMaxLossPct}%)`;
    return false;
  }
  if (ddPct >= DUEL_RULES.maxDrawdownPct) {
    bot.riskHaltedReason = `Limite de drawdown máximo atingido (${ddPct.toFixed(2)}% >= ${DUEL_RULES.maxDrawdownPct}%)`;
    return false;
  }
  return true;
}

function calcProgressivePositionPct(bot) {
  const trades = bot.trades || 0;
  const pf = bot.grossLossesUsd > 0 ? bot.grossWinsUsd / bot.grossLossesUsd : bot.grossWinsUsd > 0 ? 5.0 : 0;
  const streak = bot.lossStreak || 0;

  let pct = 15; // Base conservadora enquanto acumula 30 trades comprovados
  if (trades >= 50 && pf >= 1.45) pct = 35; // Teto máximo de risco
  else if (trades >= 30 && pf >= 1.25) pct = 25; // Promoção após 30+ trades com PF >= 1.25

  if (streak >= 3 || (trades >= 10 && pf < 1.0)) pct = 10; // Modo defensivo após perdas
  else if (streak === 2) pct = Number((pct * 0.7).toFixed(1));

  return Math.min(DUEL_RULES.maxPositionPct, Math.max(10, pct));
}

function formatBotSummary(bot, livePrices = {}) {
  let unrealizedUsd = 0;
  if (bot.openPosition && livePrices[bot.openPosition.symbol]) {
    const pos = bot.openPosition;
    const cur = livePrices[pos.symbol];
    const rawPct = pos.side === 'LONG' ? (cur - pos.entryPrice) / pos.entryPrice : (pos.entryPrice - cur) / pos.entryPrice;
    const netPct = rawPct - DUEL_RULES.feePerSide * 2;
    unrealizedUsd = Number((pos.notional * netPct).toFixed(2));
  }
  const equity = Number((bot.balance + unrealizedUsd).toFixed(2));
  const netUsd = Number((equity - bot.initialBalance).toFixed(2));
  const netPct = Number(((netUsd / bot.initialBalance) * 100).toFixed(2));
  const winRate = bot.trades > 0 ? Number(((bot.wins / bot.trades) * 100).toFixed(1)) : 0;
  const pf = bot.grossLossesUsd > 0 ? Number((bot.grossWinsUsd / bot.grossLossesUsd).toFixed(2)) : bot.grossWinsUsd > 0 ? 5.0 : 0;

  return {
    name: bot.name,
    strategy: bot.strategy,
    equity,
    balance: Number(bot.balance.toFixed(2)),
    unrealizedUsd,
    netUsd,
    netPct,
    trades: bot.trades,
    wins: bot.wins,
    losses: bot.losses,
    lossStreak: bot.lossStreak || 0,
    currentPositionPct: calcProgressivePositionPct(bot),
    winRate,
    profitFactor: pf,
    grossWinsUsd: Number(bot.grossWinsUsd.toFixed(2)),
    grossLossesUsd: Number(bot.grossLossesUsd.toFixed(2)),
    maxDrawdownPct: Number(bot.maxDrawdownPct.toFixed(2)),
    riskHaltedReason: bot.riskHaltedReason,
    openPosition: bot.openPosition,
    lastDecision: bot.lastDecision,
    lastUpdate: bot.lastUpdate,
  };
}

/**
 * Fair Historical Duel Benchmark (same candles, same $1,000 bankroll, same fees & risk rules)
 */
export async function runHistoricalDuel(candlesPerSymbol = 6000) {
  const dna = loadChampionDNA().dna;
  const datasets = [];
  let firstTs = Infinity;
  let lastTs = 0;

  for (const sym of DUEL_RULES.symbols) {
    const candles = await fetchPaginatedKlines(sym, DUEL_RULES.interval, candlesPerSymbol);
    if (candles.length) {
      firstTs = Math.min(firstTs, candles[0].time);
      lastTs = Math.max(lastTs, candles[candles.length - 1].time);
    }
    const closes = candles.map((c) => c.close);
    const ema9Arr = calcEMASeries(closes, 9);
    const ema21Arr = calcEMASeries(closes, 21);
    const emaFast = calcEMASeries(closes, 35);
    const emaSlow = calcEMASeries(closes, 80);
    const ema200 = calcEMASeries(closes, 200);
    const ema400 = calcEMASeries(closes, 400);

    const rows = [];
    for (let i = 400; i < candles.length; i++) {
      const win = candles.slice(i - 60, i + 1);
      const macroDiff = emaSlow[i] > 0 ? (emaFast[i] - emaSlow[i]) / emaSlow[i] : 0;
      const trend4h = ema200[i] >= ema400[i] ? 1 : -1;
      const f = extractMarketFeatures(win, {
        macroTrend: Math.max(-1, Math.min(1, macroDiff * 200)),
        trend4h,
      });
      if (f) {
        rows.push({
          ...f,
          symbol: sym,
          time: candles[i].time,
          prevEma9: ema9Arr[i - 1],
          prevEma21: ema21Arr[i - 1],
        });
      }
    }
    datasets.push({ sym, rows });
  }

  function simulateBot(isAlpha) {
    const bot = createBotState(
      isAlpha ? 'DCG Quant AI' : 'Beta',
      isAlpha
        ? 'DNA #24 (ATR>=0.42% + Anti-Serrote + Macro 4h)'
        : 'Seguidor de Tendência Puro (EMA 9/21 + ADX>=20 + Macro 4h)'
    );
    const fee = DUEL_RULES.feePerSide * 2;
    const minLen = Math.min(...datasets.map((d) => d.rows.length));

    for (let i = 0; i < minLen; i++) {
      // Check day rollover from candle timestamp
      const tsDate = new Date(datasets[0].rows[i].time).toISOString().slice(0, 10);
      if (bot.dayDateKey !== tsDate) {
        bot.dayDateKey = tsDate;
        bot.dayStartEquity = bot.balance;
        if (bot.riskHaltedReason && bot.riskHaltedReason.includes('diária')) bot.riskHaltedReason = null;
      }

      // 1. Manage open position if any
      if (bot.openPosition) {
        const pos = bot.openPosition;
        const ds = datasets.find((d) => d.sym === pos.symbol);
        const f = ds.rows[i];
        const raw = pos.side === 'LONG' ? (f.price - pos.entryPrice) / pos.entryPrice : (pos.entryPrice - f.price) / pos.entryPrice;
        pos.bestPnlPct = Math.max(pos.bestPnlPct || 0, raw);

        if (!pos.partialTaken && raw >= pos.tpPct * 0.55) {
          pos.partialTaken = true;
          pos.partialNetPct = (raw - fee) * 0.5;
        }
        const be = pos.partialTaken || pos.bestPnlPct >= pos.tpPct * 0.55;
        const floor = be ? Math.max(0.0012, pos.bestPnlPct - pos.slPct * 0.45) : -pos.slPct;

        if (raw <= floor || raw >= pos.tpPct) {
          const remWeight = pos.partialTaken ? 0.5 : 1.0;
          const totalNetPct = (pos.partialNetPct || 0) + (raw - fee) * remWeight;
          const pnlUsd = pos.notional * totalNetPct;
          bot.balance += pnlUsd;
          if (bot.balance > bot.peakEquity) bot.peakEquity = bot.balance;
          const dd = ((bot.peakEquity - bot.balance) / bot.peakEquity) * 100;
          if (dd > bot.maxDrawdownPct) bot.maxDrawdownPct = dd;
          bot.trades++;
          if (pnlUsd > 0) {
            bot.wins++;
            bot.grossWinsUsd += pnlUsd;
          } else {
            bot.losses++;
            bot.grossLossesUsd += Math.abs(pnlUsd);
          }
          bot.openPosition = null;
        }
        continue;
      }

      // 2. Enforce exact risk limits (5% daily / 8% DD)
      const dailyLossPct = Math.max(0, ((bot.dayStartEquity - bot.balance) / (bot.dayStartEquity || 1)) * 100);
      const ddPct = Math.max(0, ((bot.peakEquity - bot.balance) / (bot.peakEquity || 1)) * 100);
      if (dailyLossPct >= DUEL_RULES.dailyMaxLossPct) {
        bot.riskHaltedReason = `Perda diária >= ${DUEL_RULES.dailyMaxLossPct}%`;
        continue;
      }
      if (ddPct >= DUEL_RULES.maxDrawdownPct) {
        bot.riskHaltedReason = `Drawdown >= ${DUEL_RULES.maxDrawdownPct}%`;
        continue;
      }

      // 3. Scan the 3 pairs for an entry signal
      for (const ds of datasets) {
        const f = ds.rows[i];
        const sig = isAlpha
          ? evaluateEntrySignal(dna, f)
          : evaluateBetaSignal(f, f.prevEma9, f.prevEma21);

        if (sig.side === 'BUY' || sig.side === 'SELL') {
          const atr = Math.max(0.003, f.atrPct || 0.003);
          const slMult = isAlpha ? (dna.slAtrMult || 2.42) : 2.0;
          const tpMult = isAlpha ? (dna.tpAtrMult || 4.05) : 3.5;
          const slPct = clamp(atr * slMult, 0.0035, 0.025);
          const tpPct = clamp(atr * tpMult, 0.0055, 0.045);
          const maxNotional = bot.balance * (DUEL_RULES.maxPositionPct / 100);
          const notional = Number(Math.min(maxNotional, bot.balance * (DUEL_RULES.positionSizePct / 100)).toFixed(2));
          bot.openPosition = {
            symbol: ds.sym,
            side: sig.side === 'BUY' ? 'LONG' : 'SHORT',
            entryPrice: f.price,
            notional,
            slPct,
            tpPct,
            bestPnlPct: 0,
            partialTaken: false,
            partialNetPct: 0,
          };
          break;
        }
      }
    }

    return formatBotSummary(bot);
  }

  const alpha = simulateBot(true);
  const beta = simulateBot(false);
  return {
    periodo: `${new Date(firstTs).toLocaleDateString('pt-BR')} a ${new Date(lastTs).toLocaleDateString('pt-BR')}`,
    candlesPerSymbol,
    alpha,
    beta,
    leader: alpha.equity > beta.equity ? 'DCG Quant AI' : beta.equity > alpha.equity ? 'Beta' : 'EMPATE',
  };
}

// =========================================================================
// LIVE PAPER TRADING DUEL ENGINE (runs continuously on PC, 30s tick loop)
// =========================================================================
function loadOrInitArena() {
  ensureDir();
  if (fs.existsSync(SCOREBOARD_FILE)) {
    try {
      const saved = JSON.parse(fs.readFileSync(SCOREBOARD_FILE, 'utf-8'));
      if (saved && saved.liveState && saved.liveState.alpha && saved.liveState.beta) {
        return saved;
      }
    } catch {}
  }
  const dnaGen = loadChampionDNA().generation || 24;
  return {
    rules: DUEL_RULES,
    startedAt: new Date().toISOString(),
    historicalBenchmark: null,
    liveState: {
      alpha: createBotState('DCG Quant AI', `DNA #${dnaGen} (ATR>=0.42% + Anti-Serrote + Macro 4h)`),
      beta: createBotState('Beta', 'Seguidor de Tendência Puro (EMA 9/21 + ADX>=20 + Macro 4h)'),
    },
    liveScoreboard: null,
  };
}

function saveArena(arena, livePrices = {}) {
  ensureDir();
  const alphaSum = formatBotSummary(arena.liveState.alpha, livePrices);
  const betaSum = formatBotSummary(arena.liveState.beta, livePrices);
  arena.liveScoreboard = {
    updatedAt: new Date().toISOString(),
    leader: alphaSum.equity > betaSum.equity ? 'DCG Quant AI' : betaSum.equity > alphaSum.equity ? 'Beta' : 'EMPATE',
    alpha: alphaSum,
    beta: betaSum,
  };
  fs.writeFileSync(SCOREBOARD_FILE, JSON.stringify(arena, null, 2), 'utf-8');
}

async function fetchLivePairData(symbol) {
  const [r15m, r1h] = await Promise.all([
    fetch(`https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=15m&limit=100`),
    fetch(`https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=1h&limit=120`),
  ]);
  if (!r15m.ok || !r1h.ok) return null;
  const k15 = (await r15m.json()).map((k) => ({
    time: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5],
  }));
  const k1h = (await r1h.json()).map((k) => ({
    time: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5],
  }));

  const closes1h = k1h.map((c) => c.close);
  const ema9_1h = calcEMASeries(closes1h, 9);
  const ema21_1h = calcEMASeries(closes1h, 21);
  const ema50_1h = calcEMASeries(closes1h, 50);
  const ema100_1h = calcEMASeries(closes1h, 100);
  const l9 = ema9_1h.at(-1), l21 = ema21_1h.at(-1);
  const macroTrend = l21 > 0 ? clamp(((l9 - l21) / l21) * 220, -1, 1) : 0;
  const trend4h = ema100_1h.at(-1) > 0 ? (ema50_1h.at(-1) >= ema100_1h.at(-1) ? 1 : -1) : 0;

  const closes15 = k15.map((c) => c.close);
  const ema9_15 = calcEMASeries(closes15, 9);
  const ema21_15 = calcEMASeries(closes15, 21);

  const features = extractMarketFeatures(k15, { macroTrend, trend4h });
  return {
    symbol,
    price: k15.at(-1).close,
    features,
    prevEma9: ema9_15[ema9_15.length - 2],
    prevEma21: ema21_15[ema21_15.length - 2],
  };
}

function stepLiveBot(bot, isAlpha, dna, marketMap) {
  const fee = DUEL_RULES.feePerSide * 2;
  bot.lastUpdate = new Date().toISOString();

  // 1. Manage open position
  if (bot.openPosition) {
    const pos = bot.openPosition;
    const mkt = marketMap[pos.symbol];
    if (!mkt) return;
    const price = mkt.price;
    const raw = pos.side === 'LONG' ? (price - pos.entryPrice) / pos.entryPrice : (pos.entryPrice - price) / pos.entryPrice;
    pos.bestPnlPct = Math.max(pos.bestPnlPct || 0, raw);

    if (!pos.partialTaken && raw >= pos.tpPct * 0.55) {
      pos.partialTaken = true;
      pos.partialNetPct = (raw - fee) * 0.5;
    }
    const be = pos.partialTaken || pos.bestPnlPct >= pos.tpPct * 0.55;
    const floor = be ? Math.max(0.0012, pos.bestPnlPct - pos.slPct * 0.45) : -pos.slPct;

    let closeReason = null;
    if (raw <= floor) closeReason = be ? 'Parcial 50% + Break-Even' : 'Stop Loss';
    else if (raw >= pos.tpPct) closeReason = pos.partialTaken ? 'Parcial 50% + Take Profit' : 'Take Profit';

    if (closeReason) {
      const remWeight = pos.partialTaken ? 0.5 : 1.0;
      const totalNetPct = (pos.partialNetPct || 0) + (raw - fee) * remWeight;
      const pnlUsd = Number((pos.notional * totalNetPct).toFixed(2));
      bot.balance = Number((bot.balance + pnlUsd).toFixed(2));
      if (bot.balance > bot.peakEquity) bot.peakEquity = bot.balance;
      bot.trades++;
      if (pnlUsd > 0) {
        bot.wins++;
        bot.lossStreak = 0;
        bot.grossWinsUsd = Number((bot.grossWinsUsd + pnlUsd).toFixed(2));
      } else {
        bot.losses++;
        bot.lossStreak = (bot.lossStreak || 0) + 1;
        bot.grossLossesUsd = Number((bot.grossLossesUsd + Math.abs(pnlUsd)).toFixed(2));
      }
      bot.currentPositionPct = calcProgressivePositionPct(bot);
      bot.lastDecision = `Fechou ${pos.symbol} (${pos.side}) por ${closeReason}: ${pnlUsd >= 0 ? '+' : ''}$${pnlUsd}`;
      fs.appendFileSync(
        DUEL_TRADES_FILE,
        JSON.stringify({
          ts: Date.now(),
          bot: bot.name,
          symbol: pos.symbol,
          side: pos.side,
          entryPrice: pos.entryPrice,
          exitPrice: price,
          notional: pos.notional,
          pnlUsd,
          reason: closeReason,
        }) + '\n',
        'utf-8'
      );
      bot.openPosition = null;
      checkRiskLimits(bot);
    } else {
      bot.lastDecision = `Posição aberta ${pos.symbol} ${pos.side} @ $${pos.entryPrice.toFixed(2)} (atual $${price.toFixed(2)})`;
    }
    return;
  }

  // 2. Risk limits check
  if (!checkRiskLimits(bot)) {
    bot.lastDecision = `BLOQUEADO: ${bot.riskHaltedReason}`;
    return;
  }

  // 3. Scan pairs for entry
  const reasons = [];
  for (const sym of DUEL_RULES.symbols) {
    const mkt = marketMap[sym];
    if (!mkt || !mkt.features) continue;
    const sig = isAlpha
      ? evaluateEntrySignal(dna, mkt.features)
      : evaluateBetaSignal(mkt.features, mkt.prevEma9, mkt.prevEma21);

    if (sig.side === 'BUY' || sig.side === 'SELL') {
      const atr = Math.max(0.003, mkt.features.atrPct || 0.003);
      const slMult = isAlpha ? (dna.slAtrMult || 2.42) : 2.0;
      const tpMult = isAlpha ? (dna.tpAtrMult || 4.05) : 3.5;
      const slPct = clamp(atr * slMult, 0.0035, 0.025);
      const tpPct = clamp(atr * tpMult, 0.0055, 0.045);
      const posPct = calcProgressivePositionPct(bot);
      bot.currentPositionPct = posPct;
      const maxNotional = bot.balance * (DUEL_RULES.maxPositionPct / 100);
      const notional = Number(Math.min(maxNotional, bot.balance * (posPct / 100)).toFixed(2));
      bot.openPosition = {
        symbol: sym,
        side: sig.side === 'BUY' ? 'LONG' : 'SHORT',
        entryPrice: mkt.price,
        notional,
        slPct,
        tpPct,
        bestPnlPct: 0,
        partialTaken: false,
        partialNetPct: 0,
        openedAt: new Date().toISOString(),
      };
      bot.lastDecision = `ENTROU ${sym} ${sig.side} @ $${mkt.price.toFixed(2)} (${sig.reason})`;
      return;
    }
    reasons.push(`${sym.replace('USDT', '')}: ${sig.reason}`);
  }
  bot.lastDecision = reasons.join(' | ');
}

export function readDuelScoreboard() {
  ensureDir();
  if (!fs.existsSync(SCOREBOARD_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(SCOREBOARD_FILE, 'utf-8'));
  } catch {
    return null;
  }
}

// CLI Runner: `node duelArena.js --bench` or `node duelArena.js --live`
const isDirect = process.argv[1] && process.argv[1].endsWith('duelArena.js');
if (isDirect) {
  const mode = process.argv[2] || '--live';
  (async () => {
    const arena = loadOrInitArena();

    if (mode === '--bench' || !arena.historicalBenchmark) {
      console.log('[DUEL] Rodando benchmark histórico justo (2 meses, 18.000 velas, $1.000 cada)...');
      arena.historicalBenchmark = await runHistoricalDuel(6000);
      saveArena(arena);
      console.log('[DUEL] Benchmark concluído:', JSON.stringify(arena.historicalBenchmark, null, 2));
      if (mode === '--bench') process.exit(0);
    }

    console.log('[DUEL] Arena Ao Vivo (Paper Trading ONLY) iniciada: DCG Quant AI vs Beta (loop 30s)...');
    const tick = async () => {
      try {
        const champ = loadChampionDNA();
        const dna = champ.dna;
        arena.liveState.alpha.strategy = `DNA #${champ.generation || 28} (ATR>=0.42% + Anti-Serrote + Macro 4h)`;
        const results = await Promise.all(DUEL_RULES.symbols.map((s) => fetchLivePairData(s)));
        const marketMap = {};
        const livePrices = {};
        for (const r of results) {
          if (r) {
            marketMap[r.symbol] = r;
            livePrices[r.symbol] = r.price;
          }
        }
        stepLiveBot(arena.liveState.alpha, true, dna, marketMap);
        stepLiveBot(arena.liveState.beta, false, dna, marketMap);
        saveArena(arena, livePrices);
      } catch (err) {
        console.error('[DUEL] Erro no tick:', err.message);
      }
    };

    await tick();
    setInterval(tick, 30000);
  })();
}
