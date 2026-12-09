import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Activity, Brain, Play, Pause, RotateCcw, TrendingUp, TrendingDown,
  ShieldAlert, Zap, Cpu, BarChart3, History, BookOpen, Database,
  CheckCircle2, XCircle, Radio, Sliders, ArrowUpRight, ArrowDownRight, Sparkles,
  Link2, KeyRound, Wallet, RefreshCw, ExternalLink, Download, Upload,
  MessageSquare, Send, ShieldCheck
} from 'lucide-react';
import {
  ResponsiveContainer, ComposedChart, Area, Line, XAxis, YAxis,
  Tooltip, CartesianGrid, AreaChart, ReferenceLine
} from 'recharts';

import {
  SUPPORTED_PAIRS, TIMEFRAMES, fetchHistoricalCandles,
  fetchOrderBookImbalance, fetchMacroTrend, fetchMacro4hTrend, subscribeLiveKline
} from './engine/marketFeed';
import { extractMarketFeatures, calcEMASeries } from './engine/indicators';
import {
  loadBrain, saveBrain, resetBrainStorage, exportBrainJSON,
  importBrainJSON, decideAction, learnFromTrade
} from './engine/rlAgent';
import { trainOnHistoricalCandles } from './engine/trainer';
import {
  analyzePerformanceLocally, askMetaLlamaSupervisor,
  buildWhatsAppReportUrl, sendTelegramAlert
} from './engine/aiCoach';

const FEE_PER_SIDE = 0.0005; // 0.05% per side (0.10% round-trip)
const PC_BRIDGE_CANDIDATES = ['http://192.168.24.66:3001', 'http://100.91.15.47:3001'];

function isLocalHost() {
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h.startsWith('192.168.') || h.startsWith('100.');
}

export default function App() {
  // Market & Feed state (default ETHUSDT — champion pair 70%+ WR)
  const [symbol, setSymbol] = useState('ETHUSDT');
  const [timeframe, setTimeframe] = useState('15m');
  const [scannerStatus, setScannerStatus] = useState('Vigiando ETH, SOL e BNB ao vivo...');
  const [candles, setCandles] = useState([]);
  const [wsStatus, setWsStatus] = useState('CONNECTING');
  const [loadingMarket, setLoadingMarket] = useState(true);

  // Autonomous Bot & Paper Trading state
  const [botRunning, setBotRunning] = useState(true);
  const [initialBalance, setInitialBalance] = useState(1000);
  const [balance, setBalance] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('alphabot_sim_balance'));
      return Number.isFinite(saved) && saved > 0 ? saved : 1000;
    } catch {
      return 1000;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('alphabot_sim_balance', String(balance));
    } catch {
      // ignore
    }
  }, [balance]);
  const [openPosition, setOpenPosition] = useState(() => {
    try {
      const saved = localStorage.getItem('alphabot_open_pos');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    try {
      if (openPosition) localStorage.setItem('alphabot_open_pos', JSON.stringify(openPosition));
      else localStorage.removeItem('alphabot_open_pos');
    } catch {
      // ignore
    }
    // Sync open position with server-side 10s SL/TP Watchdog (protects trade even if browser closes)
    fetch(`${apiBaseRef.current}/api/position/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ position: openPosition || null }),
    }).catch(() => {});
  }, [openPosition]);
  const [trades, setTrades] = useState([]);
  const [equityHistory, setEquityHistory] = useState([{ label: 'Início', equity: 1000 }]);
  const [marketPricesBySymbol, setMarketPricesBySymbol] = useState({});
  const [aiStateByKey, setAiStateByKey] = useState({});

  // Risk Management & IA v2.0 config
  const [speedMode, setSpeedMode] = useState('TURBO');       // 'TURBO' (3s ticks) | 'CANDLE'
  const [stopLossPct, setStopLossPct] = useState(0.9);        // 0.90% fallback (real usa 1.9x ATR dinâmico)
  const [takeProfitPct, setTakeProfitPct] = useState(1.55);   // 1.55% fallback (real usa 3.27x ATR dinâmico)
  const [useDynamicATR, setUseDynamicATR] = useState(true);
  const [regimeFilter, setRegimeFilter] = useState(true);
  const [trailingStop, setTrailingStop] = useState(true);
  const [positionSizePct, setPositionSizePct] = useState(15); // 15% base (progressiva: 15% -> 25% -> 35%)
  const [maxPositionLimitPct, setMaxPositionLimitPct] = useState(35); // hard cap per order
  const [dailyMaxLossPct, setDailyMaxLossPct] = useState(5.0);
  const [maxDrawdownLimitPct, setMaxDrawdownLimitPct] = useState(8.0);
  const peakEquityRef = useRef(1000);
  const [circuitBreakerTripped, setCircuitBreakerTripped] = useState(false);
  const [emergencyStopped, setEmergencyStopped] = useState(false);
  const lastTradeAtRef = useRef(0);
  const lastAuditPushRef = useRef(0);
  const [auditDecisions, setAuditDecisions] = useState([]);
  const [scorecardArchives, setScorecardArchives] = useState([]);
  const [tfComparison, setTfComparison] = useState(null);
  const [comparingTf, setComparingTf] = useState(false);
  const [parityResult, setParityResult] = useState(null);

  // IA v4.1 Extra Market Context (Macro 1h + Macro 4h + Order Book + BTC Leader)
  const [macroTrend, setMacroTrend] = useState(0);
  const [trend4h, setTrend4h] = useState(0);
  const [vetoScorecard, setVetoScorecard] = useState(null);
  const [duelData, setDuelData] = useState(null);
  const [omegaEvolving, setOmegaEvolving] = useState(false);
  const [btcMomentum, setBtcMomentum] = useState(0);
  const [orderBook, setOrderBook] = useState({ imbalance: 0, buyPressurePct: 50 });
  const fileInputRef = useRef(null);

  // AI Brain state
  const [brain, setBrain] = useState(() => loadBrain());
  const [lastDecision, setLastDecision] = useState({
    action: 'HOLD',
    confidence: 0,
    weightedScore: 0,
    stateKey: 'INIT',
    reason: 'Inicializando leitura de mercado...',
  });
  const [isTraining, setIsTraining] = useState(false);
  const [continuousTrain, setContinuousTrain] = useState(true); // Auto-learning active on D:, toggle anytime
  const [continuousStatus, setContinuousStatus] = useState('');
  const [trainingSummary, setTrainingSummary] = useState(null);
  const [brokerOrders, setBrokerOrders] = useState([]);
  const [binanceCutoffTs, setBinanceCutoffTs] = useState(() => Number(localStorage.getItem('alphabot_binance_cutoff') || 0));
  const [aiGateLog, setAiGateLog] = useState('Analista 120B de Price Action pronto para auditar cada entrada na Binance.');
  const [semanticRules, setSemanticRules] = useState([]);
  const [championDNA, setChampionDNA] = useState(null);
  const [evolvingDNA, setEvolvingDNA] = useState(false);
  const orderLockRef = useRef(false);

  // Broker (Binance Testnet / Live) state
  const [showBrokerPanel, setShowBrokerPanel] = useState(true);
  const [brokerEnv, setBrokerEnv] = useState('TESTNET');
  const [confirmLivePhrase, setConfirmLivePhrase] = useState('');
  const [brokerKey, setBrokerKey] = useState('');
  const [brokerSecret, setBrokerSecret] = useState('');
  const [brokerConnected, setBrokerConnected] = useState(false);
  const [brokerBalances, setBrokerBalances] = useState([]);
  const [brokerLoading, setBrokerLoading] = useState(false);
  const [brokerError, setBrokerError] = useState('');
  const [executeOnBroker, setExecuteOnBroker] = useState(false);
  const closingBrokerRef = useRef(false);

  // Supervisor IA (Meta Llama 3.3 + WhatsApp + Telegram) & Walk-Forward state
  const [blindMetrics, setBlindMetrics] = useState(null);
  const [groqApiKey, setGroqApiKey] = useState(() => localStorage.getItem('alphabot_groq_key') || '');
  const [serverLlamaReady, setServerLlamaReady] = useState(false);
  const [autoMetaWatch, setAutoMetaWatch] = useState(true);
  const [metaCoachReply, setMetaCoachReply] = useState('');
  const [metaCoachLoading, setMetaCoachLoading] = useState(false);
  const [metaCoachError, setMetaCoachError] = useState('');
  const lastMetaAuditTradesRef = useRef(0);
  const [tgToken, setTgToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [tgStatus, setTgStatus] = useState('');

  // Gigantic Disk D: Memory Stats & Auto-Discovered PC Bridge URL
  const [diskStats, setDiskStats] = useState(null);
  const apiBaseRef = useRef('');
  const apiUrl = useCallback((p) => `${apiBaseRef.current}${p}`, []);

  const syncMemoryToDisk = useCallback((updatedBrain, newTrades = [], newExperiences = []) => {
    fetch(apiUrl('/api/memory/save'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        brain: updatedBrain,
        newTrades,
        newExperiences,
      }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.diskStats) setDiskStats(d.diskStats);
      })
      .catch(() => {});
  }, [apiUrl]);

  // UI Tabs
  const [bottomTab, setBottomTab] = useState('trades'); // 'trades' | 'lessons' | 'qtable' | 'supervisor'

  // Refs for WebSocket callback access without stale closures
  const stateRef = useRef({
    botRunning,
    speedMode,
    balance,
    initialBalance,
    openPosition,
    brain,
    stopLossPct,
    takeProfitPct,
    useDynamicATR,
    regimeFilter,
    trailingStop,
    positionSizePct,
    maxPositionLimitPct,
    dailyMaxLossPct,
    maxDrawdownLimitPct,
    circuitBreakerTripped,
    emergencyStopped,
    brokerConnected,
    executeOnBroker,
    macroTrend,
    trend4h,
    btcMomentum,
    orderBookImbalance: orderBook.imbalance,
    championDNA,
  });

  useEffect(() => {
    stateRef.current = {
      botRunning,
      speedMode,
      balance,
      initialBalance,
      openPosition,
      brain,
      stopLossPct,
      takeProfitPct,
      useDynamicATR,
      regimeFilter,
      trailingStop,
      positionSizePct,
      maxPositionLimitPct,
      dailyMaxLossPct,
      maxDrawdownLimitPct,
      circuitBreakerTripped,
      emergencyStopped,
      brokerConnected,
      executeOnBroker,
      macroTrend,
      trend4h,
      btcMomentum,
      orderBookImbalance: orderBook.imbalance,
      championDNA,
    };
  }, [
    botRunning, speedMode, balance, initialBalance, openPosition, brain,
    stopLossPct, takeProfitPct, useDynamicATR, regimeFilter, trailingStop, positionSizePct,
    maxPositionLimitPct, dailyMaxLossPct, maxDrawdownLimitPct, circuitBreakerTripped,
    emergencyStopped, brokerConnected, executeOnBroker,
    macroTrend, trend4h, btcMomentum, orderBook.imbalance, championDNA,
  ]);

  // Close an open position and trigger AI learning
  const closeCurrentPosition = useCallback(async (exitPrice, exitReason, currentFeatures, candleTimeLabel) => {
    const s = stateRef.current;
    const pos = s.openPosition;
    if (!pos || closingBrokerRef.current) return;
    let brokerOrderId;
    if (pos.brokerOrderId) {
      if (!s.brokerConnected || !(pos.brokerQty > 0)) return;
      closingBrokerRef.current = true;
      try {
        const response = await fetch(apiUrl('/api/broker/order'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbol: pos.symbol || symbol, side: 'SELL', quantity: pos.brokerQty, price: exitPrice, isClosing: true }),
        });
        const order = await response.json();
        if (!response.ok || !order.ok || order.status !== 'FILLED' || !(order.avgPrice > 0)) {
          throw new Error(order.error || 'Execução da saída não confirmada');
        }
        brokerOrderId = order.orderId;
        exitPrice = order.avgPrice;
      } catch (err) {
        setBrokerError(`Saída Testnet pendente. Confira a ordem na Binance antes de reiniciar. ${err.message}`);
        return;
      }
    } else if (s.brokerConnected && s.executeOnBroker) {
      return;
    }

    const rawPnlPct =
      pos.side === 'LONG'
        ? (exitPrice - pos.entryPrice) / pos.entryPrice
        : (pos.entryPrice - exitPrice) / pos.entryPrice;

    const netPnlPct = rawPnlPct - FEE_PER_SIDE * 2;
    const pnlUsd = pos.notional * netPnlPct;
    const newBalance = Number((s.balance + pnlUsd).toFixed(2));

    const closedTrade = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      symbol,
      side: pos.side,
      entryPrice: pos.entryPrice,
      exitPrice,
      notional: pos.notional,
      pnlUsd: Number(pnlUsd.toFixed(2)),
      pnlPct: netPnlPct,
      entryStateKey: pos.entryStateKey,
      entryVector: pos.entryVector,
      entrySignals: pos.entrySignals,
      exitReason,
      brokerOrderId,
      entryTime: pos.entryTime,
      time: candleTimeLabel || new Date().toLocaleTimeString('pt-BR'),
    };

    const updatedBrain = learnFromTrade(s.brain, closedTrade, currentFeatures);

    stateRef.current = { ...stateRef.current, openPosition: null };
    closingBrokerRef.current = false;
    if (brokerOrderId) refreshBrokerBalances();
    setBalance(newBalance);
    setOpenPosition(null);
    orderLockRef.current = false;
    setBrain(updatedBrain);
    setTrades((prev) => [closedTrade, ...prev].slice(0, 100));
    setEquityHistory((prev) => [
      ...prev.slice(-59),
      { label: closedTrade.time, equity: newBalance },
    ]);

    const latestExp = updatedBrain.neuralNet?.replayBuffer?.slice(-1) || [];
    syncMemoryToDisk(updatedBrain, [{ ...closedTrade, source: brokerOrderId ? 'TESTNET' : 'SIMULAÇÃO' }], latestExp);

    // IA v4.0 Post-Mortem: 120B writes a permanent lesson to D:\...\data\memory_rules.json
    fetch(apiUrl('/api/ai/postmortem'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trade: closedTrade }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.rules) setSemanticRules(d.rules);
        if (d && d.rule) setAiGateLog(`🧠 Nova regra gravada no Disco D:: "${d.rule}"`);
      })
      .catch(() => {});

    // Check Daily Loss Limit & Peak-to-Trough Max Drawdown Circuit Breaker + sync server risk state
    if (newBalance > peakEquityRef.current) peakEquityRef.current = newBalance;
    fetch(apiUrl('/api/risk/state'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dayStartEquity: s.initialBalance,
        peakEquity: peakEquityRef.current,
        currentEquity: newBalance,
      }),
    }).catch(() => {});
    const dailyLossPct = ((s.initialBalance - newBalance) / (s.initialBalance || 1)) * 100;
    const peakDdPct = ((peakEquityRef.current - newBalance) / (peakEquityRef.current || 1)) * 100;
    if (dailyLossPct >= s.dailyMaxLossPct || peakDdPct >= s.maxDrawdownLimitPct) {
      setCircuitBreakerTripped(true);
      setBotRunning(false);
    }
  }, [symbol]);

  // Evaluate AI decision & risk rules on latest candles
  const evaluateMarketTick = useCallback((updatedCandles, isCandleClosed = false) => {
    const s = stateRef.current;
    const features = extractMarketFeatures(updatedCandles, {
      macroTrend: s.macroTrend,
      trend4h: s.trend4h,
      orderBookImbalance: s.orderBookImbalance,
      btcMomentum: symbol === 'BTCUSDT' ? 0 : s.btcMomentum,
    });
    if (!features) return;

    const currentPrice = features.price;
    const lastCandle = updatedCandles[updatedCandles.length - 1];

    // 1. Check 50% Partial Profit Taking + Stop Loss / Take Profit / Trailing Stop on every tick
    if (s.openPosition) {
      const pos = s.openPosition;
      // Cross-symbol guard: never evaluate position against a different pair's price during symbol switch!
      if (pos.symbol && pos.symbol !== symbol) return;
      if (Math.abs(currentPrice - pos.entryPrice) / (pos.entryPrice || 1) > 0.15) return;

      const rawPnlPct =
        pos.side === 'LONG'
          ? (currentPrice - pos.entryPrice) / pos.entryPrice
          : (pos.entryPrice - currentPrice) / pos.entryPrice;

      const bestPnlPct = Math.max(pos.bestPnlPct || 0, rawPnlPct);
      if (bestPnlPct > (pos.bestPnlPct || 0)) {
        setOpenPosition((prev) => (prev ? { ...prev, bestPnlPct } : null));
      }

      const sl = pos.slPct || (s.stopLossPct / 100);
      const tp = pos.tpPct || (s.takeProfitPct / 100);

      // IA v4.1: 50% Partial Profit Taking at +55% of TP (locks real profit on Binance & moves stop to Break-Even!)
      if (!pos.brokerOrderId && !(s.brokerConnected && s.executeOnBroker) && !pos.partialTaken && rawPnlPct >= tp * 0.55) {
        const halfNotional = Number((pos.notional * 0.5).toFixed(2));
        const halfQty = pos.brokerQty > 0 ? Number((pos.brokerQty * 0.5).toFixed(5)) : 0;
        const partialNetPct = rawPnlPct - FEE_PER_SIDE * 2;
        const partialPnlUsd = Number((halfNotional * partialNetPct).toFixed(2));

        setBalance((b) => Number((b + partialPnlUsd).toFixed(2)));
        setOpenPosition((prev) =>
          prev
            ? {
                ...prev,
                partialTaken: true,
                notional: halfNotional,
                brokerQty: halfQty,
                partialPnlUsd,
              }
            : null
        );
        setAiGateLog(`💰 Parcial 50% realizada em ${pos.symbol || symbol}: +${formatUSD(partialPnlUsd)} garantidos no bolso! Restante em Break-Even.`);

        if (s.brokerConnected && s.executeOnBroker) {
          const partialPayload =
            pos.side === 'LONG' && halfQty > 0
              ? { symbol: pos.symbol || symbol, side: 'SELL', quantity: halfQty }
              : pos.side === 'SHORT'
                ? { symbol: pos.symbol || symbol, side: 'BUY', quoteOrderQty: halfNotional }
                : null;
          if (partialPayload) {
            fetch(apiUrl('/api/broker/order'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(partialPayload),
            })
              .then(() => refreshBrokerBalances())
              .catch(() => {});
          }
        }
        return;
      }

      // Break-Even & Trailing Stop: once trade hits +55% of TP, lock in profit above fees
      const breakEvenTriggered = pos.partialTaken || (s.trailingStop && bestPnlPct >= tp * 0.55);
      const effectiveFloor = breakEvenTriggered ? Math.max(FEE_PER_SIDE * 2.4, bestPnlPct - sl * 0.45) : -sl;

      if (rawPnlPct <= effectiveFloor) {
        closeCurrentPosition(
          currentPrice,
          breakEvenTriggered ? 'Parcial 50% + Break-Even' : 'Stop Loss',
          features,
          lastCandle.timeLabel
        );
        return;
      }
      if (rawPnlPct >= tp) {
        closeCurrentPosition(
          currentPrice,
          pos.partialTaken ? 'Parcial 50% + Take Profit' : 'Take Profit',
          features,
          lastCandle.timeLabel
        );
        return;
      }
    }

    // 2. Ask IA v5.0 (Evolved Champion DNA + Strict Q-Table Veto + MLP) for decision
    // Isolate open position strictly to the currently evaluated symbol!
    const posForCurrentSymbol =
      s.openPosition && (!s.openPosition.symbol || s.openPosition.symbol === symbol)
        ? s.openPosition
        : null;
    const decision = decideAction(s.brain, features, posForCurrentSymbol, {
      allowExploration: true,
      regimeFilter: s.regimeFilter,
      dna: s.championDNA?.dna || null,
    });
    const stateKey = `${symbol}_${timeframe}`;
    setMarketPricesBySymbol((prev) => (prev[symbol] === currentPrice ? prev : { ...prev, [symbol]: currentPrice }));
    setAiStateByKey((prev) => ({ ...prev, [stateKey]: { ...decision, symbol, timeframe } }));
    setLastDecision(decision);

    // Log no-entry decision with block reason for auditability (throttled every 15s)
    const auditNow = Date.now();
    if (!s.openPosition && decision.action === 'HOLD' && auditNow - lastAuditPushRef.current > 15000) {
      lastAuditPushRef.current = auditNow;
      fetch(apiUrl('/api/audit/decision'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol,
          timeframe,
          action: 'HOLD',
          reason: decision.reason,
          adx: Number(features.adx.toFixed(1)),
          rsi: Number(features.rsi.toFixed(1)),
          macroPct: Number((features.macroTrend * 100).toFixed(1)),
          volRatio: Number(features.volRatio.toFixed(2)),
        }),
      }).catch(() => {});
    }

    if (!s.botRunning || s.circuitBreakerTripped || s.emergencyStopped) return;

    // 3. Execute entry/exit on candle close OR fast tick mode (with 4s cooldown)
    const now = Date.now();
    const isTurbo = s.speedMode === 'TURBO';
    if (s.openPosition && decision.action === 'CLOSE' && (isCandleClosed || (isTurbo && now - lastTradeAtRef.current > 4000))) {
      lastTradeAtRef.current = now;
      closeCurrentPosition(currentPrice, 'Reversão IA', features, lastCandle.timeLabel);
      return;
    }

    if (!s.openPosition && !orderLockRef.current && (decision.action === 'BUY' || decision.action === 'SELL')) {
      const canEnterTurbo = isTurbo && now - lastTradeAtRef.current > 4000 && decision.confidence >= 25;
      // Live entries must match the closed-candle backtest. Turbo is the only
      // explicit exception and remains opt-in.
      if (isCandleClosed || canEnterTurbo) {
        orderLockRef.current = true;
        lastTradeAtRef.current = now;
        const candidateSide = decision.action === 'BUY' ? 'LONG' : 'SHORT';
        if (s.brokerConnected && s.executeOnBroker && candidateSide === 'SHORT') {
          orderLockRef.current = false;
          setAiGateLog('⚠️ Short bloqueado: o bridge atual usa Binance Spot e não abre posições vendidas.');
          return;
        }
        setAiGateLog(`🤖 Analista 120B auditando Price Action das últimas 12 velas de ${symbol} (${candidateSide})...`);

        // IA v4.0 Gatekeeper: 120B AI approves or vetoes BEFORE sending any order to Binance!
        fetch(apiUrl('/api/ai/decide'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol,
            timeframe,
            candidateSide,
            setupReason: decision.reason,
            quantConfidence: decision.confidence,
            price: currentPrice,
            adx: features.adx.toFixed(1),
            rsi: features.rsi.toFixed(1),
            atrPct: (features.atrPct * 100).toFixed(3),
            macroTrend: (features.macroTrend * 100).toFixed(0) + '%',
            buyPressurePct: orderBook.buyPressurePct,
            recentCandles: updatedCandles.slice(-12),
          }),
        })
          .then((r) => (r.ok ? r.json() : { decision: 'REJECT', sizeMultiplier: 0, confidence: 0, reasoning: 'Servidor do gate indisponível; operação bloqueada.' }))
          .then((gate) => {
            if (gate.decision === 'REJECT') {
              orderLockRef.current = false;
              setAiGateLog(`🚫 Analista 120B VETOU ${candidateSide} em ${symbol}: ${gate.reasoning}`);
              return;
            }

            const finalMult = Math.max(0.5, Math.min(2.0, gate.sizeMultiplier || decision.sizeMultiplier || 1));
            const tierLabel = finalMult >= 1.8 ? 'SNIPER 2.0x' : finalMult >= 1.4 ? 'ALTA 1.5x' : 'NORMAL 1.0x';
            setAiGateLog(`✅ Analista 120B APROVOU ${candidateSide} em ${symbol} (${gate.confidence}% | ${tierLabel}): ${gate.reasoning}`);

            const atrBase = Math.max(0.003, features.atrPct || 0.003);
            const dnaSlMult = s.championDNA?.dna?.slAtrMult || 1.6;
            const dnaTpMult = s.championDNA?.dna?.tpAtrMult || 2.5;
            const slPct = s.useDynamicATR
              ? Math.max(0.0038, Math.min(0.025, atrBase * dnaSlMult))
              : s.stopLossPct / 100;
            const tpPct = s.useDynamicATR
              ? Math.max(0.0065, Math.min(0.045, atrBase * dnaTpMult))
              : s.takeProfitPct / 100;

            const maxNotional = s.balance * ((s.maxPositionLimitPct || 35) / 100);
            const rawNotional = ((s.balance * s.positionSizePct) / 100) * finalMult;
            const notional = Number(Math.max(15, Math.min(maxNotional, rawNotional)).toFixed(2));
            const newPos = {
              symbol,
              side: candidateSide,
              convictionTier: tierLabel,
              entryPrice: currentPrice,
              notional,
              slPct,
              tpPct,
              bestPnlPct: 0,
              entryStateKey: features.stateKey,
              entryVector: features.featureVector,
              entrySignals: { ...features.signals },
              entryTime: lastCandle.timeLabel,
              brokerOrderId: null,
              brokerQty: 0,
            };
            setOpenPosition(newPos);

            if (s.brokerConnected && s.executeOnBroker) {
              const openPayload =
                newPos.side === 'LONG'
                  ? { symbol, side: 'BUY', quoteOrderQty: notional, price: currentPrice }
                  : { symbol, side: 'SELL', quantity: Number((notional / currentPrice).toFixed(5)), price: currentPrice };

              fetch(apiUrl('/api/broker/order'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(openPayload),
              })
                .then((r) => r.json())
                .then((res) => {
                  if (res.ok) {
                    setOpenPosition((prev) =>
                      prev
                        ? {
                            ...prev,
                            entryPrice: res.avgPrice || prev.entryPrice,
                            brokerOrderId: res.orderId,
                            brokerQty: res.executedQty,
                            notional: res.cummulativeQuoteQty || prev.notional,
                          }
                        : null
                    );
                    refreshBrokerBalances();
                  } else {
                    setOpenPosition(null);
                    orderLockRef.current = false;
                    setAiGateLog(`🚫 Ordem não executada: ${res.error || 'falha na corretora'}`);
                  }
                })
                .catch(() => {
                  setOpenPosition(null);
                  orderLockRef.current = false;
                  setAiGateLog('🚫 Ordem não confirmada pela corretora; posição local cancelada.');
                });
            }
          })
          .catch(() => {
            orderLockRef.current = false;
          });
      }
    }
  }, [closeCurrentPosition]);

  // Load historical candles & subscribe to live Binance WebSocket when pair/timeframe changes
  useEffect(() => {
    let isMounted = true;
    let unsubscribe = () => {};

    async function initFeed() {
      setLoadingMarket(true);
      setWsStatus('CONNECTING');
      try {
        const hist = await fetchHistoricalCandles(symbol, timeframe, 180);
        if (!isMounted) return;
        setCandles(hist);
        setLoadingMarket(false);

        // Auto-pretrain on first launch if brain has 0 trades so it starts smart immediately
        if (stateRef.current.brain.totalTrades === 0 && hist.length >= 60) {
          const pre = trainOnHistoricalCandles(stateRef.current.brain, hist, {
            stopLossPct: stateRef.current.stopLossPct / 100,
            takeProfitPct: stateRef.current.takeProfitPct / 100,
            feePerSide: FEE_PER_SIDE,
            initialBalance: stateRef.current.initialBalance,
            positionSizePct: stateRef.current.positionSizePct / 100,
          });
          setBrain(pre.brain);
          if (pre.trades && pre.trades.length > 0) {
            const tagged = pre.trades.map((t) => ({ ...t, symbol, source: 'TREINO' }));
            setTrades((prev) => [...tagged, ...prev].slice(0, 100));
          }
        }

        const initialFeatures = extractMarketFeatures(hist, {
          macroTrend: stateRef.current.macroTrend,
          orderBookImbalance: stateRef.current.orderBookImbalance,
        });
        if (initialFeatures) {
          const curPos = stateRef.current.openPosition;
          const posForChart = curPos && (!curPos.symbol || curPos.symbol === symbol) ? curPos : null;
          const initDec = decideAction(stateRef.current.brain, initialFeatures, posForChart, {
            allowExploration: false,
            regimeFilter: stateRef.current.regimeFilter,
          });
          setMarketPricesBySymbol((prev) => ({ ...prev, [symbol]: hist[hist.length - 1]?.close || prev[symbol] }));
          setAiStateByKey((prev) => ({ ...prev, [`${symbol}_${timeframe}`]: { ...initDec, symbol, timeframe } }));
          setLastDecision(initDec);
        }

        unsubscribe = subscribeLiveKline(
          symbol,
          timeframe,
          (liveCandle) => {
            if (!isMounted) return;
            setCandles((prev) => {
              if (prev.length === 0) return [liveCandle];
              const last = prev[prev.length - 1];
              let next;
              if (last.time === liveCandle.time) {
                next = [...prev.slice(0, -1), liveCandle];
              } else {
                next = [...prev.slice(-179), liveCandle];
              }
              evaluateMarketTick(next, liveCandle.isClosed);
              return next;
            });
          },
          (status) => {
            if (isMounted) setWsStatus(status);
          }
        );
      } catch (err) {
        console.error('Market feed error:', err);
        if (isMounted) {
          setWsStatus('ERROR');
          setLoadingMarket(false);
        }
      }
    }

    initFeed();
    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [symbol, timeframe, evaluateMarketTick]);

  // Poll Order Book Imbalance (5s) & Multi-Timeframe 15m Macro Trend (30s)
  useEffect(() => {
    let active = true;
    const pollBook = async () => {
      try {
        const ob = await fetchOrderBookImbalance(symbol);
        if (active) setOrderBook(ob);
      } catch {
        // ignore transient network errors
      }
    };
    const pollMacro = async () => {
      try {
        const [mt, t4h, btcCandles] = await Promise.all([
          fetchMacroTrend(symbol, timeframe === '15m' ? '1h' : '15m'),
          fetchMacro4hTrend(symbol),
          fetchHistoricalCandles('BTCUSDT', '15m', 4),
        ]);
        if (active) {
          setMacroTrend(mt);
          setTrend4h(t4h);
          if (btcCandles && btcCandles.length >= 2) {
            const prev = btcCandles[btcCandles.length - 2].close;
            const cur = btcCandles[btcCandles.length - 1].close;
            setBtcMomentum(prev > 0 ? (cur - prev) / prev : 0);
          }
        }
      } catch {
        // ignore
      }
    };

    pollBook();
    pollMacro();
    const tBook = setInterval(pollBook, 5000);
    const tMacro = setInterval(pollMacro, 30000);
    return () => {
      active = false;
      clearInterval(tBook);
      clearInterval(tMacro);
    };
  }, [symbol, timeframe]);

  // Export / Import Trained Brain JSON
  const handleExportBrain = () => {
    const json = exportBrainJSON(brain);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `DCG_Quant_AI_Brain_Gen${brain.generation}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportBrain = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const loaded = importBrainJSON(String(reader.result));
        setBrain(loaded);
        alert(`Cérebro importado com sucesso! Geração #${loaded.generation} (${loaded.totalTrades} operações).`);
      } catch (err) {
        alert('Falha ao importar cérebro: ' + err.message);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Fast Historical Backtest Training (500 real candles from Binance)
  const handleFastTrain = async () => {
    setIsTraining(true);
    setTrainingSummary(null);
    try {
      const hist500 = await fetchHistoricalCandles(symbol, timeframe, 500);
      const result = trainOnHistoricalCandles(brain, hist500, {
        stopLossPct: stopLossPct / 100,
        takeProfitPct: takeProfitPct / 100,
        useDynamicATR,
        regimeFilter,
        feePerSide: FEE_PER_SIDE,
        initialBalance,
        positionSizePct: positionSizePct / 100,
      });
      setBrain(result.brain);
      if (result.blindMetrics) setBlindMetrics(result.blindMetrics);
      const tagged = (result.trades || []).map((t) => ({
        ...t,
        id: `${Date.now()}-${t.id}`,
        symbol,
        source: 'TREINO',
      }));
      if (tagged.length > 0) {
        setTrades((prev) => [...tagged, ...prev].slice(0, 120));
      }
      const latestExps = result.brain.neuralNet?.replayBuffer?.slice(-Math.max(1, result.tradesCount)) || [];
      syncMemoryToDisk(result.brain, tagged, latestExps);
      if (result.equityCurve && result.equityCurve.length > 1) {
        setEquityHistory(
          result.equityCurve.slice(-40).map((pt) => ({ label: `T${pt.step}`, equity: pt.equity }))
        );
      }
      setTrainingSummary({
        trades: result.tradesCount,
        finalBalance: result.finalBalance,
        pnlPct: ((result.finalBalance - initialBalance) / initialBalance) * 100,
        statesCount: Object.keys(result.brain.qTable).length,
      });
    } catch (err) {
      alert('Erro ao buscar histórico para treino: ' + err.message);
    } finally {
      setIsTraining(false);
    }
  };

  // Continuous Multi-Pair Auto-Learning Loop
  useEffect(() => {
    if (!continuousTrain) {
      setContinuousStatus('');
      return;
    }

    let cancelled = false;
    let cycleIdx = 0;
    const combos = [
      { sym: 'ETHUSDT', tf: '15m' },
      { sym: 'SOLUSDT', tf: '15m' },
      { sym: 'BNBUSDT', tf: '15m' },
      { sym: 'ETHUSDT', tf: '1h' },
      { sym: 'SOLUSDT', tf: '1h' },
      { sym: 'BNBUSDT', tf: '1h' },
    ];

    async function runCycle() {
      if (cancelled) return;
      const target = combos[cycleIdx % combos.length];
      cycleIdx++;
      setContinuousStatus(`Treinando em ${target.sym} (${target.tf}) — 500 velas reais...`);
      try {
        const hist = await fetchHistoricalCandles(target.sym, target.tf, 500);
        if (cancelled) return;
        const s = stateRef.current;
        const res = trainOnHistoricalCandles(s.brain, hist, {
          stopLossPct: s.stopLossPct / 100,
          takeProfitPct: s.takeProfitPct / 100,
          useDynamicATR: s.useDynamicATR,
          regimeFilter: s.regimeFilter,
          feePerSide: FEE_PER_SIDE,
          initialBalance: s.initialBalance,
          positionSizePct: s.positionSizePct / 100,
        });
        setBrain(res.brain);
        if (res.blindMetrics) setBlindMetrics(res.blindMetrics);
        const tagged = (res.trades || []).slice(0, 10).map((t) => ({
          ...t,
          id: `${Date.now()}-${target.sym}-${t.id}`,
          symbol: target.sym,
          source: 'TREINO',
        }));
        if (tagged.length > 0) {
          setTrades((prev) => [...tagged, ...prev].slice(0, 120));
        }
        const latestExps = res.brain.neuralNet?.replayBuffer?.slice(-Math.max(1, res.tradesCount)) || [];
        syncMemoryToDisk(res.brain, tagged, latestExps);
        setContinuousStatus(
          `Ciclo ${cycleIdx} (${target.sym} ${target.tf}): +${res.tradesCount} operações aprendidas | Geração #${res.brain.generation}`
        );
      } catch {
        setContinuousStatus(`Aguardando próximo ciclo (${target.sym})...`);
      }
    }

    runCycle();
    const timer = setInterval(runCycle, 4500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [continuousTrain]);

  // Broker (Binance Testnet / Live) helpers
  const refreshBrokerBalances = async () => {
    try {
      const [accRes, ordRes] = await Promise.all([
        fetch(apiUrl('/api/broker/account')).then((r) => (r.ok ? r.json() : null)),
        fetch(apiUrl('/api/broker/orders')).then((r) => (r.ok ? r.json() : null)),
      ]);
      if (accRes && accRes.ok && accRes.balances) {
        setBrokerBalances(accRes.balances);
      }
      if (ordRes && ordRes.ok && ordRes.orders) {
        setBrokerOrders(ordRes.orders);
      }
    } catch {
      // ignore background refresh errors
    }
  };

  const handleConnectBroker = async (e) => {
    e.preventDefault();
    setBrokerLoading(true);
    setBrokerError('');
    try {
      const res = await fetch(apiUrl('/api/broker/connect'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          environment: brokerEnv,
          apiKey: brokerKey,
          apiSecret: brokerSecret,
          confirmLivePhrase: brokerEnv === 'LIVE' ? confirmLivePhrase : '',
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        throw new Error(data.error || 'Falha ao conectar na corretora.');
      }
      setBrokerConnected(true);
      setBrokerBalances(data.balances || []);
    } catch (err) {
      setBrokerError(err.message || 'Erro de conexão com o servidor da corretora.');
      setBrokerConnected(false);
    } finally {
      setBrokerLoading(false);
    }
  };

  const handleDisconnectBroker = async () => {
    await fetch(apiUrl('/api/broker/disconnect'), { method: 'POST' }).catch(() => {});
    setBrokerConnected(false);
    setBrokerBalances([]);
  };

  const handleResetBrain = () => {
    const fresh = resetBrainStorage();
    setBrain(fresh);
    setTrainingSummary(null);
    fetch(apiUrl('/api/memory/reset'), { method: 'POST' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.diskStats) setDiskStats(d.diskStats);
      })
      .catch(() => {});
  };

  const handleResetAccount = () => {
    setBalance(initialBalance);
    try { localStorage.setItem('alphabot_sim_balance', String(initialBalance)); } catch {}
    setOpenPosition(null);
    setTrades([]);
    setEquityHistory([{ label: 'Início', equity: initialBalance }]);
    setCircuitBreakerTripped(false);
  };

  // Live Multi-Pair Scanner: watches champion pairs (ETH, SOL, BNB) every 15s and auto-switches when a setup fires
  useEffect(() => {
    const championPairs = ['ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'BTCUSDT', 'XRPUSDT'];
    let cancelled = false;

    async function scanChampions() {
      const s = stateRef.current;
      if (cancelled || !s.botRunning || s.openPosition || orderLockRef.current || s.circuitBreakerTripped || s.emergencyStopped) return;

      for (const sym of championPairs) {
        if (cancelled || stateRef.current.openPosition || orderLockRef.current) return;
        try {
          const [hist, mt, t4h] = await Promise.all([
            fetchHistoricalCandles(sym, timeframe, 80),
            fetchMacroTrend(sym, timeframe === '15m' ? '1h' : '15m'),
            fetchMacro4hTrend(sym),
          ]);
          const f = extractMarketFeatures(hist, {
            macroTrend: mt,
            trend4h: t4h,
            orderBookImbalance: 0,
            btcMomentum: stateRef.current.btcMomentum,
          });
          if (!f) continue;
          const dec = decideAction(stateRef.current.brain, f, null, {
            allowExploration: false,
            regimeFilter: stateRef.current.regimeFilter,
            dna: stateRef.current.championDNA?.dna || null,
          });
          if (dec.action === 'BUY' || dec.action === 'SELL') {
            orderLockRef.current = true;
            const candidateSide = dec.action === 'BUY' ? 'LONG' : 'SHORT';
            if (stateRef.current.brokerConnected && stateRef.current.executeOnBroker && candidateSide === 'SHORT') {
              orderLockRef.current = false;
              setScannerStatus('⚠️ Short bloqueado no bridge Spot; aguardando uma compra válida.');
              continue;
            }
            setAiGateLog(`🤖 Analista IA auditando gatilho do Scanner em ${sym} (${candidateSide})...`);

            // IA v4.1: Multi-Pair Scanner ALSO passes through the Price Action Analyst before ordering!
            const gate = await fetch(apiUrl('/api/ai/decide'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                symbol: sym,
                timeframe,
                candidateSide,
                setupReason: dec.reason,
                quantConfidence: dec.confidence,
                price: f.price,
                adx: f.adx.toFixed(1),
                rsi: f.rsi.toFixed(1),
                atrPct: (f.atrPct * 100).toFixed(3),
                macroTrend: (f.macroTrend * 100).toFixed(0) + '%',
                buyPressurePct: 50,
                recentCandles: hist.slice(-12),
              }),
            })
              .then((r) => (r.ok ? r.json() : { decision: 'REJECT', sizeMultiplier: 0, confidence: 0, reasoning: 'Servidor do gate indisponível; operação bloqueada.' }))
              .catch(() => ({ decision: 'REJECT', sizeMultiplier: 0, confidence: 0, reasoning: 'Gate IA indisponível; operação bloqueada.' }));

            if (gate.decision === 'REJECT') {
              orderLockRef.current = false;
              setAiGateLog(`🚫 Analista IA VETOU ${candidateSide} em ${sym}: ${gate.reasoning}`);
              continue;
            }

            const finalMult = Math.max(0.5, Math.min(2.0, gate.sizeMultiplier || dec.sizeMultiplier || 1));
            const tierLabel = finalMult >= 1.8 ? 'SNIPER 2.0x' : finalMult >= 1.4 ? 'ALTA 1.5x' : 'NORMAL 1.0x';
            setAiGateLog(`✅ Analista IA APROVOU ${candidateSide} em ${sym} (${gate.confidence}% | ${tierLabel}): ${gate.reasoning}`);
            setScannerStatus(`🎯 [${tierLabel}] ${candidateSide} em ${sym} (${timeframe}) — Ordem Binance enviada!`);
            if (sym !== symbol) setSymbol(sym);
            const atrBase = Math.max(0.003, f.atrPct || 0.003);
            const dnaSlMult = stateRef.current.championDNA?.dna?.slAtrMult || 1.6;
            const dnaTpMult = stateRef.current.championDNA?.dna?.tpAtrMult || 2.5;
            const slPct = stateRef.current.useDynamicATR
              ? Math.max(0.0038, Math.min(0.025, atrBase * dnaSlMult))
              : stateRef.current.stopLossPct / 100;
            const tpPct = stateRef.current.useDynamicATR
              ? Math.max(0.0065, Math.min(0.045, atrBase * dnaTpMult))
              : stateRef.current.takeProfitPct / 100;
            const maxNotional = stateRef.current.balance * ((stateRef.current.maxPositionLimitPct || 35) / 100);
            const rawNotional = ((stateRef.current.balance * stateRef.current.positionSizePct) / 100) * finalMult;
            const notional = Number(Math.max(15, Math.min(maxNotional, rawNotional)).toFixed(2));
            const newPos = {
              symbol: sym,
              side: candidateSide,
              convictionTier: tierLabel,
              entryPrice: f.price,
              notional,
              slPct,
              tpPct,
              bestPnlPct: 0,
              entryStateKey: f.stateKey,
              entryVector: f.featureVector,
              entrySignals: { ...f.signals },
              entryTime: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
              brokerOrderId: null,
              brokerQty: 0,
            };
            setOpenPosition(newPos);

            if (stateRef.current.brokerConnected && stateRef.current.executeOnBroker) {
              const openPayload =
                newPos.side === 'LONG'
                  ? { symbol: sym, side: 'BUY', quoteOrderQty: notional, price: f.price }
                  : { symbol: sym, side: 'SELL', quantity: Number((notional / f.price).toFixed(5)), price: f.price };
              fetch(apiUrl('/api/broker/order'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(openPayload),
              })
                .then((r) => r.json())
                .then((res) => {
                  if (res.ok) {
                    setOpenPosition((prev) =>
                      prev
                        ? {
                            ...prev,
                            entryPrice: res.avgPrice || prev.entryPrice,
                            brokerOrderId: res.orderId,
                            brokerQty: res.executedQty,
                            notional: res.cummulativeQuoteQty || prev.notional,
                          }
                        : null
                    );
                    refreshBrokerBalances();
                  } else {
                    setOpenPosition(null);
                    orderLockRef.current = false;
                    setScannerStatus(`🚫 Ordem não executada: ${res.error || 'falha na corretora'}`);
                  }
                })
                .catch(() => {
                  setOpenPosition(null);
                  orderLockRef.current = false;
                  setScannerStatus('🚫 Ordem não confirmada; posição local cancelada.');
                });
            }
            return;
          }
        } catch {
          // skip transient error
        }
      }
      if (!cancelled) {
        setScannerStatus(`Scanner ativo (${new Date().toLocaleTimeString('pt-BR')}): ETH · SOL · BNB · BTC · XRP`);
      }
    }

    const timer = setInterval(scanChampions, 15000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [timeframe, symbol]);

  // Dynamic Pair Auto-Ranking from trades
  const pairRanking = useMemo(() => {
    const map = {};
    for (const p of SUPPORTED_PAIRS) {
      map[p.symbol] = { symbol: p.symbol, wins: 0, losses: 0, pnl: 0 };
    }
    for (const t of trades) {
      const sym = t.symbol || symbol;
      if (!map[sym]) map[sym] = { symbol: sym, wins: 0, losses: 0, pnl: 0 };
      if (t.pnlUsd > 0) map[sym].wins++;
      else map[sym].losses++;
      map[sym].pnl += Number(t.pnlUsd || 0);
    }
    return Object.values(map)
      .map((r) => {
        const total = r.wins + r.losses;
        const wr = total > 0 ? (r.wins / total) * 100 : 0;
        const status = total < 8 ? 'TESTANDO' : wr >= 55 ? 'CAMPEÃO' : 'PAUSADO';
        return { ...r, total, wr, status };
      })
      .sort((a, b) => b.wr - a.wr);
  }, [trades, symbol]);

  // Derived chart data (last 70 candles + EMA9 + EMA21)
  const chartData = useMemo(() => {
    if (candles.length === 0) return [];
    const closes = candles.map((c) => c.close);
    const ema9 = calcEMASeries(closes, 9);
    const ema21 = calcEMASeries(closes, 21);
    return candles.slice(-70).map((c, idx) => {
      const realIdx = candles.length - Math.min(70, candles.length) + idx;
      return {
        time: c.timeLabel,
        price: c.close,
        ema9: Number(ema9[realIdx]?.toFixed(4)),
        ema21: Number(ema21[realIdx]?.toFixed(4)),
      };
    });
  }, [candles]);

  const currentPrice = candles.length > 0 ? candles[candles.length - 1].close : 0;
  const currentFeatures = useMemo(
    () => extractMarketFeatures(candles, { macroTrend, orderBookImbalance: orderBook.imbalance }),
    [candles, macroTrend, orderBook.imbalance]
  );

  // Isolated Panel ViewModel per (symbol, timeframe) — prevents cross-symbol leaking!
  const panelView = useMemo(() => {
    const key = `${symbol}_${timeframe}`;
    const activePositionForSymbol =
      openPosition && (!openPosition.symbol || openPosition.symbol === symbol) ? openPosition : null;
    const otherOpenPosition =
      openPosition && openPosition.symbol && openPosition.symbol !== symbol ? openPosition : null;
    const ai = aiStateByKey[key] || {
      action: 'HOLD',
      confidence: 0,
      reason: `Aguardando leitura de ${symbol} (${timeframe})...`,
    };
    const openPosSymbol = openPosition?.symbol || symbol;
    const openPosLivePrice = openPosition
      ? (openPosSymbol === symbol ? currentPrice : (marketPricesBySymbol[openPosSymbol] ?? null))
      : null;
    return { activePositionForSymbol, otherOpenPosition, ai, openPosSymbol, openPosLivePrice };
  }, [symbol, timeframe, openPosition, aiStateByKey, currentPrice, marketPricesBySymbol]);

  // Live unrealized PnL using ONLY the open position's own symbol price (never cross-symbol!)
  const unrealizedPnl = useMemo(() => {
    if (!openPosition) return { usd: 0, pct: 0, mismatchSymbol: null, livePrice: null };
    const px = panelView.openPosLivePrice;
    if (!px || (openPosition.symbol && openPosition.symbol !== symbol && !marketPricesBySymbol[openPosition.symbol])) {
      return { usd: 0, pct: 0, mismatchSymbol: openPosition.symbol || null, livePrice: null };
    }
    const rawPct =
      openPosition.side === 'LONG'
        ? (px - openPosition.entryPrice) / openPosition.entryPrice
        : (openPosition.entryPrice - px) / openPosition.entryPrice;
    const netPct = rawPct - FEE_PER_SIDE * 2;
    return {
      usd: openPosition.notional * netPct,
      pct: netPct * 100,
      mismatchSymbol: openPosition.symbol && openPosition.symbol !== symbol ? openPosition.symbol : null,
      livePrice: px,
    };
  }, [openPosition, panelView.openPosLivePrice, symbol, marketPricesBySymbol]);

  const winRate = brain.totalTrades > 0 ? (brain.wins / brain.totalTrades) * 100 : 0;
  const filteredBrokerOrders = useMemo(
    () => brokerOrders.filter((o) => (o.timeRaw || 0) >= binanceCutoffTs),
    [brokerOrders, binanceCutoffTs]
  );

  // Real Binance-style ledger: Base ($1,000) + Sum(Wins) - Sum(Losses)
  const bankLedger = useMemo(() => {
    const useBinance = brokerConnected && filteredBrokerOrders.length > 0;
    const sourceList = useBinance
      ? filteredBrokerOrders
      : trades.filter((t) => t.source !== 'TREINO');

    let grossWinsUsd = 0;
    let grossLossesUsd = 0;
    for (const item of sourceList) {
      const p = Number(item.pnlUsd || 0);
      if (p >= 0) grossWinsUsd += p;
      else grossLossesUsd += Math.abs(p);
    }
    if (!useBinance && sourceList.length === 0 && balance !== initialBalance) {
      const diff = balance - initialBalance;
      if (diff >= 0) grossWinsUsd = diff;
      else grossLossesUsd = Math.abs(diff);
    }
    const netRealizedUsd = grossWinsUsd - grossLossesUsd;
    const baseEquity = useBinance
      ? initialBalance + netRealizedUsd
      : balance;
    const totalEquity = baseEquity + unrealizedPnl.usd;
    const totalPnlUsd = totalEquity - initialBalance;
    const totalPnlPct = (totalPnlUsd / (initialBalance || 1)) * 100;

    return {
      mode: useBinance ? 'BINANCE' : 'SIMULADO',
      count: sourceList.length,
      grossWinsUsd: Number(grossWinsUsd.toFixed(2)),
      grossLossesUsd: Number(grossLossesUsd.toFixed(2)),
      netRealizedUsd: Number(netRealizedUsd.toFixed(2)),
      totalEquity: Number(totalEquity.toFixed(2)),
      totalPnlUsd: Number(totalPnlUsd.toFixed(2)),
      totalPnlPct: Number(totalPnlPct.toFixed(2)),
    };
  }, [brokerConnected, filteredBrokerOrders, trades, initialBalance, balance, unrealizedPnl.usd]);

  const liveEquity = bankLedger.totalEquity;
  const dayPnlUsd = bankLedger.totalPnlUsd;
  const dayPnlPct = bankLedger.totalPnlPct;
  const binanceWins = filteredBrokerOrders.filter((o) => o.outcome === 'SUCESSO').length;
  const binanceLosses = filteredBrokerOrders.filter((o) => o.outcome === 'PERDEU').length;
  const binanceWinRate = filteredBrokerOrders.length > 0 ? (binanceWins / filteredBrokerOrders.length) * 100 : 0;
  const qStatesCount = Object.keys(brain.qTable).length;

  const handleArchiveBinanceScore = async () => {
    const netUsd = filteredBrokerOrders.reduce((acc, o) => acc + Number(o.pnlUsd || 0), 0);
    try {
      const res = await fetch(apiUrl('/api/broker/archive-score'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: `Placar DNA #${championDNA?.generation || '?'} (${new Date().toLocaleDateString('pt-BR')})`,
          total: filteredBrokerOrders.length,
          wins: binanceWins,
          losses: binanceLosses,
          winRate: Number(binanceWinRate.toFixed(1)),
          netUsd: Number(netUsd.toFixed(2)),
          dnaGeneration: championDNA?.generation || null,
        }),
      });
      const data = await res.json();
      if (data && data.ok && Array.isArray(data.archives)) {
        setScorecardArchives(data.archives);
      }
    } catch {
      // ignore
    }
    const nowTs = Date.now();
    setBinanceCutoffTs(nowTs);
    localStorage.setItem('alphabot_binance_cutoff', String(nowTs));
    setAiGateLog(`📦 Placar anterior arquivado (${filteredBrokerOrders.length} trades). Novo placar só deve ser comparado após 30+ trades.`);
  };

  // Daily Gains Table from Real Binance Orders (Testnet / Live)
  const dailyBinanceStats = useMemo(() => {
    const byDay = {};
    for (const o of filteredBrokerOrders) {
      const ts = Number(o.time || o.transactTime || o.updateTime || Date.now());
      const d = new Date(ts);
      const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const label = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
      if (!byDay[dayKey]) {
        byDay[dayKey] = { dayKey, label, trades: 0, wins: 0, losses: 0, grossWins: 0, grossLosses: 0, netUsd: 0 };
      }
      const row = byDay[dayKey];
      const pnl = Number(o.pnlUsd || 0);
      row.trades++;
      if (pnl >= 0) {
        row.wins++;
        row.grossWins += pnl;
      } else {
        row.losses++;
        row.grossLosses += Math.abs(pnl);
      }
      row.netUsd += pnl;
    }
    const asc = Object.values(byDay).sort((a, b) => a.dayKey.localeCompare(b.dayKey));
    let runningEq = initialBalance;
    for (const r of asc) {
      runningEq += r.netUsd;
      r.winRate = r.trades > 0 ? Number(((r.wins / r.trades) * 100).toFixed(1)) : 0;
      r.pf = r.grossLosses > 0 ? Number((r.grossWins / r.grossLosses).toFixed(2)) : r.grossWins > 0 ? 5.0 : 0;
      r.netPct = Number(((r.netUsd / (initialBalance || 1)) * 100).toFixed(2));
      r.cumEquity = Number(runningEq.toFixed(2));
    }
    return asc.reverse();
  }, [filteredBrokerOrders, initialBalance]);

  const localAudit = useMemo(
    () => {
      const binanceCount = filteredBrokerOrders.length;
      const binancePF = bankLedger.grossLossesUsd > 0
        ? bankLedger.grossWinsUsd / bankLedger.grossLossesUsd
        : bankLedger.grossWinsUsd > 0
          ? 5.0
          : 0;
      return analyzePerformanceLocally({
        brain,
        trades,
        blindMetrics,
        config: { regimeFilter, useDynamicATR, stopLossPct, takeProfitPct },
        liveStats: { binanceTotal: binanceCount, binancePF },
      });
    },
    [brain, trades, blindMetrics, regimeFilter, useDynamicATR, stopLossPct, takeProfitPct, filteredBrokerOrders.length, bankLedger.grossWinsUsd, bankLedger.grossLossesUsd]
  );

  const handleApplyCoachSettings = () => {
    const rec = localAudit.recommendedSettings;
    if (rec.regimeFilter !== undefined) setRegimeFilter(rec.regimeFilter);
    if (rec.useDynamicATR !== undefined) setUseDynamicATR(rec.useDynamicATR);
    if (rec.stopLossPct !== undefined) setStopLossPct(rec.stopLossPct);
    if (rec.takeProfitPct !== undefined) setTakeProfitPct(rec.takeProfitPct);
  };

  const handleAskMetaLlama = async () => {
    setMetaCoachLoading(true);
    setMetaCoachError('');
    try {
      if (groqApiKey.trim()) {
        localStorage.setItem('alphabot_groq_key', groqApiKey.trim());
      }
      const reply = await askMetaLlamaSupervisor(groqApiKey, {
        symbol,
        timeframe,
        brain,
        audit: localAudit,
        blindMetrics,
        recentTrades: trades,
      });
      setMetaCoachReply(reply);
    } catch (err) {
      setMetaCoachError(err.message || 'Erro ao consultar Meta Llama 3.3.');
    } finally {
      setMetaCoachLoading(false);
    }
  };

  // Detect local backend OR auto-discover PC Bridge (Wi-Fi / Tailscale) so Android APK comes pre-connected to Binance + D:
  useEffect(() => {
    async function initBridge() {
      if (!isLocalHost()) {
        for (const base of PC_BRIDGE_CANDIDATES) {
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 2500);
            const res = await fetch(`${base}/api/broker/status`, { signal: ctrl.signal });
            clearTimeout(timer);
            if (res.ok) {
              apiBaseRef.current = base;
              break;
            }
          } catch {
            // try next candidate
          }
        }
      }

      fetch(apiUrl('/api/supervisor/status'))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d && d.configured) setServerLlamaReady(true);
        })
        .catch(() => {});

      fetch(apiUrl('/api/broker/status'))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d) {
            if (d.emergencyStopped) {
              setEmergencyStopped(true);
              setBotRunning(false);
            }
            if (d.connected) {
              setBrokerConnected(true);
              setBrokerEnv(d.environment || 'TESTNET');
              refreshBrokerBalances();
            }
          }
        })
        .catch(() => {});

      fetch(apiUrl('/api/broker/archives'))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d && d.ok && Array.isArray(d.archives)) setScorecardArchives(d.archives);
        })
        .catch(() => {});

      fetch(apiUrl('/api/audit/decisions'))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const list = d?.logs || d?.decisions;
          if (d && d.ok && Array.isArray(list)) setAuditDecisions(list.slice().reverse());
        })
        .catch(() => {});

      fetch(apiUrl('/api/ai/rules'))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d && Array.isArray(d.rules)) setSemanticRules(d.rules);
        })
        .catch(() => {});

      fetch(apiUrl('/api/evolution/dna'))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d && d.ok && d.dna) setChampionDNA(d);
        })
        .catch(() => {});

      fetch(apiUrl('/api/memory/load'))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!d || !d.ok) return;
          if (d.diskStats) setDiskStats(d.diskStats);
          if (d.brain && d.brain.version === 3 && d.brain.totalTrades >= stateRef.current.brain.totalTrades) {
            setBrain(d.brain);
          }
          if (Array.isArray(d.recentTrades) && d.recentTrades.length > 0) {
            setTrades((prev) => (prev.length === 0 ? d.recentTrades : prev));
          }
        })
        .catch(() => {});
    }

    initBridge();
  }, [apiUrl]);

  // Auto-refresh real Binance orders, balances & audit decisions
  useEffect(() => {
    fetch(apiUrl('/api/risk/config'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dailyMaxLossPct,
        maxDrawdownPct: maxDrawdownLimitPct,
        maxPositionPct: maxPositionLimitPct,
      }),
    }).catch(() => {});
  }, [dailyMaxLossPct, maxDrawdownLimitPct, maxPositionLimitPct, apiUrl]);

  useEffect(() => {
    refreshBrokerBalances();
    const refreshAudit = () => {
      if (bottomTab === 'audit') {
        fetch(apiUrl('/api/audit/decisions'))
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            const list = d?.logs || d?.decisions;
            if (d && d.ok && Array.isArray(list)) setAuditDecisions(list.slice().reverse());
          })
          .catch(() => {});
        fetch(apiUrl('/api/ai/veto-scorecard'))
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => {
            if (d && d.ok) setVetoScorecard(d);
          })
          .catch(() => {});
      }
    };
    const refreshDuel = () => {
      fetch(apiUrl('/api/duel/scoreboard'))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d && d.ok) setDuelData(d);
        })
        .catch(() => {});
    };
    refreshAudit();
    refreshDuel();
    const t = setInterval(() => {
      refreshBrokerBalances();
      refreshAudit();
      refreshDuel();
    }, 10000);
    return () => clearInterval(t);
  }, [bottomTab, brokerConnected, apiUrl]);

  // Auto-watch: Supervisor audits performance every 200 trades (preserves Groq quota for live Binance decisions)
  useEffect(() => {
    if (!autoMetaWatch || metaCoachLoading) return;
    if (!serverLlamaReady && !groqApiKey.trim()) return;
    if (brain.totalTrades >= 200 && brain.totalTrades - lastMetaAuditTradesRef.current >= 200) {
      lastMetaAuditTradesRef.current = brain.totalTrades;
      handleAskMetaLlama();
    }
  }, [brain.totalTrades, autoMetaWatch, serverLlamaReady, groqApiKey]);

  const handleRunGeneticEvolution = async () => {
    setEvolvingDNA(true);
    setAiGateLog('🧬 Executando Evolução Genética rigorosa (18.000 velas reais | Split 60% Treino / 20% Validação / 20% Teste Travado)...');
    try {
      const res = await fetch(apiUrl('/api/evolution/run'), { method: 'POST' });
      const data = await res.json();
      if (data && data.ok) {
        setChampionDNA(data);
        const vm = data.validationMetrics || data.valMetrics || data.blindMetrics;
        const lm = data.lockedTestMetrics;
        const lockedTxt = lm ? ` | Teste Travado 20%: ${lm.trades}t, ${lm.winRate}% WR, PF ${lm.profitFactor}, ${lm.netPct >= 0 ? '+' : ''}${lm.netPct}%` : '';
        setAiGateLog(
          data.improved
            ? `🧬 NOVO DNA #${data.generation}! Validação 20%: ${vm?.trades}t, ${vm?.winRate}% WR, PF ${vm?.profitFactor}${lockedTxt}`
            : `🧬 DNA #${data.generation} mantido. Validação 20%: ${vm?.trades}t, ${vm?.winRate}% WR, PF ${vm?.profitFactor}${lockedTxt}`
        );
      }
    } catch {
      setAiGateLog('Erro ao rodar evolução genética no servidor.');
    } finally {
      setEvolvingDNA(false);
    }
  };

  const handleEmergencyToggle = async () => {
    if (!emergencyStopped) {
      setBotRunning(false);
      setContinuousTrain(false);
      setEmergencyStopped(true);
      await fetch(apiUrl('/api/emergency/stop'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Botão de Emergência acionado pelo usuário' }),
      }).catch(() => {});
      setAiGateLog('🛑 EMERGÊNCIA ATIVADA: Robô pausado e envio de ordens bloqueado no servidor (HTTP 423).');
    } else {
      await fetch(apiUrl('/api/emergency/resume'), { method: 'POST' }).catch(() => {});
      setEmergencyStopped(false);
      setAiGateLog('✅ Trava de emergência liberada. Clique em Iniciar Robô quando desejar retomar.');
    }
  };

  const handleCompareTimeframes = async () => {
    setComparingTf(true);
    try {
      const res = await fetch(apiUrl('/api/evolution/compare-tf'), { method: 'POST' });
      const data = await res.json();
      if (data && data.ok) setTfComparison(data);
    } catch {
      // ignore
    } finally {
      setComparingTf(false);
    }
  };

  const handleRunParityCheck = async () => {
    try {
      const res = await fetch(apiUrl('/api/parity'));
      const data = await res.json();
      if (data && data.ok) setParityResult(data);
    } catch {
      // ignore
    }
  };

  const handleSendTelegram = async () => {
    setTgStatus('Enviando...');
    try {
    const msg = `*DCG Quant AI (${symbol} ${timeframe})*\nGeração #${brain.generation} | Win Rate: ${localAudit.winRate}%\nProfit Factor: ${localAudit.profitFactor} | Drawdown Cego: ${localAudit.maxDrawdownPct}%\nProntidão p/ Real: ${localAudit.readinessScore}%`;
      await sendTelegramAlert(tgToken, tgChatId, msg);
      setTgStatus('Alerta enviado para seu Telegram!');
    } catch (err) {
      setTgStatus('Erro: ' + err.message);
    }
  };

  const formatUSD = (v) =>
    Number(v || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const formatPrice = (v) => {
    const num = Number(v || 0);
    if (num >= 100) return num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return num.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-3 md:p-6 font-sans">
      <div className="max-w-7xl mx-auto space-y-5">

        {/* TOP HEADER */}
        <header className="bg-slate-900/90 border border-slate-800 rounded-3xl p-4 md:p-5 shadow-xl flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${
                wsStatus === 'CONNECTED'
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
              }`}>
                <Radio className={`w-3 h-3 ${wsStatus === 'CONNECTED' ? 'animate-pulse' : ''}`} />
                {wsStatus === 'CONNECTED' ? 'Mercado Ao Vivo (Binance)' : wsStatus}
              </span>
              <span className="text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                Paper Trading (Simulado)
              </span>
              <span className="text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-purple-500/15 text-purple-300 border border-purple-500/30">
                IA v5.0: DNA Genético #{championDNA?.generation || 4} + Q-Table Rígida + 120B
              </span>
            </div>
            <h1 className="text-2xl md:text-3xl font-black tracking-tight text-white flex items-center gap-2">
              <Brain className="w-7 h-7 text-emerald-400" />
              DCG <span className="text-emerald-400">Quant AI</span>
            </h1>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              disabled={!!openPosition}
              className="bg-slate-950 border border-slate-700 text-white text-xs font-bold px-3 py-2.5 rounded-2xl focus:outline-none focus:border-emerald-500 disabled:opacity-50"
            >
              {SUPPORTED_PAIRS.map((p) => (
                <option key={p.symbol} value={p.symbol}>{p.label}</option>
              ))}
            </select>

            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value)}
              className="bg-slate-950 border border-slate-700 text-white text-xs font-semibold px-3 py-2.5 rounded-2xl focus:outline-none focus:border-emerald-500"
            >
              {TIMEFRAMES.map((tf) => (
                <option key={tf.id} value={tf.id}>{tf.label}</option>
              ))}
            </select>

            <select
              value={speedMode}
              onChange={(e) => setSpeedMode(e.target.value)}
              className="bg-slate-950 border border-amber-500/40 text-amber-300 text-xs font-bold px-3 py-2.5 rounded-2xl focus:outline-none focus:border-amber-400"
              title="Velocidade de operação do robô"
            >
              <option value="TURBO">⚡ Scalping Rápido (Ticks)</option>
              <option value="CANDLE">🕒 Normal (Por Vela)</option>
            </select>

            <button
              onClick={() => {
                if (circuitBreakerTripped) setCircuitBreakerTripped(false);
                setBotRunning(!botRunning);
              }}
              className={`px-4 py-2.5 rounded-2xl text-xs font-bold flex items-center gap-2 transition shadow-md ${
                botRunning
                  ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                  : 'bg-rose-500/20 border border-rose-500 text-rose-300 hover:bg-rose-500/30'
              }`}
            >
              {botRunning ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {botRunning ? 'Robô Ativo (Pausar)' : 'Iniciar Robô Autônomo'}
            </button>

            <button
              onClick={handleEmergencyToggle}
              className={`px-3.5 py-2.5 rounded-2xl text-xs font-black flex items-center gap-1.5 transition border ${
                emergencyStopped
                  ? 'bg-amber-500 text-slate-950 border-amber-300 animate-pulse'
                  : 'bg-rose-600 hover:bg-rose-500 text-white border-rose-400 shadow-md shadow-rose-900/40'
              }`}
              title="Trava de emergência: para o robô e bloqueia todas as ordens no servidor imediatamente"
            >
              <ShieldAlert className="w-4 h-4" />
              {emergencyStopped ? 'Liberar Emergência' : 'PARAR TUDO'}
            </button>

            <button
              onClick={handleRunGeneticEvolution}
              disabled={evolvingDNA}
              className="px-3.5 py-2.5 rounded-2xl text-xs font-bold bg-teal-600 hover:bg-teal-500 text-white flex items-center gap-1.5 transition disabled:opacity-50"
              title="Evolução Genética 60/20/20 em 10.000 velas: escolhe apenas na Validação (20%) e reporta Teste Travado (20%)"
            >
              <Sparkles className={`w-3.5 h-3.5 ${evolvingDNA ? 'animate-spin' : ''}`} />
              {evolvingDNA ? 'Evoluindo DNA...' : `Evoluir DNA #${championDNA?.generation || 1}`}
            </button>

            <button
              onClick={handleFastTrain}
              disabled={isTraining}
              className="px-3.5 py-2.5 rounded-2xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white flex items-center gap-1.5 transition disabled:opacity-50"
              title="Simula 500 velas reais de histórico para acelerar o aprendizado da IA"
            >
              <Zap className={`w-4 h-4 ${isTraining ? 'animate-spin' : ''}`} />
              {isTraining ? 'Treinando...' : 'Treinar 500 Velas'}
            </button>

            <button
              onClick={() => setContinuousTrain(!continuousTrain)}
              className={`px-3.5 py-2.5 rounded-2xl text-xs font-bold flex items-center gap-1.5 transition border ${
                continuousTrain
                  ? 'bg-purple-600 border-purple-400 text-white shadow-lg shadow-purple-500/30'
                  : 'bg-slate-800 border-slate-700 text-purple-300 hover:bg-slate-700'
              }`}
              title="Mantém o robô treinando continuamente em vários pares e tempos gráficos"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${continuousTrain ? 'animate-spin' : ''}`} />
              {continuousTrain ? 'Treino Contínuo: ON' : 'Treino Contínuo'}
            </button>

            <button
              onClick={() => setShowBrokerPanel(!showBrokerPanel)}
              className={`px-3.5 py-2.5 rounded-2xl text-xs font-bold flex items-center gap-1.5 transition border ${
                brokerConnected
                  ? 'bg-amber-500/20 border-amber-400 text-amber-300'
                  : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
              }`}
              title="Conectar na corretora Binance Testnet ou Real"
            >
              <Link2 className="w-3.5 h-3.5" />
              {brokerConnected ? `Corretora: ${brokerEnv}` : 'Conectar Corretora'}
            </button>

            <button
              onClick={handleResetAccount}
              className="p-2.5 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition"
              title="Reiniciar Banca Simulada"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* CONTINUOUS TRAINING STATUS BANNER */}
        {continuousTrain && (
          <div className="bg-purple-950/50 border border-purple-500/40 text-purple-200 px-4 py-2.5 rounded-2xl flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-purple-400 animate-spin" />
              <span><strong>Auto-Evolução Contínua Ativa:</strong> {continuousStatus}</span>
            </div>
            <button onClick={() => setContinuousTrain(false)} className="px-2.5 py-1 bg-purple-600/40 hover:bg-purple-600 rounded-lg font-bold">
              Pausar Treino
            </button>
          </div>
        )}

        {/* BROKER CONNECTION PANEL (BINANCE TESTNET / LIVE) */}
        {showBrokerPanel && (
          <div className="bg-slate-900 border border-amber-500/40 rounded-3xl p-5 shadow-xl space-y-4">
            <div className="flex flex-wrap justify-between items-start gap-3">
              <div>
                <h3 className="font-bold text-white text-base flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-amber-400" />
                  Estação Binance Spot Testnet
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Conecte suas chaves da <strong>Binance Testnet</strong> para o robô enviar ordens reais no ambiente de testes da corretora (sem risco financeiro).{' '}
                  <a
                    href="https://testnet.binance.vision/"
                    target="_blank"
                    rel="noreferrer"
                    className="text-amber-400 hover:underline inline-flex items-center gap-1 font-semibold"
                  >
                    Gerar chaves grátis na Binance Testnet <ExternalLink className="w-3 h-3" />
                  </a>
                </p>
              </div>
              {brokerConnected && (
                <button
                  onClick={handleDisconnectBroker}
                  className="px-3 py-1.5 rounded-xl bg-rose-500/20 border border-rose-500/40 text-rose-300 text-xs font-bold"
                >
                  Desconectar Corretora
                </button>
              )}
            </div>

            {!brokerConnected ? (
              <form onSubmit={handleConnectBroker} className="grid md:grid-cols-4 gap-3 items-end">
                <div>
                  <label className="text-[10px] uppercase font-bold text-slate-400 block mb-1">Ambiente</label>
                  <select
                    value={brokerEnv}
                    onChange={(e) => setBrokerEnv(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 text-white text-xs font-bold px-3 py-2.5 rounded-xl focus:outline-none focus:border-amber-400"
                  >
                    <option value="TESTNET">Binance Testnet (Sem Risco)</option>
                  </select>
                </div>
                <div>
                  <label className="text-[10px] uppercase font-bold text-slate-400 block mb-1">API Key</label>
                  <input
                    type="text"
                    required
                    value={brokerKey}
                    onChange={(e) => setBrokerKey(e.target.value)}
                    placeholder="Cole sua API Key"
                    className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2.5 rounded-xl focus:outline-none focus:border-amber-400"
                  />
                </div>
                <div>
                  <label className="text-[10px] uppercase font-bold text-slate-400 block mb-1">API Secret</label>
                  <input
                    type="password"
                    required
                    value={brokerSecret}
                    onChange={(e) => setBrokerSecret(e.target.value)}
                    placeholder="Cole sua Secret Key"
                    className="w-full bg-slate-950 border border-slate-700 text-white text-xs px-3 py-2.5 rounded-xl focus:outline-none focus:border-amber-400"
                  />
                </div>
                <button
                  type="submit"
                  disabled={brokerLoading || (brokerEnv === 'LIVE' && confirmLivePhrase.trim() !== 'CONFIRMAR CONTA REAL')}
                  className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs transition disabled:opacity-50"
                >
                  {brokerLoading ? 'Conectando...' : brokerEnv === 'LIVE' ? 'Destravar & Conectar REAL' : 'Conectar & Verificar Saldo'}
                </button>
                {brokerEnv === 'LIVE' && (
                  <div className="md:col-span-4 bg-rose-950/50 border border-rose-500/50 rounded-xl p-3 space-y-2">
                    <div className="text-xs font-bold text-rose-300">
                      🔒 MODO REAL TRAVADO POR PADRÃO: para liberar ordens com dinheiro real, digite exatamente <code className="bg-slate-950 px-1.5 py-0.5 rounded text-amber-300">CONFIRMAR CONTA REAL</code>:
                    </div>
                    <input
                      type="text"
                      value={confirmLivePhrase}
                      onChange={(e) => setConfirmLivePhrase(e.target.value)}
                      placeholder="Digite CONFIRMAR CONTA REAL"
                      className="w-full md:w-80 bg-slate-950 border border-rose-500/50 text-white text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-rose-400"
                    />
                  </div>
                )}
              </form>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-950 p-3.5 rounded-2xl border border-slate-800">
                  <div className="flex items-center gap-2 text-xs">
                    <Wallet className="w-4 h-4 text-emerald-400" />
                    <span className="text-slate-300 font-semibold">Saldos na Corretora ({brokerEnv}):</span>
                    <div className="flex flex-wrap gap-2">
                      {brokerBalances
                        .filter((b) => ['USDT', 'BTC', 'ETH', 'SOL', 'BNB', 'XRP'].includes(b.asset))
                        .map((b) => (
                          <span key={b.asset} className="px-2 py-0.5 rounded-lg bg-slate-900 border border-slate-700 font-mono text-emerald-300">
                            {b.free.toFixed(b.asset === 'USDT' ? 2 : 4)} {b.asset}
                          </span>
                        ))}
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={executeOnBroker}
                      onChange={(e) => setExecuteOnBroker(e.target.checked)}
                      className="accent-amber-500 w-4 h-4"
                    />
                    <span className="text-teal-300 font-bold">Ativar ordens simuladas na Testnet</span>
                  </label>
                </div>
              </div>
            )}

            {brokerError && (
              <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/40 text-rose-300 text-xs">
                Erro: {brokerError}
              </div>
            )}
          </div>
        )}

        {/* CIRCUIT BREAKER OR TRAINING BANNER */}
        {emergencyStopped && (
          <div className="bg-rose-950/80 border-2 border-rose-500 text-rose-100 px-4 py-3 rounded-2xl flex items-center justify-between text-xs">
            <div className="flex items-center gap-2 font-bold">
              <ShieldAlert className="w-5 h-5 text-rose-400" />
              PARADA DE EMERGÊNCIA ATIVA: Robô bloqueado no front-end e no servidor (nenhuma ordem será enviada à Binance).
            </div>
            <button onClick={handleEmergencyToggle} className="px-3 py-1 bg-amber-500 text-slate-950 rounded-xl font-black">
              Liberar Trava
            </button>
          </div>
        )}
        {circuitBreakerTripped && (
          <div className="bg-rose-950/60 border border-rose-500/60 text-rose-200 px-4 py-3 rounded-2xl flex items-center justify-between text-xs">
            <div className="flex items-center gap-2 font-semibold">
              <ShieldAlert className="w-5 h-5 text-rose-400" />
              Proteção Ativada (Circuit Breaker): o robô foi pausado porque atingiu o limite de perda diária ({dailyMaxLossPct}%) ou drawdown máximo ({maxDrawdownLimitPct}%).
            </div>
            <button onClick={handleResetAccount} className="px-3 py-1 bg-rose-500 text-white rounded-xl font-bold">
              Resetar Banca
            </button>
          </div>
        )}

        {trainingSummary && (
          <div className="bg-indigo-950/50 border border-indigo-500/40 text-indigo-200 px-4 py-2.5 rounded-2xl flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-400" />
              <span>
                <strong>Treinamento em 500 velas reais concluído!</strong> {trainingSummary.trades} operações simuladas &middot; Saldo final simulado: <strong>{formatUSD(trainingSummary.finalBalance)}</strong> ({trainingSummary.pnlPct >= 0 ? '+' : ''}{trainingSummary.pnlPct.toFixed(2)}%) &middot; Memória: <strong>{trainingSummary.statesCount} estados aprendidos</strong>.
              </span>
            </div>
            <button onClick={() => setTrainingSummary(null)} className="text-slate-400 hover:text-white">&times;</button>
          </div>
        )}

        {/* LIVE WORK STATUS + MULTI-PAIR SCANNER + AI FORECAST BAR */}
        <div className={`border rounded-2xl px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-2.5 text-xs ${
          botRunning
            ? 'bg-emerald-950/30 border-emerald-500/40'
            : 'bg-slate-900/80 border-slate-800'
        }`}>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-black text-[11px] ${
              botRunning
                ? 'bg-emerald-500 text-slate-950'
                : 'bg-slate-800 text-slate-400'
            }`}>
              <Radio className={`w-3.5 h-3.5 ${botRunning ? 'animate-pulse' : ''}`} />
              {botRunning
                ? brokerConnected
                  ? `TRABALHANDO NA BINANCE (${brokerEnv})`
                  : 'TRABALHANDO AO VIVO'
                : 'ROBÔ PAUSADO'}
            </span>
            <span className="text-slate-200 font-medium">{scannerStatus}</span>
            {lastDecision.forecast && (
              <span className="px-2 py-0.5 rounded-lg bg-indigo-500/20 border border-indigo-500/40 text-indigo-200 font-mono text-[11px]">
                Previsão: <strong>{lastDecision.forecast.direction}</strong> (~{lastDecision.forecast.expectedMovePct}%) &middot; Mão: <strong>{lastDecision.forecast.convictionTier}</strong>
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {pairRanking.map((p) => (
              <button
                key={p.symbol}
                onClick={() => !openPosition && setSymbol(p.symbol)}
                className={`px-2 py-0.5 rounded-lg border font-mono text-[11px] transition ${
                  p.status === 'CAMPEÃO'
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : p.status === 'PAUSADO'
                      ? 'bg-rose-500/10 border-rose-500/30 text-rose-300 opacity-75'
                      : 'bg-slate-950 border-slate-700 text-slate-400'
                }`}
                title={`${p.wins}W / ${p.losses}L | PnL: $${p.pnl.toFixed(2)}`}
              >
                {p.symbol.replace('USDT', '')}: {p.total > 0 ? `${p.wr.toFixed(0)}%` : '--'}{' '}
                <span className="text-[9px] uppercase">({p.status})</span>
              </button>
            ))}
          </div>
        </div>

        {/* IA v4.0 120B PRICE ACTION GATEKEEPER BANNER */}
        <div className="bg-indigo-950/40 border border-indigo-500/40 rounded-2xl px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-indigo-200">
            <Brain className="w-4 h-4 text-purple-400 shrink-0" />
            <span><strong>Analista 120B (Price Action):</strong> {aiGateLog}</span>
          </div>
          {semanticRules.length > 0 && (
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-300 font-bold shrink-0">
              {semanticRules.length} regras no Disco D:
            </span>
          )}
        </div>

        {/* DUAS IAS AO VIVO: OPERANDO, ESTUDANDO E CORRIGINDO ERROS AUTOMATICAMENTE */}
        {(() => {
          const a = duelData?.alpha;
          const aEvo = duelData?.alphaAutoEvolution;
          const aLog = duelData?.alphaLearningLog || [];
          const oOnline = Boolean(duelData?.omega?.online);
          const oSt = duelData?.omega?.status;
          const oSb = duelData?.omega?.scoreboard;
          const oEvo = oSt?.autoEvolution;
          const oQ = duelData?.omega?.qtable;
          const oLog = duelData?.omega?.learningLog || [];

          const triggerOmegaEvolve = async () => {
            if (omegaEvolving) return;
            setOmegaEvolving(true);
            try {
              await fetch(apiUrl('/api/duel/omega/evolve'), { method: 'POST' });
              const r = await fetch(apiUrl('/api/duel/scoreboard'));
              if (r.ok) {
                const d = await r.json();
                if (d?.ok) setDuelData(d);
              }
            } catch {} finally {
              setOmegaEvolving(false);
            }
          };

          return (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* CARD DCG QUANT AI (15m, DNA #28, Auto-Evolução 6h) */}
              <div className="bg-slate-900/95 border border-emerald-500/35 rounded-3xl p-4 shadow-lg space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
                    <span className="text-sm font-black text-emerald-300">DCG Quant AI · Tendência (15m · 5 pares)</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-bold">
                      {a?.strategy?.split(' ')[0] || 'DNA'} {a?.strategy?.split(' ')[1] || '#28'} · PAPER
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-purple-500/15 border border-purple-500/40 text-purple-200 font-bold">
                      Auto-Evo: {aEvo?.cadenceHours || 6}h
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-2 text-center">
                  <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-2">
                    <div className="text-[10px] text-slate-400 uppercase">Banca Arena</div>
                    <div className="text-sm font-black text-white">{formatUSD(Number(a?.equity ?? 1000))}</div>
                  </div>
                  <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-2">
                    <div className="text-[10px] text-slate-400 uppercase">Ops / Acerto</div>
                    <div className="text-sm font-black text-emerald-300">{a?.trades ?? 0} ({a?.winRate ?? 0}%)</div>
                  </div>
                  <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-2">
                    <div className="text-[10px] text-slate-400 uppercase">Profit Factor</div>
                    <div className="text-sm font-black text-amber-300">{a?.profitFactor ?? 0}</div>
                  </div>
                  <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-2">
                    <div className="text-[10px] text-slate-400 uppercase">Mão Atual</div>
                    <div className="text-sm font-black text-sky-300">{a?.currentPositionPct ?? 15}%</div>
                  </div>
                </div>

                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-2.5 text-[11px] text-slate-300 space-y-1">
                  <div><strong className="text-emerald-300">Operando agora:</strong> {a?.lastDecision || 'Escaneando 5 pares (15m)...'}</div>
                  <div className="text-purple-200/90"><strong>Auto-Evolução (6h):</strong> {aEvo?.lastOutcome || 'Ativa (portão PF >= 1,25)'}</div>
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] uppercase font-bold text-slate-400 tracking-wide">Estudo de Erros & Correções Automáticas (DCG Quant AI)</div>
                  <div className="max-h-28 overflow-y-auto space-y-1 pr-1">
                    {aLog.length === 0 ? (
                      <div className="text-[11px] text-slate-500 italic">Aguardando operações fechadas para registrar lições...</div>
                    ) : aLog.slice(0, 3).map((item, idx) => (
                      <div key={idx} className={`p-2 rounded-xl border text-[11px] ${
                        item.kind === 'erro'
                          ? 'bg-rose-950/30 border-rose-500/30 text-rose-200'
                          : item.kind === 'acerto'
                            ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
                            : 'bg-slate-950/70 border-slate-800 text-slate-300'
                      }`}>
                        <div className="font-semibold">{item.kind === 'erro' ? '🔴 Erro estudado:' : item.kind === 'acerto' ? '🟢 Acerto validado:' : '🧪 Estudo:'} {item.summary}</div>
                        <div className="text-[10px] opacity-85 mt-0.5">↳ {item.correction}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* CARD ÔMEGA (4h-D, Q-Learning, Auto-Evolução 6h) */}
              <div className="bg-slate-900/95 border border-cyan-500/35 rounded-3xl p-4 shadow-lg space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className={`w-2.5 h-2.5 rounded-full ${oOnline ? 'bg-cyan-400 animate-pulse' : 'bg-rose-500'}`} />
                    <span className="text-sm font-black text-cyan-300">Ω Ômega · Reversão à Média ({oSt?.timeframe || '4h'} · Macro 1d)</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/40 text-cyan-200 font-bold">
                      {oOnline ? (oSt?.testnetMirror?.connected ? 'ONLINE · BINANCE TESTNET' : 'ONLINE · PAPER') : 'OFFLINE'}
                    </span>
                    <button
                      onClick={triggerOmegaEvolve}
                      disabled={omegaEvolving || !oOnline}
                      className="text-[10px] px-2 py-0.5 rounded-full bg-purple-500/25 hover:bg-purple-500/40 border border-purple-400/40 text-purple-100 font-bold transition disabled:opacity-50"
                    >
                      {omegaEvolving ? 'Estudando...' : `Auto-Evo ${oEvo?.cadenceHours || 6}h · Rodar`}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-2 text-center">
                  <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-2">
                    <div className="text-[10px] text-slate-400 uppercase">Banca Paper</div>
                    <div className="text-sm font-black text-white">{formatUSD(Number(oSb?.bankrollUsdt ?? oSt?.bankrollUsdt ?? 1000))}</div>
                  </div>
                  <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-2">
                    <div className="text-[10px] text-slate-400 uppercase">Ops / Acerto</div>
                    <div className="text-sm font-black text-cyan-300">{oSb?.trades ?? 0} ({oSb?.winRatePct ?? 0}%)</div>
                  </div>
                  <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-2">
                    <div className="text-[10px] text-slate-400 uppercase">RSI Alvo</div>
                    <div className="text-sm font-black text-amber-300">{oQ?.thresholds?.rsiLong ?? 35} / {oQ?.thresholds?.rsiShort ?? 65}</div>
                  </div>
                  <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-2">
                    <div className="text-[10px] text-slate-400 uppercase">Mão / Q-Upd</div>
                    <div className="text-sm font-black text-sky-300">{oSb?.currentPositionPct ?? 15}% · {oQ?.updates ?? 0}</div>
                  </div>
                </div>

                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-2.5 text-[11px] text-slate-300 space-y-1">
                  <div><strong className="text-cyan-300">Operando agora:</strong> {oSt?.lastDecision || 'Conectando na Ômega (porta 3100)...'}</div>
                  <div className="text-purple-200/90"><strong>Auto-Evolução (6h):</strong> {oEvo?.lastOutcome || 'Ativa (portão PF >= 1,25)'}</div>
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] uppercase font-bold text-slate-400 tracking-wide">Estudo de Erros & Correções Automáticas (Ômega)</div>
                  <div className="max-h-28 overflow-y-auto space-y-1 pr-1">
                    {oLog.length === 0 ? (
                      <div className="text-[11px] text-slate-500 italic">Aguardando gancho 4h nos 5 pares — cada erro/acerto atualiza a Q-table e os limiares de RSI automaticamente.</div>
                    ) : oLog.slice(0, 3).map((item, idx) => (
                      <div key={idx} className={`p-2 rounded-xl border text-[11px] ${
                        item.kind === 'erro'
                          ? 'bg-rose-950/30 border-rose-500/30 text-rose-200'
                          : item.kind === 'acerto'
                            ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
                            : 'bg-slate-950/70 border-slate-800 text-slate-300'
                      }`}>
                        <div className="font-semibold">{item.kind === 'erro' ? '🔴 Erro estudado:' : item.kind === 'acerto' ? '🟢 Acerto validado:' : '🧪 Estudo:'} {item.summary}</div>
                        <div className="text-[10px] opacity-85 mt-0.5">↳ {item.correction}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {/* KPI STRIP */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Equity (Ganhos - Derrotas como na Binance real) */}
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 shadow-lg">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] uppercase font-bold text-slate-400">
                Banca ({bankLedger.mode === 'BINANCE' ? 'Extrato Binance' : 'Simulada'})
              </span>
              <span className="text-[10px] font-mono text-slate-500">Base {formatUSD(initialBalance)}</span>
            </div>
            <div className="text-2xl font-black text-white mt-1">{formatUSD(liveEquity)}</div>
            <div className={`text-xs font-bold mt-1 flex items-center gap-1 ${dayPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {dayPnlUsd >= 0 ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
              {dayPnlUsd >= 0 ? '+' : ''}{formatUSD(dayPnlUsd)} ({dayPnlPct >= 0 ? '+' : ''}{dayPnlPct.toFixed(2)}%)
            </div>
            <div className="text-[10px] font-mono text-slate-400 mt-1 flex flex-wrap gap-x-2">
              <span className="text-emerald-400">Ganhos: +{formatUSD(bankLedger.grossWinsUsd)}</span>
              <span className="text-rose-400">Derrotas: -{formatUSD(bankLedger.grossLossesUsd)}</span>
            </div>
          </div>

          {/* Active Position */}
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 shadow-lg">
            <div className="flex justify-between items-center">
              <span className="text-[11px] uppercase font-bold text-slate-400">Posição Aberta</span>
              {openPosition && (
                <button
                  onClick={() => closeCurrentPosition(currentPrice, 'Manual', currentFeatures)}
                  className="text-[10px] px-2 py-0.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold"
                >
                  Fechar Agora
                </button>
              )}
            </div>
            {openPosition ? (
              <>
                <div className="flex items-center gap-2 mt-1">
                  <span className={`text-xs font-black px-2 py-0.5 rounded-md ${
                    openPosition.side === 'LONG' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
                  }`}>
                    {openPosition.side === 'LONG' ? 'COMPRA' : 'VENDA'} {openPosition.symbol ? openPosition.symbol.replace('USDT', '') : ''}
                  </span>
                  <span className="text-sm font-bold text-white">@ ${formatPrice(openPosition.entryPrice)}</span>
                </div>
                {unrealizedPnl.mismatchSymbol ? (
                  <button
                    onClick={() => setSymbol(unrealizedPnl.mismatchSymbol)}
                    className="text-xs font-bold mt-1.5 text-amber-300 hover:underline text-left"
                  >
                    Posição em {unrealizedPnl.mismatchSymbol} — clique para ver PnL real
                  </button>
                ) : (
                  <div className={`text-xs font-bold mt-1.5 ${unrealizedPnl.usd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    PnL Aberto: {unrealizedPnl.usd >= 0 ? '+' : ''}{formatUSD(unrealizedPnl.usd)} ({unrealizedPnl.pct >= 0 ? '+' : ''}{unrealizedPnl.pct.toFixed(2)}%)
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="text-lg font-bold text-slate-400 mt-1">Sem Posição</div>
                <div className="text-xs text-slate-500 mt-1">Aguardando gatilho da IA...</div>
              </>
            )}
          </div>

          {/* Win Rate (Separated: Real Binance vs Historical Training) */}
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 shadow-lg">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase font-bold text-slate-400">Taxa de Acerto (Treino vs Binance)</span>
              <button
                onClick={handleArchiveBinanceScore}
                className="text-[10px] text-amber-300/80 hover:text-amber-200 transition font-semibold"
                title="Arquiva o placar atual com data no Disco D: (nunca apaga) e inicia novo ciclo — comparar só após 30+ trades"
              >
                Arquivar Placar
              </button>
            </div>
            <div className="flex flex-wrap items-baseline gap-2 mt-1">
              <div className="text-2xl font-black text-white">{winRate.toFixed(1)}%</div>
              {filteredBrokerOrders.length > 0 ? (
                <span className={`text-xs font-black px-2 py-0.5 rounded-lg ${
                  filteredBrokerOrders.length < 30
                    ? 'bg-slate-800 text-amber-300 border border-amber-500/30'
                    : binanceWinRate >= 55 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'
                }`}>
                  Binance: {binanceWinRate.toFixed(0)}% ({binanceWins}W/{binanceLosses}L)
                  {filteredBrokerOrders.length < 30 ? ` · ${filteredBrokerOrders.length}/30 mín.` : ''}
                </span>
              ) : (
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-lg bg-slate-800 text-slate-300">
                  Binance: 0/30 trades mín.
                </span>
              )}
            </div>
            <div className="text-xs text-slate-400 mt-1">
              Treino: <span className="text-emerald-400 font-bold">{brain.wins}G</span> /{' '}
              <span className="text-rose-400 font-bold">{brain.losses}L</span> ({brain.totalTrades} total)
            </div>
          </div>

          {/* AI Evolution */}
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-4 shadow-lg">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase font-bold text-slate-400">Rede Neural MLP + Disco D:</span>
              {diskStats && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  D:\ {(diskStats.totalSizeBytes / 1024).toFixed(1)} KB
                </span>
              )}
            </div>
            <div className="text-2xl font-black text-indigo-400 mt-1">Geração #{brain.generation}</div>
            <div className="text-[11px] text-slate-400 mt-1">
              {qStatesCount} estados &middot; Memória D:\:{' '}
              <strong className="text-purple-300">
                {diskStats ? diskStats.totalExperiences.toLocaleString('pt-BR') : (brain.neuralNet?.replayBuffer?.length || 0)} exp
              </strong>{' '}
              &middot; Loss: {(brain.neuralNet?.lastLoss || 0).toFixed(3)}
            </div>
          </div>
        </div>

        {/* MAIN WORKSPACE: CHART + BRAIN & RISK */}
        <div className="grid lg:grid-cols-3 gap-5">
          {/* LEFT 2 COLS: LIVE CHART & AI THOUGHT */}
          <div className="lg:col-span-2 space-y-5">
            {/* Live Price Chart */}
            <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-xl">
              <div className="flex flex-wrap justify-between items-center gap-2 mb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Activity className="w-4 h-4 text-emerald-400" />
                    <h2 className="font-bold text-white text-base">{symbol} ({timeframe}) — Tempo Real</h2>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Preço atual: <strong className="text-white font-mono">${formatPrice(currentPrice)}</strong>
                    {currentFeatures && (
                      <>
                        {' '}&middot; RSI(14): <strong className={currentFeatures.rsi < 35 ? 'text-emerald-400' : currentFeatures.rsi > 65 ? 'text-rose-400' : 'text-slate-200'}>{currentFeatures.rsi.toFixed(1)}</strong>
                        {' '}&middot; Vol: <strong className="text-slate-200">{currentFeatures.volRatio.toFixed(2)}x</strong>
                      </>
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[11px]">
                  <span className="flex items-center gap-1 text-emerald-400"><span className="w-2.5 h-0.5 bg-emerald-400 inline-block"></span> Preço</span>
                  <span className="flex items-center gap-1 text-amber-400"><span className="w-2.5 h-0.5 bg-amber-400 inline-block"></span> EMA 9</span>
                  <span className="flex items-center gap-1 text-indigo-400"><span className="w-2.5 h-0.5 bg-indigo-400 inline-block"></span> EMA 21</span>
                </div>
              </div>

              {/* IA v2.0 MARKET INTELLIGENCE STRIP */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-4 text-xs">
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-2.5">
                  <span className="text-[10px] uppercase text-slate-400 block">Regime (ADX)</span>
                  <span className={`font-bold ${currentFeatures?.regime === 'TRENDING' ? 'text-emerald-400' : 'text-amber-400'}`}>
                    {currentFeatures ? `${currentFeatures.regime === 'TRENDING' ? 'Tendência' : 'Lateral'} (${currentFeatures.adx.toFixed(1)})` : '--'}
                  </span>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-2.5">
                  <span className="text-[10px] uppercase text-slate-400 block">Volatilidade (ATR)</span>
                  <span className="font-bold text-sky-400 font-mono">
                    {currentFeatures ? `${(currentFeatures.atrPct * 100).toFixed(3)}%` : '--'}
                  </span>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-2.5">
                  <span className="text-[10px] uppercase text-slate-400 block">Macro ({timeframe === '15m' ? '1h' : '15m'})</span>
                  <span className={`font-bold ${macroTrend > 0.08 ? 'text-emerald-400' : macroTrend < -0.08 ? 'text-rose-400' : 'text-slate-300'}`}>
                    {macroTrend > 0.08 ? `Alta (+${(macroTrend * 100).toFixed(0)}%)` : macroTrend < -0.08 ? `Baixa (${(macroTrend * 100).toFixed(0)}%)` : 'Neutro'}
                  </span>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-2.5">
                  <span className="text-[10px] uppercase text-slate-400 block">Book de Ofertas</span>
                  <div className="flex items-center justify-between text-[11px] font-bold">
                    <span className="text-emerald-400">{orderBook.buyPressurePct.toFixed(0)}% C</span>
                    <span className="text-rose-400">{(100 - orderBook.buyPressurePct).toFixed(0)}% V</span>
                  </div>
                  <div className="w-full h-1.5 bg-rose-500/40 rounded-full overflow-hidden mt-1">
                    <div className="h-full bg-emerald-400 transition-all duration-500" style={{ width: `${orderBook.buyPressurePct}%` }} />
                  </div>
                </div>
              </div>

              <div className="h-72 w-full">
                {loadingMarket ? (
                  <div className="h-full flex items-center justify-center text-xs text-slate-400">
                    Conectando ao feed em tempo real da Binance...
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={chartData}>
                      <defs>
                        <linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10b981" stopOpacity={0.25} />
                          <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="time" stroke="#64748b" tick={{ fontSize: 10 }} minTickGap={25} />
                      <YAxis
                        domain={['auto', 'auto']}
                        stroke="#64748b"
                        tick={{ fontSize: 10 }}
                        tickFormatter={(v) => `$${formatPrice(v)}`}
                        width={70}
                      />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '12px', fontSize: '12px' }}
                        formatter={(val, name) => [`$${formatPrice(val)}`, name]}
                      />
                      {openPosition && (!openPosition.symbol || openPosition.symbol === symbol) && (
                        <ReferenceLine
                          y={openPosition.entryPrice}
                          stroke={openPosition.side === 'LONG' ? '#10b981' : '#f43f5e'}
                          strokeDasharray="4 4"
                          label={{ value: `Entrada ${openPosition.side}`, fill: '#e2e8f0', fontSize: 10 }}
                        />
                      )}
                      <Area type="monotone" dataKey="price" name="Preço" stroke="#10b981" strokeWidth={2} fill="url(#priceFill)" isAnimationActive={false} />
                      <Line type="monotone" dataKey="ema9" name="EMA 9" stroke="#f59e0b" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                      <Line type="monotone" dataKey="ema21" name="EMA 21" stroke="#6366f1" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                )}
              </div>

              {/* AI LIVE THOUGHT BAR */}
              <div className="mt-4 p-3.5 rounded-2xl bg-slate-950 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Cpu className="w-5 h-5 text-indigo-400 shrink-0" />
                  <div>
                    <div className="text-[10px] uppercase font-bold text-slate-400">Pensamento Atual da IA ({symbol} {timeframe})</div>
                    <div className="text-xs text-slate-200 font-medium">{panelView.ai.reason}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className={`px-2.5 py-1 rounded-xl text-xs font-black ${
                    panelView.ai.action === 'BUY' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' :
                    panelView.ai.action === 'SELL' ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40' :
                    'bg-slate-800 text-slate-300'
                  }`}>
                    {panelView.ai.action === 'BUY' ? 'COMPRA' : panelView.ai.action === 'SELL' ? 'VENDA' : panelView.ai.action === 'CLOSE' ? 'FECHAR' : 'AGUARDANDO'}
                  </span>
                  <span className="text-xs font-mono text-slate-400">Conf: {panelView.ai.confidence}%</span>
                </div>
              </div>
            </div>

            {/* Equity Curve */}
            <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-xl">
              <div className="flex justify-between items-center mb-3">
                <h3 className="font-bold text-white text-sm flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-emerald-400" /> Curva de Patrimônio (Paper Trading)
                </h3>
                <span className="text-xs text-slate-400">{trades.length} operações fechadas nesta sessão</span>
              </div>
              <div className="h-40 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={equityHistory}>
                    <defs>
                      <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#6366f1" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="label" stroke="#64748b" tick={{ fontSize: 10 }} />
                    <YAxis domain={['auto', 'auto']} stroke="#64748b" tick={{ fontSize: 10 }} tickFormatter={(v) => `$${v}`} width={55} />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '12px', fontSize: '12px' }}
                      formatter={(v) => [formatUSD(v), 'Patrimônio']}
                    />
                    <Area type="monotone" dataKey="equity" stroke="#818cf8" strokeWidth={2} fill="url(#eqGrad)" isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* RIGHT COL: AI BRAIN WEIGHTS + RISK MANAGEMENT */}
          <div className="space-y-5">
            {/* Adaptive Weights */}
            <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-xl space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-white text-sm flex items-center gap-2">
                  <Brain className="w-4 h-4 text-indigo-400" /> Pesos Neurais (7 Fatores)
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleExportBrain}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition"
                    title="Exportar Cérebro Treinado (JSON)"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition"
                    title="Importar Cérebro (JSON)"
                  >
                    <Upload className="w-3.5 h-3.5" />
                  </button>
                  <input ref={fileInputRef} type="file" accept=".json" onChange={handleImportBrain} className="hidden" />
                  <button
                    onClick={handleResetBrain}
                    className="text-[11px] text-slate-400 hover:text-rose-400 transition ml-1"
                    title="Zerar aprendizado da IA"
                  >
                    Zerar
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Rede Neural MLP (8→12→3) + Experience Replay ajustam estes pesos após cada operação.
              </p>

              <div className="space-y-2.5">
                {[
                  { key: 'ema', label: 'EMA 9/21 (Tendência)', color: 'bg-amber-400' },
                  { key: 'rsi', label: 'RSI 14 (Sobrecompra/Venda)', color: 'bg-emerald-400' },
                  { key: 'macd', label: 'MACD (Momentum)', color: 'bg-indigo-400' },
                  { key: 'bollinger', label: 'Bollinger (Volatilidade)', color: 'bg-sky-400' },
                  { key: 'volume', label: 'Volume Relativo', color: 'bg-purple-400' },
                  { key: 'macro', label: 'Tendência Macro (15m)', color: 'bg-teal-400' },
                  { key: 'orderbook', label: 'Fluxo Book de Ofertas', color: 'bg-pink-400' },
                ].map((ind) => {
                  const pct = (brain.weights[ind.key] || 0) * 100;
                  const liveSig = currentFeatures ? currentFeatures.signals[ind.key] : 0;
                  return (
                    <div key={ind.key} className="space-y-1">
                      <div className="flex justify-between text-xs">
                        <span className="text-slate-300 font-medium">{ind.label}</span>
                        <span className="font-mono text-white font-bold">
                          {pct.toFixed(1)}%
                          <span className={`ml-1.5 text-[10px] ${liveSig >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            ({liveSig >= 0 ? '+' : ''}{(liveSig * 100).toFixed(0)}%)
                          </span>
                        </span>
                      </div>
                      <div className="w-full h-2 bg-slate-950 rounded-full overflow-hidden border border-slate-800">
                        <div className={`h-full ${ind.color} transition-all duration-500`} style={{ width: `${Math.min(100, pct * 1.8)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Risk Management */}
            <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-xl space-y-4">
              <h3 className="font-bold text-white text-sm flex items-center gap-2">
                <Sliders className="w-4 h-4 text-emerald-400" /> Gestão de Risco Automática
              </h3>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-2.5">
                  <span className="text-[10px] text-slate-400 uppercase block">Stop Loss (%)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    max="10"
                    value={stopLossPct}
                    onChange={(e) => setStopLossPct(Math.max(0.1, Number(e.target.value)))}
                    className="bg-transparent text-rose-400 font-bold text-sm w-full focus:outline-none mt-0.5"
                  />
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-2.5">
                  <span className="text-[10px] text-slate-400 uppercase block">Take Profit (%)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    max="20"
                    value={takeProfitPct}
                    onChange={(e) => setTakeProfitPct(Math.max(0.1, Number(e.target.value)))}
                    className="bg-transparent text-emerald-400 font-bold text-sm w-full focus:outline-none mt-0.5"
                  />
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-2.5">
                  <span className="text-[10px] text-slate-400 uppercase block">Mão / Ordem (%)</span>
                  <input
                    type="number"
                    step="5"
                    min="5"
                    max="100"
                    value={positionSizePct}
                    onChange={(e) => setPositionSizePct(Math.min(100, Math.max(5, Number(e.target.value))))}
                    className="bg-transparent text-white font-bold text-sm w-full focus:outline-none mt-0.5"
                  />
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-2.5">
                  <span className="text-[10px] text-slate-400 uppercase block">Limite Perda/Dia (%)</span>
                  <input
                    type="number"
                    step="0.5"
                    min="1"
                    max="50"
                    value={dailyMaxLossPct}
                    onChange={(e) => setDailyMaxLossPct(Math.max(1, Number(e.target.value)))}
                    className="bg-transparent text-amber-400 font-bold text-sm w-full focus:outline-none mt-0.5"
                  />
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-2.5">
                  <span className="text-[10px] text-slate-400 uppercase block">Máx. Drawdown (%)</span>
                  <input
                    type="number"
                    step="0.5"
                    min="2"
                    max="50"
                    value={maxDrawdownLimitPct}
                    onChange={(e) => setMaxDrawdownLimitPct(Math.max(2, Number(e.target.value)))}
                    className="bg-transparent text-rose-400 font-bold text-sm w-full focus:outline-none mt-0.5"
                  />
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-2.5">
                  <span className="text-[10px] text-slate-400 uppercase block">Teto Posição (%)</span>
                  <input
                    type="number"
                    step="5"
                    min="5"
                    max="50"
                    value={maxPositionLimitPct}
                    onChange={(e) => setMaxPositionLimitPct(Math.min(50, Math.max(5, Number(e.target.value))))}
                    className="bg-transparent text-sky-400 font-bold text-sm w-full focus:outline-none mt-0.5"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="flex items-center justify-between p-2.5 bg-slate-950 border border-slate-800 rounded-2xl cursor-pointer text-xs">
                  <span className="text-slate-300 font-medium">Stop/Alvo Dinâmico (ATR 1:2)</span>
                  <input
                    type="checkbox"
                    checked={useDynamicATR}
                    onChange={(e) => setUseDynamicATR(e.target.checked)}
                    className="accent-sky-500 w-4 h-4"
                  />
                </label>
                <label className="flex items-center justify-between p-2.5 bg-slate-950 border border-slate-800 rounded-2xl cursor-pointer text-xs">
                  <span className="text-slate-300 font-medium">Filtro ADX (Evita Lateralidade)</span>
                  <input
                    type="checkbox"
                    checked={regimeFilter}
                    onChange={(e) => setRegimeFilter(e.target.checked)}
                    className="accent-indigo-500 w-4 h-4"
                  />
                </label>
                <label className="flex items-center justify-between p-2.5 bg-slate-950 border border-slate-800 rounded-2xl cursor-pointer text-xs">
                  <span className="text-slate-300 font-medium">Trailing Stop Dinâmico</span>
                  <input
                    type="checkbox"
                    checked={trailingStop}
                    onChange={(e) => setTrailingStop(e.target.checked)}
                    className="accent-emerald-500 w-4 h-4"
                  />
                </label>
              </div>
            </div>
          </div>
        </div>

        {/* BOTTOM TABS: TRADES, LESSONS LEARNED, Q-TABLE MEMORY */}
        <div className="bg-slate-900 border border-slate-800 rounded-3xl shadow-xl overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 p-4 border-b border-slate-800">
            {[
              { id: 'duel', label: '⚔️ Duelo: Alpha × Ômega', icon: Zap },
              { id: 'daily', label: `📅 Ganhos Diários (${dailyBinanceStats.length}d)`, icon: BarChart3 },
              { id: 'trades', label: `Operações (${trades.length + (openPosition ? 1 : 0)})`, icon: History },
              { id: 'binance', label: `Ordens Reais Binance (${brokerOrders.length})`, icon: Wallet },
              { id: 'audit', label: `Auditoria & Fórmulas (${auditDecisions.length})`, icon: ShieldAlert },
              { id: 'supervisor', label: `Supervisor IA & Meta (${localAudit.readinessScore}%)`, icon: ShieldCheck },
              { id: 'lessons', label: `Diário de Aprendizado (${brain.lessonsLearned?.length || 0})`, icon: BookOpen },
              { id: 'qtable', label: `Memória Q-Table (${qStatesCount} estados)`, icon: Database },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  onClick={() => setBottomTab(t.id)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition ${
                    bottomTab === t.id
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          <div className={`overflow-x-auto overflow-y-auto ${bottomTab === 'duel' ? 'max-h-[540px]' : 'max-h-80'}`}>
            {bottomTab === 'duel' && (() => {
              const a = duelData?.alpha;
              const oStatus = duelData?.omega?.status;
              const oBoard = duelData?.omega?.scoreboard;
              const oOnline = Boolean(duelData?.omega?.online);
              const aEq = Number(a?.equity ?? 1000);
              const oEq = Number(oBoard?.bankrollUsdt ?? oStatus?.bankrollUsdt ?? 1000);
              const leader = aEq > oEq ? 'DCG Quant AI na frente' : oEq > aEq ? 'Ômega na frente' : 'EMPATE ($1,000 × $1,000)';
              return (
                <div className="p-5 space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-2xl px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2.5 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/40 text-indigo-300 font-black">
                        ⚔️ ARENA AO VIVO: {leader}
                      </span>
                      <span className="text-slate-400">
                        ETH · SOL · BNB · BTC · XRP · 15m · Banca US$ 1.000 cada · Limites: 5% dia / 8% DD / 35% pos.
                      </span>
                    </div>
                    <span className="px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 font-bold text-[11px]">
                      100% PAPER TRADING (SEM CONTA REAL)
                    </span>
                  </div>

                  <div className="grid md:grid-cols-2 gap-4">
                    {/* DCG QUANT AI CARD */}
                    <div className="bg-slate-950 border border-emerald-500/40 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-base font-black text-emerald-400 flex items-center gap-2">
                            <Brain className="w-4 h-4" /> DCG Quant AI <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">PORTA 3001</span>
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">{a?.strategy || 'Tendência EMA + ATR >= 0,42% + Anti-Serrote + Macro 4h'}</div>
                        </div>
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-bold text-[10px]">ONLINE</span>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5">
                          <span className="text-[10px] uppercase text-slate-400 block">Banca Atual</span>
                          <div className="text-xl font-black text-white">{formatUSD(aEq)}</div>
                          <div className={`text-[11px] font-bold ${(a?.netUsd || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {(a?.netUsd || 0) >= 0 ? '+' : ''}{formatUSD(a?.netUsd || 0)} ({(a?.netPct || 0) >= 0 ? '+' : ''}{(a?.netPct || 0).toFixed(2)}%)
                          </div>
                        </div>
                        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5">
                          <span className="text-[10px] uppercase text-slate-400 block">Desempenho Ao Vivo</span>
                          <div className="text-sm font-black text-white mt-0.5">{a?.trades || 0} trades ({a?.wins || 0}W / {a?.losses || 0}L)</div>
                          <div className="text-[11px] font-mono text-slate-300">WR: {a?.winRate || 0}% · PF: {a?.profitFactor || 0} · DD: {a?.maxDrawdownPct || 0}%</div>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-3 font-mono text-[11px] text-slate-300">
                        <span className="text-emerald-400">Ganhos: +{formatUSD(a?.grossWinsUsd || 0)}</span>
                        <span className="text-rose-400">Derrotas: -{formatUSD(a?.grossLossesUsd || 0)}</span>
                        <span>Posição: <strong>{a?.openPosition ? `${a.openPosition.symbol} ${a.openPosition.side}` : 'Nenhuma'}</strong></span>
                      </div>

                      <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-[11px] text-slate-300">
                        <strong>Última leitura:</strong> {a?.lastDecision || 'Aguardando...'}
                      </div>
                    </div>

                    {/* OMEGA CARD */}
                    <div className="bg-slate-950 border border-purple-500/40 rounded-2xl p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-base font-black text-purple-400 flex items-center gap-2">
                            <Sparkles className="w-4 h-4" /> Ômega <span className="text-[11px] font-semibold text-slate-400">("a paciente")</span> <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-purple-500/15 text-purple-300">PORTA 3100</span>
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">Reversão à Média (Gancho Bollinger + RSI extremo + Vol + Macro 4h + Q-Learning)</div>
                        </div>
                        <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${oOnline ? 'bg-purple-500/20 text-purple-300' : 'bg-rose-500/20 text-rose-300'}`}>
                          {oOnline ? `ONLINE (${oStatus?.loopErrors ?? 0} erros)` : 'OFFLINE'}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5">
                          <span className="text-[10px] uppercase text-slate-400 block">Banca Atual</span>
                          <div className="text-xl font-black text-white">{formatUSD(oEq)}</div>
                          <div className={`text-[11px] font-bold ${(oBoard?.netPnlUsdt || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {(oBoard?.netPnlUsdt || 0) >= 0 ? '+' : ''}{formatUSD(oBoard?.netPnlUsdt || 0)} ({(((oEq - 1000) / 1000) * 100).toFixed(2)}%)
                          </div>
                        </div>
                        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5">
                          <span className="text-[10px] uppercase text-slate-400 block">Desempenho Ao Vivo</span>
                          <div className="text-sm font-black text-white mt-0.5">{oBoard?.trades || 0} trades ({oBoard?.wins || 0}W / {oBoard?.losses || 0}L)</div>
                          <div className="text-[11px] font-mono text-slate-300">WR: {oBoard?.winRatePct || 0}% · PF: {oBoard?.profitFactor || 0} · DD: {oBoard?.maxDrawdownPct || 0}%</div>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-3 font-mono text-[11px] text-slate-300">
                        <span className="text-emerald-400">Ganhos: +{formatUSD(oBoard?.grossProfitUsdt || 0)}</span>
                        <span className="text-rose-400">Derrotas: -{formatUSD(oBoard?.grossLossUsdt || 0)}</span>
                        <span>Posições: <strong>{oStatus?.openPositions?.length ? oStatus.openPositions.map((p) => `${p.pair} ${p.side}`).join(', ') : 'Nenhuma'}</strong></span>
                      </div>

                      <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-[11px] text-slate-300 space-y-1">
                        <div><strong>Última leitura:</strong> {oStatus?.lastDecision || 'Aguardando Ômega...'}</div>
                        <div className="text-amber-300/90 text-[10px]">⚠️ {duelData?.omega?.backtestNote}</div>
                      </div>

                      <div className="flex justify-end">
                        <a href="http://localhost:3100/" target="_blank" rel="noreferrer" className="text-[11px] text-purple-300 hover:underline inline-flex items-center gap-1 font-bold">
                          Abrir painel próprio da Ômega (localhost:3100) <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {bottomTab === 'daily' && (
              <div className="p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-slate-300">
                    <strong className="text-white">Tabela de Ganhos Diários — Binance ({brokerEnv})</strong>
                    <span className="ml-2 text-slate-400">Agrupamento dia a dia das ordens reais executadas na corretora.</span>
                  </div>
                  <span className={`text-[10px] px-2.5 py-1 rounded-full font-black border ${
                    brokerEnv === 'LIVE'
                      ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                      : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  }`}>
                    AMBIENTE: BINANCE {brokerEnv}
                  </span>
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950 text-slate-400 uppercase sticky top-0">
                    <tr>
                      <th className="p-3 pl-4">Data</th>
                      <th className="p-3 text-center">Ops (W / L)</th>
                      <th className="p-3 text-right">Acerto</th>
                      <th className="p-3 text-right">Ganhos</th>
                      <th className="p-3 text-right">Derrotas</th>
                      <th className="p-3 text-right">PF Dia</th>
                      <th className="p-3 text-right">Líquido do Dia</th>
                      <th className="p-3 text-right pr-4">Saldo Acumulado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {dailyBinanceStats.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="p-6 text-center text-slate-500">
                          Nenhuma ordem fechada na Binance ({brokerEnv}) neste ciclo ainda.
                        </td>
                      </tr>
                    ) : (
                      dailyBinanceStats.map((d) => (
                        <tr key={d.dayKey} className="hover:bg-slate-800/40">
                          <td className="p-3 pl-4 font-mono font-bold text-white">{d.label}</td>
                          <td className="p-3 text-center font-mono text-slate-300">
                            {d.trades} <span className="text-emerald-400">({d.wins}W</span> / <span className="text-rose-400">{d.losses}L)</span>
                          </td>
                          <td className="p-3 text-right font-mono text-slate-200">{d.winRate}%</td>
                          <td className="p-3 text-right font-mono text-emerald-400">+{formatUSD(d.grossWins)}</td>
                          <td className="p-3 text-right font-mono text-rose-400">-{formatUSD(d.grossLosses)}</td>
                          <td className="p-3 text-right font-mono text-amber-300 font-bold">{d.pf}</td>
                          <td className={`p-3 text-right font-mono font-black ${d.netUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {d.netUsd >= 0 ? '+' : ''}{formatUSD(d.netUsd)} ({d.netPct >= 0 ? '+' : ''}{d.netPct}%)
                          </td>
                          <td className="p-3 text-right pr-4 font-mono font-bold text-white">{formatUSD(d.cumEquity)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  {dailyBinanceStats.length > 0 && (
                    <tfoot className="bg-slate-950/90 border-t border-slate-700 font-bold">
                      <tr>
                        <td className="p-3 pl-4 text-white">TOTAL ({dailyBinanceStats.length}d)</td>
                        <td className="p-3 text-center font-mono text-slate-200">
                          {filteredBrokerOrders.length} ({binanceWins}W / {binanceLosses}L)
                        </td>
                        <td className="p-3 text-right font-mono text-slate-200">{binanceWinRate.toFixed(1)}%</td>
                        <td className="p-3 text-right font-mono text-emerald-400">+{formatUSD(bankLedger.grossWinsUsd)}</td>
                        <td className="p-3 text-right font-mono text-rose-400">-{formatUSD(bankLedger.grossLossesUsd)}</td>
                        <td className="p-3 text-right font-mono text-amber-300">
                          {bankLedger.grossLossesUsd > 0 ? (bankLedger.grossWinsUsd / bankLedger.grossLossesUsd).toFixed(2) : '5.00'}
                        </td>
                        <td className={`p-3 text-right font-mono font-black ${bankLedger.netRealizedUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {bankLedger.netRealizedUsd >= 0 ? '+' : ''}{formatUSD(bankLedger.netRealizedUsd)}
                        </td>
                        <td className="p-3 text-right pr-4 font-mono text-white">
                          {formatUSD(initialBalance + bankLedger.netRealizedUsd)}
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}

            {bottomTab === 'trades' && (
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-slate-400 uppercase sticky top-0">
                  <tr>
                    <th className="p-3 pl-5">Hora</th>
                    <th className="p-3">Ativo / Lado</th>
                    <th className="p-3 text-right">Entrada</th>
                    <th className="p-3 text-right">Saída</th>
                    <th className="p-3 text-center">Motivo</th>
                    <th className="p-3 text-right pr-5">Resultado (Líquido)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {openPosition && (
                    <tr className="bg-emerald-950/30 border-l-2 border-emerald-400">
                      <td className="p-3 pl-5 text-emerald-300 font-mono font-bold">{openPosition.entryTime || 'AGORA'}</td>
                      <td className="p-3">
                        <span className="font-bold text-white mr-1.5">{openPosition.symbol || symbol}</span>
                        <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] mr-1.5 ${
                          openPosition.side === 'LONG' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
                        }`}>
                          {openPosition.side}
                        </span>
                        <span className="px-1.5 py-0.5 rounded font-bold text-[10px] bg-amber-500/20 text-amber-300 animate-pulse">
                          AO VIVO
                        </span>
                      </td>
                      <td className="p-3 text-right font-mono">${formatPrice(openPosition.entryPrice)}</td>
                      <td className="p-3 text-right font-mono text-slate-300">
                        {unrealizedPnl.mismatchSymbol ? (
                          <button onClick={() => setSymbol(unrealizedPnl.mismatchSymbol)} className="text-amber-300 hover:underline text-[11px]">
                            Ver {unrealizedPnl.mismatchSymbol}
                          </button>
                        ) : (
                          `$${formatPrice(currentPrice)}`
                        )}
                      </td>
                      <td className="p-3 text-center text-amber-300 font-semibold">Em Aberto</td>
                      <td className={`p-3 text-right pr-5 font-bold ${unrealizedPnl.mismatchSymbol ? 'text-slate-400' : unrealizedPnl.usd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {unrealizedPnl.mismatchSymbol
                          ? '—'
                          : `${unrealizedPnl.usd >= 0 ? '+' : ''}${formatUSD(unrealizedPnl.usd)} (${unrealizedPnl.pct >= 0 ? '+' : ''}${unrealizedPnl.pct.toFixed(2)}%)`}
                      </td>
                    </tr>
                  )}
                  {trades.length === 0 && !openPosition ? (
                    <tr>
                      <td colSpan={6} className="p-6 text-center text-slate-500">
                        Nenhuma operação encerrada ainda. O robô está analisando o mercado ao vivo — ou clique em <strong>"Treinar 500 Velas"</strong> / <strong>"Treino Contínuo"</strong>!
                      </td>
                    </tr>
                  ) : (
                    trades.map((tr) => (
                      <tr key={tr.id} className="hover:bg-slate-850/50">
                        <td className="p-3 pl-5 text-slate-400 font-mono">{tr.time}</td>
                        <td className="p-3">
                          <span className="font-bold text-white mr-1.5">{tr.symbol}</span>
                          <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] mr-1.5 ${
                            tr.side === 'LONG' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
                          }`}>
                            {tr.side}
                          </span>
                          <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                            tr.source === 'TREINO'
                              ? 'bg-indigo-500/20 text-indigo-300'
                              : 'bg-emerald-500/15 text-emerald-300'
                          }`}>
                            {tr.source === 'TREINO' ? 'TREINO' : 'AO VIVO'}
                          </span>
                        </td>
                        <td className="p-3 text-right font-mono">${formatPrice(tr.entryPrice)}</td>
                        <td className="p-3 text-right font-mono">${formatPrice(tr.exitPrice)}</td>
                        <td className="p-3 text-center text-slate-300">{tr.exitReason}</td>
                        <td className="p-3 text-right pr-5">
                          <div className="inline-flex items-center gap-2">
                            <span className={`px-2 py-0.5 rounded-full font-black text-[10px] ${
                              tr.pnlUsd >= 0
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                            }`}>
                              {tr.pnlUsd >= 0 ? '✅ SUCESSO' : '❌ PERDEU'}
                            </span>
                            <span className={`font-bold font-mono ${tr.pnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {tr.pnlUsd >= 0 ? '+' : ''}{formatUSD(tr.pnlUsd)} ({tr.pnlPct >= 0 ? '+' : ''}{(tr.pnlPct * 100).toFixed(2)}%)
                            </span>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {bottomTab === 'binance' && (
              <div className="space-y-3">
                <div className="px-5 pt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] bg-slate-950 border border-slate-800 px-3 py-1.5 rounded-xl">
                    <span className="text-slate-400">Base: <strong className="text-white">{formatUSD(initialBalance)}</strong></span>
                    <span className="text-emerald-400">Ganhos: <strong>+{formatUSD(bankLedger.grossWinsUsd)}</strong></span>
                    <span className="text-rose-400">Derrotas: <strong>-{formatUSD(bankLedger.grossLossesUsd)}</strong></span>
                    <span className={bankLedger.netRealizedUsd >= 0 ? 'text-emerald-300 font-bold' : 'text-rose-300 font-bold'}>
                      Líquido: {bankLedger.netRealizedUsd >= 0 ? '+' : ''}{formatUSD(bankLedger.netRealizedUsd)}
                    </span>
                    <span className="text-white font-black">Saldo: {formatUSD(initialBalance + bankLedger.netRealizedUsd)}</span>
                  </div>
                  <span className={`px-2.5 py-1 rounded-lg border font-semibold ${
                    filteredBrokerOrders.length >= 30
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                  }`}>
                    {filteredBrokerOrders.length >= 30
                      ? `✅ Amostra estatística válida (${filteredBrokerOrders.length} trades no ciclo atual)`
                      : `⚠️ Amostra insuficiente para comparar: ${filteredBrokerOrders.length}/30 trades mínimos (aguarde 30 a 50 trades antes de julgar o DNA)`}
                  </span>
                  {scorecardArchives.length > 0 && (
                    <span className="text-slate-400">
                      📦 {scorecardArchives.length} placar(es) antigo(s) arquivado(s) no Disco D:
                    </span>
                  )}
                </div>
                {scorecardArchives.length > 0 && (
                  <div className="mx-5 p-3 rounded-xl bg-slate-950 border border-slate-800 text-[11px] space-y-1">
                    <div className="font-bold text-slate-300">Histórico de Placares Arquivados (nunca apagados):</div>
                    {scorecardArchives.slice(0, 5).map((a) => (
                      <div key={a.id} className="flex flex-wrap justify-between text-slate-400 font-mono">
                        <span>{a.label} ({new Date(a.archivedAt).toLocaleString('pt-BR')})</span>
                        <span>{a.total} trades | {a.wins}W/{a.losses}L ({a.winRate}%) | {a.netUsd >= 0 ? '+' : ''}${a.netUsd} {a.statisticallyValid ? '✅' : '⚠️ <30t'}</span>
                      </div>
                    ))}
                  </div>
                )}
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-slate-400 uppercase sticky top-0">
                  <tr>
                    <th className="p-3 pl-5">Hora</th>
                    <th className="p-3">Order ID</th>
                    <th className="p-3">Par / Lado</th>
                    <th className="p-3 text-right">Preço Ordem</th>
                    <th className="p-3 text-right">Volume (USDT)</th>
                    <th className="p-3 text-center">Resultado</th>
                    <th className="p-3 text-right pr-5">Lucro / Prejuízo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {brokerOrders.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-slate-500">
                        Nenhuma ordem executada na Binance ainda ou corretora desconectada. Clique em <strong>Conectar Corretora</strong> no topo.
                      </td>
                    </tr>
                  ) : (
                    brokerOrders.map((o) => (
                      <tr key={`${o.symbol}-${o.orderId}`} className="hover:bg-slate-850/50">
                        <td className="p-3 pl-5 text-slate-400 font-mono">{o.time}</td>
                        <td className="p-3 font-mono text-amber-300">#{o.orderId}</td>
                        <td className="p-3">
                          <span className="font-bold text-white mr-1.5">{o.symbol}</span>
                          <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                            o.side === 'BUY' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
                          }`}>
                            {o.side === 'BUY' ? 'COMPRA' : 'VENDA'}
                          </span>
                        </td>
                        <td className="p-3 text-right font-mono">${formatPrice(o.avgPrice)}</td>
                        <td className="p-3 text-right font-mono font-bold text-white">${o.quote.toFixed(2)}</td>
                        <td className="p-3 text-center">
                          <span className={`px-2.5 py-0.5 rounded-full font-black text-[10px] border ${
                            o.outcome === 'SUCESSO'
                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                              : 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                          }`}>
                            {o.outcome === 'SUCESSO' ? '✅ SUCESSO (GANHOU)' : '❌ PERDEU'}
                          </span>
                        </td>
                        <td className={`p-3 text-right pr-5 font-mono font-bold ${
                          (o.pnlUsd || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}>
                          {(o.pnlUsd || 0) >= 0 ? '+' : ''}{formatUSD(o.pnlUsd || 0)} ({(o.pnlPct || 0) >= 0 ? '+' : ''}{(o.pnlPct || 0).toFixed(2)}%)
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
              </div>
            )}

            {bottomTab === 'audit' && (
              <div className="p-5 space-y-4 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={handleCompareTimeframes}
                    disabled={comparingTf}
                    className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold disabled:opacity-50"
                  >
                    {comparingTf ? 'Comparando 15m vs 5m...' : 'Comparar DNA: 15m vs 5m'}
                  </button>
                  <button
                    onClick={handleRunParityCheck}
                    className="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold"
                  >
                    Testar Paridade Ao Vivo × Backtest
                  </button>
                  {parityResult && (
                    <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono font-bold">
                      Paridade {parityResult.symbol} ({parityResult.timeframe}): {parityResult.matched}/{parityResult.checkedCandles} ({parityResult.parityPct}%) · {parityResult.divergencesCount} divergências
                    </span>
                  )}
                </div>

                {tfComparison && (
                  <div className="grid sm:grid-cols-2 gap-3 bg-slate-950 border border-slate-800 rounded-2xl p-3.5 font-mono">
                    <div>
                      <div className="text-emerald-400 font-bold mb-1">Timeframe 15m (Atual)</div>
                      <div>Trades: {tfComparison.tf15m?.trades} | WR: {tfComparison.tf15m?.winRate}% | PF: {tfComparison.tf15m?.profitFactor} | DD: {tfComparison.tf15m?.maxDD}% | Net: {tfComparison.tf15m?.netPct}%</div>
                    </div>
                    <div>
                      <div className="text-amber-400 font-bold mb-1">Timeframe 5m (Mesmo DNA)</div>
                      <div>Trades: {tfComparison.tf5m?.trades} | WR: {tfComparison.tf5m?.winRate}% | PF: {tfComparison.tf5m?.profitFactor} | DD: {tfComparison.tf5m?.maxDD}% | Net: {tfComparison.tf5m?.netPct}%</div>
                    </div>
                    <div className="sm:col-span-2 text-slate-300 font-sans font-semibold">
                      Recomendação: {tfComparison.recommendation}
                    </div>
                  </div>
                )}

                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 space-y-1.5">
                  <div className="font-bold text-white">Placar Real dos Vetos do Analista IA 120B (Evitou Derrota vs Bloqueou Ganho)</div>
                  {vetoScorecard && vetoScorecard.totalVetos > 0 ? (
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                      <span className="text-slate-300">Total de Vetos: <strong>{vetoScorecard.totalVetos}</strong></span>
                      <span className="text-emerald-400">Evitou Derrota: <strong>{vetoScorecard.avoidedLosses}</strong></span>
                      <span className="text-rose-400">Bloqueou Ganho: <strong>{vetoScorecard.missedWins}</strong></span>
                      <span className="text-amber-300">Acerto dos Vetos: <strong>{vetoScorecard.accuracyPct}%</strong></span>
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-400">Nenhum veto registrado ainda pelo Analista IA 120B. Assim que houver vetos, o servidor mede automaticamente se salvaram dinheiro ou bloquearam ganhos.</div>
                  )}
                </div>

                <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 space-y-1.5">
                  <div className="font-bold text-white">Documentação Rápida de Indicadores e Limites (ver INDICADORES_E_EVOLUCAO.md)</div>
                  <div className="grid md:grid-cols-2 gap-2 text-[11px] text-slate-300">
                    <div><strong>Macro 1h (%):</strong> <code>clamp(((EMA9 - EMA21) / EMA21) × 300, -1, +1)</code> em velas de 1h. Ex: -27% = EMA9 ~0,09% abaixo da EMA21 (tendência macro de baixa leve).</div>
                    <div><strong>ADX = 0,0:</strong> Ocorre se houver menos de 29 velas carregadas ou se <code>+DI + -DI == 0</code> (velas zeradas/flat no início do feed). Com 180 velas normais, ADX fica entre 10 e 60.</div>
                    <div><strong>Volume Relativo (VolRatio):</strong> <code>max(vol[n-1], vol[n-2]) / média(20 velas anteriores)</code>. Usa o máximo entre vela atual e anterior fechada para evitar falso zero no início da vela.</div>
                    <div><strong>Split 60/20/20 (Evolução):</strong> 60% Treino, 20% Validação (único usado para escolher DNA) e 20% Teste Travado (somente reportado, nunca usado para escolher).</div>
                  </div>
                </div>

                <div>
                  <div className="font-bold text-slate-300 mb-2">Log de Decisões de Não Entrada (Auditoria de Bloqueios — Disco D:)</div>
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-slate-950 text-slate-400 uppercase">
                      <tr>
                        <th className="p-2">Hora</th>
                        <th className="p-2">Par</th>
                        <th className="p-2">ADX / RSI / Macro / Vol</th>
                        <th className="p-2">Motivo do Bloqueio</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {auditDecisions.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="p-4 text-center text-slate-500">
                            Nenhuma decisão de bloqueio registrada ainda nesta sessão.
                          </td>
                        </tr>
                      ) : (
                        auditDecisions.slice(0, 40).map((d, i) => (
                          <tr key={`${d.ts}-${i}`}>
                            <td className="p-2 font-mono text-slate-400">{new Date(d.ts).toLocaleTimeString('pt-BR')}</td>
                            <td className="p-2 font-bold text-white">{d.symbol} ({d.timeframe})</td>
                            <td className="p-2 font-mono text-slate-300">ADX {d.adx} · RSI {d.rsi} · M {d.macroPct}% · V {d.volRatio}x</td>
                            <td className="p-2 text-amber-300">{d.reason}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {bottomTab === 'supervisor' && (
              <div className="p-5 space-y-5 text-xs">
                {/* Walk-Forward Readiness Checklist + Quantitative Coach */}
                <div className="grid md:grid-cols-2 gap-4">
                  <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="font-bold text-white text-sm flex items-center gap-2">
                        <ShieldCheck className="w-4 h-4 text-emerald-400" />
                        Prontidão: Testnet → Dinheiro Real
                      </h4>
                      <span className={`px-2.5 py-0.5 rounded-full font-black ${
                        localAudit.readinessScore >= 100 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'
                      }`}>
                        {localAudit.readinessScore >= 100 ? '100% Pronto' : `${localAudit.readinessScore}% (Aguardando Testnet)`}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {localAudit.checks.map((c, idx) => (
                        <div key={idx} className="flex items-center justify-between bg-slate-900/70 px-3 py-2 rounded-xl border border-slate-800/80">
                          <div className="flex items-center gap-2">
                            {c.passed ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                            ) : (
                              <XCircle className="w-4 h-4 text-slate-500 shrink-0" />
                            )}
                            <span className={c.passed ? 'text-slate-200' : 'text-slate-400'}>{c.label}</span>
                          </div>
                          <span className="font-mono font-bold text-white">{c.value}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Quantitative Coach + WhatsApp Meta AI Export */}
                  <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between space-y-3">
                    <div className="space-y-2">
                      <h4 className="font-bold text-white text-sm flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-indigo-400" />
                        Diagnóstico Automático do Supervisor
                      </h4>
                      <ul className="space-y-1.5 text-slate-300 list-disc pl-4">
                        {localAudit.tips.map((tip, i) => (
                          <li key={i}>{tip}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="flex flex-wrap gap-2 pt-2">
                      {localAudit.hasRecommendations && (
                        <button
                          onClick={handleApplyCoachSettings}
                          className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold transition"
                        >
                          Aplicar Ajustes Recomendados
                        </button>
                      )}
                      <a
                        href={buildWhatsAppReportUrl({ symbol, timeframe, brain, audit: localAudit, blindMetrics })}
                        target="_blank"
                        rel="noreferrer"
                        className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold inline-flex items-center gap-1.5 transition"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        Enviar Relatório p/ Meta AI (WhatsApp)
                      </a>
                    </div>
                  </div>
                </div>

                {/* Meta Llama 3.3 Live Supervisor (Groq) + Telegram Mobile Push */}
                <div className="grid md:grid-cols-2 gap-4">
                  <div className="bg-slate-950 border border-purple-500/30 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h4 className="font-bold text-white text-sm flex items-center gap-2">
                          <Brain className="w-4 h-4 text-purple-400" />
                          Auditoria ao Vivo com IA Meta (Llama 3.3 70B)
                        </h4>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          {serverLlamaReady
                            ? 'Conectada com segurança via servidor local (.env) — pronta para vigiar o robô!'
                            : 'Use sua chave da Groq (Meta Llama 3.3) para vigiar e melhorar o robô.'}
                        </p>
                      </div>
                      {serverLlamaReady && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold shrink-0">
                          Conectada
                        </span>
                      )}
                    </div>
                    <label className="flex items-center justify-between bg-slate-900/70 px-3 py-1.5 rounded-xl border border-slate-800 cursor-pointer text-[11px]">
                      <span className="text-purple-200 font-semibold">Auto-vigiar a cada 15 operações</span>
                      <input
                        type="checkbox"
                        checked={autoMetaWatch}
                        onChange={(e) => setAutoMetaWatch(e.target.checked)}
                        className="accent-purple-500 w-3.5 h-3.5"
                      />
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="password"
                        value={groqApiKey}
                        onChange={(e) => setGroqApiKey(e.target.value)}
                        placeholder={serverLlamaReady ? 'Chave já ativa no servidor local (opcional)' : 'Cole sua Groq API Key (gsk_...)'}
                        className="flex-1 bg-slate-900 border border-slate-700 text-white px-3 py-2 rounded-xl focus:outline-none focus:border-purple-400"
                      />
                      <button
                        onClick={handleAskMetaLlama}
                        disabled={metaCoachLoading}
                        className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold transition disabled:opacity-50"
                      >
                        {metaCoachLoading ? 'Analisando...' : 'Consultar Meta IA'}
                      </button>
                    </div>
                    {metaCoachError && <div className="text-rose-400 text-[11px]">{metaCoachError}</div>}
                    {metaCoachReply && (
                      <div className="p-3 bg-slate-900 border border-slate-800 rounded-xl text-slate-200 whitespace-pre-wrap leading-relaxed max-h-44 overflow-y-auto">
                        {metaCoachReply}
                      </div>
                    )}
                  </div>

                  {/* Telegram Push Alerts */}
                  <div className="bg-slate-950 border border-sky-500/30 rounded-2xl p-4 space-y-3">
                    <div>
                      <h4 className="font-bold text-white text-sm flex items-center gap-2">
                        <Send className="w-4 h-4 text-sky-400" />
                        Alertas no Celular (Telegram Bot)
                      </h4>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Receba o resumo de desempenho e alertas do robô direto no seu celular.
                      </p>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="password"
                        value={tgToken}
                        onChange={(e) => setTgToken(e.target.value)}
                        placeholder="Bot Token (@BotFather)"
                        className="bg-slate-900 border border-slate-700 text-white px-3 py-2 rounded-xl focus:outline-none focus:border-sky-400"
                      />
                      <input
                        type="text"
                        value={tgChatId}
                        onChange={(e) => setTgChatId(e.target.value)}
                        placeholder="Seu Chat ID"
                        className="bg-slate-900 border border-slate-700 text-white px-3 py-2 rounded-xl focus:outline-none focus:border-sky-400"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <button
                        onClick={handleSendTelegram}
                        className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold transition"
                      >
                        Enviar Resumo p/ Meu Celular
                      </button>
                      {tgStatus && <span className="text-[11px] text-sky-300">{tgStatus}</span>}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {bottomTab === 'lessons' && (
              <div className="divide-y divide-slate-800/70">
                {(!brain.lessonsLearned || brain.lessonsLearned.length === 0) ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    Nenhuma lição registrada ainda. Cada operação encerrada gera um aprendizado na Q-Table e nos pesos dos indicadores.
                  </div>
                ) : (
                  brain.lessonsLearned.map((l) => (
                    <div key={l.id} className="p-3.5 px-5 flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-2.5">
                        {l.outcome === 'WIN' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                        )}
                        <span className="text-slate-200">{l.text}</span>
                      </div>
                      <span className="text-slate-500 font-mono shrink-0">{l.time}</span>
                    </div>
                  ))
                )}
              </div>
            )}

            {bottomTab === 'qtable' && (
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-slate-400 uppercase sticky top-0">
                  <tr>
                    <th className="p-3 pl-5">Estado de Mercado</th>
                    <th className="p-3 text-right">Q(BUY)</th>
                    <th className="p-3 text-right">Q(SELL)</th>
                    <th className="p-3 text-right pr-5">Q(HOLD)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {qStatesCount === 0 ? (
                    <tr>
                      <td colSpan={4} className="p-6 text-center text-slate-500">
                        Q-Table vazia. Clique em "Treinar IA (500 Velas)" ou aguarde operações ao vivo.
                      </td>
                    </tr>
                  ) : (
                    Object.entries(brain.qTable).map(([state, vals]) => (
                      <tr key={state} className="hover:bg-slate-850/50">
                        <td className="p-3 pl-5 font-mono text-indigo-300">{state}</td>
                        <td className={`p-3 text-right font-mono font-bold ${vals.BUY >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {vals.BUY.toFixed(3)}
                        </td>
                        <td className={`p-3 text-right font-mono font-bold ${vals.SELL >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {vals.SELL.toFixed(3)}
                        </td>
                        <td className="p-3 text-right pr-5 font-mono text-slate-400">
                          {vals.HOLD.toFixed(3)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
