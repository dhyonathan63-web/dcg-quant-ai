import { extractMarketFeatures, calcEMASeries } from './indicators.js';
import { decideAction, learnFromTrade, saveBrain } from './rlAgent.js';

function computeMetrics(trades, equityCurve, initialBalance) {
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;

  for (const t of trades) {
    if (t.pnlUsd > 0) {
      grossProfit += t.pnlUsd;
      wins++;
    } else {
      grossLoss += Math.abs(t.pnlUsd);
    }
  }

  let peak = initialBalance;
  let maxDrawdownPct = 0;
  for (const pt of equityCurve) {
    if (pt.equity > peak) peak = pt.equity;
    const dd = peak > 0 ? ((peak - pt.equity) / peak) * 100 : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
  }

  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 9.99 : 0;
  const winRate = trades.length > 0 ? (wins / trades.length) * 100 : 0;
  const finalBalance = equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].equity : initialBalance;
  const netPnlPct = ((finalBalance - initialBalance) / initialBalance) * 100;

  return {
    tradesCount: trades.length,
    wins,
    losses: trades.length - wins,
    winRate: Number(winRate.toFixed(1)),
    profitFactor: Number(profitFactor.toFixed(2)),
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    finalBalance: Number(finalBalance.toFixed(2)),
    netPnlPct: Number(netPnlPct.toFixed(2)),
  };
}

export function simulateSlice(initialBrain, candles, config, shouldLearn = true) {
  const {
    stopLossPct = 0.0015,
    takeProfitPct = 0.0025,
    useDynamicATR = true,
    regimeFilter = true,
    feePerSide = 0.0005,
    initialBalance = 1000,
    positionSizePct = 0.25,
    onStep,
    longOnly = false,
  } = config;

  let brain = { ...initialBrain };
  let balance = initialBalance;
  let openPos = null;
  const trades = [];
  const equityCurve = [{ step: 0, equity: initialBalance }];

  const allCloses = candles.map((c) => c.close);
  const macroEmaFast = calcEMASeries(allCloses, 35);
  const macroEmaSlow = calcEMASeries(allCloses, 80);

  for (let i = 35; i < candles.length; i++) {
    const windowCandles = candles.slice(Math.max(0, i - 60), i + 1);
    const currentCandle = candles[i];
    const price = currentCandle.close;

    const macroDiff = macroEmaSlow[i] > 0 ? (macroEmaFast[i] - macroEmaSlow[i]) / macroEmaSlow[i] : 0;
    const macroTrend = Math.max(-1, Math.min(1, macroDiff * 200));

    const range = currentCandle.high - currentCandle.low;
    const orderBookImbalance = range > 0 ? Math.max(-1, Math.min(1, (currentCandle.close - currentCandle.open) / range)) : 0;

    const features = extractMarketFeatures(windowCandles, { macroTrend, orderBookImbalance });
    if (!features) continue;

    if (openPos) {
      openPos.barsHeld = (openPos.barsHeld || 0) + 1;
      const favorableRaw = openPos.side === 'LONG'
        ? (currentCandle.high - openPos.entryPrice) / openPos.entryPrice
        : (openPos.entryPrice - currentCandle.low) / openPos.entryPrice;
      const adverseRaw = openPos.side === 'LONG'
        ? (currentCandle.low - openPos.entryPrice) / openPos.entryPrice
        : (openPos.entryPrice - currentCandle.high) / openPos.entryPrice;
      let exitRaw = null;
      let exitReason = null;

      // Conservative intrabar rule: if both stop and target are touched,
      // count the adverse excursion first.
      if (adverseRaw <= -openPos.slPct) {
        exitRaw = -openPos.slPct;
        exitReason = 'Stop Loss';
      } else {
        openPos.bestPnlPct = Math.max(openPos.bestPnlPct || 0, favorableRaw);

        if (!openPos.partialTaken && favorableRaw >= openPos.tpPct * 0.55) {
          const halfNotional = openPos.notional * 0.5;
          const partialNetPct = openPos.tpPct * 0.55 - feePerSide * 2;
          const partialPnl = halfNotional * partialNetPct;
          balance += partialPnl;
          openPos.partialTaken = true;
          openPos.partialPnlUsd = partialPnl;
          openPos.notional = halfNotional;
        }

        const breakEvenTriggered = openPos.partialTaken || openPos.bestPnlPct >= openPos.tpPct * 0.55;
        const effectiveFloor = breakEvenTriggered
          ? Math.max(feePerSide * 2.4, openPos.bestPnlPct - openPos.slPct * 0.45)
          : -openPos.slPct;

        if (adverseRaw <= effectiveFloor) {
          exitRaw = effectiveFloor;
          exitReason = breakEvenTriggered ? 'Parcial 50% + Break-Even' : 'Stop Loss';
        } else if (favorableRaw >= openPos.tpPct) {
          exitRaw = openPos.tpPct;
          exitReason = openPos.partialTaken ? 'Parcial 50% + Take Profit' : 'Take Profit';
        }
      }

      if (exitReason) {
        const netPnlPct = exitRaw - feePerSide * 2;
        const pnlUsd = openPos.notional * netPnlPct + (openPos.partialPnlUsd || 0);
        balance += openPos.notional * netPnlPct;

        const closedTrade = {
          id: `${shouldLearn ? 'train' : 'blind'}-${i}`,
          side: openPos.side,
          entryPrice: openPos.entryPrice,
          exitPrice: Number((openPos.entryPrice * (1 + (openPos.side === 'LONG' ? exitRaw : -exitRaw))).toFixed(8)),
          notional: openPos.notional,
          pnlUsd: Number(pnlUsd.toFixed(2)),
          pnlPct: netPnlPct,
          entryStateKey: openPos.entryStateKey,
          entryVector: openPos.entryVector,
          entrySignals: openPos.entrySignals,
          exitReason,
          time: currentCandle.timeLabel,
        };

        trades.push(closedTrade);
        if (shouldLearn) {
          brain = learnFromTrade(brain, closedTrade, features);
        }
        equityCurve.push({ step: trades.length, equity: Number(balance.toFixed(2)) });
        openPos = null;
        onStep?.(i, `Saída · ${exitReason}`, brain, balance, closedTrade);
        continue;
      }
    }

    if (!openPos) {
      // Fee-safety check: skip if volatility is too tiny to cover 2x round-trip fees
      if (useDynamicATR && features.atrPct > 0 && features.atrPct < feePerSide * 2) {
        onStep?.(i, 'Aguardou · volatilidade abaixo das taxas', brain, balance);
        continue;
      }

      const decision = decideAction(brain, features, null, {
        allowExploration: shouldLearn,
        regimeFilter,
      });
      onStep?.(i, `${decision.action} · ${decision.reason}`, brain, balance);

      if (decision.action === 'BUY' || (!longOnly && decision.action === 'SELL')) {
        const atrBase = Math.max(0.003, features.atrPct || 0.003);
        const dynSL = useDynamicATR
          ? Math.max(0.0038, Math.min(0.022, atrBase * 1.6))
          : stopLossPct;
        const dynTP = useDynamicATR
          ? Math.max(0.0065, Math.min(0.040, atrBase * 2.5))
          : takeProfitPct;

        const notional = Math.max(10, balance * positionSizePct * (decision.sizeMultiplier || 1));
        openPos = {
          side: decision.action === 'BUY' ? 'LONG' : 'SHORT',
          entryPrice: price,
          notional,
          slPct: dynSL,
          tpPct: dynTP,
          barsHeld: 0,
          bestPnlPct: 0,
          entryStateKey: features.stateKey,
          entryVector: features.featureVector,
          entrySignals: { ...features.signals },
          entryTime: currentCandle.timeLabel,
        };
      }
    }
    else {
      onStep?.(i, `Mantém posição ${openPos.side}`, brain, balance);
    }
  }

  const metrics = computeMetrics(trades, equityCurve, initialBalance);
  return { brain, trades, equityCurve, metrics };
}

/**
 * Walk-Forward 70/30 Blind Validation Trainer:
 * - Trains on first 70% of candles (learning enabled).
 * - Tests blindly on last 30% of candles (learning & exploration disabled).
 * - Reports Profit Factor, Max Drawdown, Win Rate, and Out-of-Sample PnL.
 */
export function trainOnHistoricalCandles(initialBrain, candles, config) {
  const splitIdx = Math.max(80, Math.floor(candles.length * 0.7));
  const trainCandles = candles.slice(0, splitIdx);
  const blindCandles = candles.slice(Math.max(0, splitIdx - 35)); // include 35-candle warmup

  const trainRun = simulateSlice(initialBrain, trainCandles, config, true);
  const blindRun = simulateSlice(trainRun.brain, blindCandles, config, false);

  saveBrain(trainRun.brain);

  return {
    brain: trainRun.brain,
    finalBalance: blindRun.metrics.finalBalance,
    tradesCount: trainRun.metrics.tradesCount + blindRun.metrics.tradesCount,
    trainMetrics: trainRun.metrics,
    blindMetrics: blindRun.metrics,
    trades: [...blindRun.trades.slice(-15), ...trainRun.trades.slice(-15)].reverse(),
    equityCurve: blindRun.equityCurve.length > 1 ? blindRun.equityCurve : trainRun.equityCurve,
  };
}
