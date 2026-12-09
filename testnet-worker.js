import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createInitialBrain, learnFromTrade } from './src/engine/rlAgent.js';
import { startPaperDashboard } from './paper-dashboard.js';
import {
  advancePaperResearch, evaluatePaperHistory, paperFill, PAPER_ORDER_USD, positionFromFill, tradeFromFill,
  workerDecision, workerFeatures,
} from './src/engine/paperPolicy.js';
import { createOkxDemo } from './src/engine/okxDemo.js';
import { advanceCandleLearner } from './src/engine/candleLearner.js';

const base = 'https://testnet.binance.vision';
const symbol = 'BTCUSDT';
const intervalMs = 900_000;
const apiKey = process.env.DCG_TESTNET_KEY;
const secret = process.env.DCG_TESTNET_SECRET;
const size = Number(process.env.DCG_TESTNET_ORDER_USDT);
const okxRequested = process.env.DCG_BROKER === 'OKX_DEMO';
const okxCredentials = {
  key: process.env.DCG_OKX_DEMO_KEY,
  secret: process.env.DCG_OKX_DEMO_SECRET,
  passphrase: process.env.DCG_OKX_DEMO_PASSPHRASE,
};
const okx = okxRequested ? createOkxDemo(okxCredentials) : null;
const paper = !okx && !apiKey && !secret;
const mode = paper ? 'PAPER' : okx ? 'OKX_DEMO' : 'TESTNET';
const directory = paper ? 'data/paper-worker' : okx ? 'data/okx-demo-worker' : 'data/testnet-worker';
const statePath = `${directory}/state.json`;

async function request(path, params = {}, method = 'GET', signed = false) {
  const query = new URLSearchParams(params);
  if (signed) {
    query.set('timestamp', String(Date.now()));
    query.set('signature', createHmac('sha256', secret).update(query.toString()).digest('hex'));
  }
  const response = await fetch(`${base}${path}?${query}`, {
    method,
    headers: signed ? { 'X-MBX-APIKEY': apiKey } : {},
    signal: AbortSignal.timeout(12_000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`Binance HTTP ${response.status}: ${result.msg || 'falha na solicitação'}`);
  return result;
}

async function save(state) {
  await writeFile(`${statePath}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(`${statePath}.tmp`, statePath);
}

async function loadCandles() {
  if (okx) return okx.candles();
  if (paper) {
    const response = await fetch('https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=15', {
      signal: AbortSignal.timeout(12_000),
    });
    const data = await response.json();
    if (!response.ok || data.error?.length) throw new Error(`Kraken HTTP ${response.status}: ${data.error?.join(', ') || 'falha na consulta'}`);
    const rows = Object.values(data.result).find(Array.isArray);
    return rows.slice(-701, -1).map(([time, open, high, low, close, , volume]) => ({
      time: time * 1000, open: Number(open), high: Number(high), low: Number(low),
      close: Number(close), volume: Number(volume), timeLabel: new Date(time * 1000).toISOString(),
    }));
  }
  const raw = await request('/api/v3/klines', { symbol, interval: '15m', limit: 100 });
  return raw.filter((candle) => Number(candle[6]) < Date.now()).map((candle) => ({
    time: candle[0], open: Number(candle[1]), high: Number(candle[2]), low: Number(candle[3]),
    close: Number(candle[4]), volume: Number(candle[5]),
  }));
}

async function prepareHistoricalTraining(state, candles) {
  if (state.training?.windows || candles.length < 200) return state;
  // Exclude the most recent closed candle, reserved for the live evaluation.
  const history = candles.slice(0, -1);
  const { initialTraining: trained, trainCandles, windows } = evaluatePaperHistory(history);
  const adopt = !state.position && state.brain.totalTrades === 0 && trained.metrics.tradesCount > 0;
  const next = {
    ...state,
    brain: adopt ? trained.brain : state.brain,
    training: {
      trainCandles,
      trainedTrades: trained.metrics.tradesCount,
      adopted: adopt,
      historicalSamplesInMemory: adopt ? trained.metrics.tradesCount :
        (state.training?.adopted ? state.training.trainedTrades : 0),
      windows,
    },
  };
  await save(next);
  console.log('Treino histórico concluído', JSON.stringify(next.training));
  return next;
}

async function fill(state, side, amount, candleTime, price) {
  const clientId = okx ? `dcg${side.toLowerCase()}${candleTime}` : `dcg-${side.toLowerCase()}-${candleTime}`;
  if (paper) {
    const { quantity, quote, fee } = paperFill(side, Number(amount.quoteOrderQty || amount.quantity), price);
    return {
      orderId: `paper-${clientId}`,
      executedQty: quantity,
      cummulativeQuoteQty: quote,
      fills: [{ commissionAsset: 'USDT', commission: fee }],
    };
  }
  state.pending = { clientId, side, candleTime };
  await save(state);
  if (okx) return okx.fill(side, amount.quoteOrderQty || amount.quantity, clientId);
  const order = await request('/api/v3/order', {
    symbol, side, type: 'MARKET', newOrderRespType: 'FULL', newClientOrderId: clientId, ...amount,
  }, 'POST', true);
  if (order.status !== 'FILLED' || !(Number(order.executedQty) > 0) || !(Number(order.cummulativeQuoteQty) > 0)) {
    throw new Error('Ordem sem execução integral confirmada');
  }
  return order;
}

async function main() {
  if (okx && !Object.values(okxCredentials).every(Boolean)) {
    throw new Error('Configure as três credenciais da OKX Demo antes de ativar esse modo.');
  }
  if (!paper && (!Number.isFinite(size) || size <= 0 || size > 100)) {
    throw new Error('Configure DCG_TESTNET_ORDER_USDT com um valor positivo de até 100.');
  }
  if (!paper && !okx && (!apiKey || !secret)) {
    throw new Error('Configure DCG_TESTNET_KEY, DCG_TESTNET_SECRET e DCG_TESTNET_ORDER_USDT (até 100 USDT).');
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let state;
  try {
    state = JSON.parse(await readFile(statePath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { brain: createInitialBrain(), lastCandle: 0, position: null, trades: [] };
  }
  if (state.pending) throw new Error(`Ordem pendente ${state.pending.clientId}. Confira na Testnet antes de retomar.`);
  if (paper && process.env.PORT) startPaperDashboard(Number(process.env.PORT), () => state);
  let step;
  let decimals;
  if (okx) {
    step = await okx.verify();
    decimals = Math.max(0, Math.ceil(-Math.log10(step)));
  } else if (!paper) {
    await request('/api/v3/account', {}, 'GET', true);
    const info = await request('/api/v3/exchangeInfo', { symbol });
    const filters = info.symbols[0].filters;
    const marketLot = filters.find((item) => item.filterType === 'MARKET_LOT_SIZE');
    const lot = filters.find((item) => item.filterType === 'LOT_SIZE');
    step = Math.max(Number(marketLot?.stepSize ?? 0), Number(lot.stepSize));
    decimals = Math.max(0, Math.ceil(-Math.log10(step)));
  }
  console.log(`DCG Quant AI | ${mode} | ${paper ? 'Kraken BTC/USD' : okx ? 'OKX Demo BTC/USDT' : 'Binance Testnet BTC/USDT'} 15m | memória: ${statePath}`);

  while (true) {
    try {
      const candles = await loadCandles();
      const last = candles.at(-1);
      if (paper && last && Date.now() - last.time <= intervalMs * 2) {
        state.checkedAt = Date.now();
        state.chart = candles.slice(-80).map(({ time, close }) => ({ time, close }));
        state = await prepareHistoricalTraining(state, candles);
        const candleLearner = advanceCandleLearner(candles, state.candleLearner);
        if (candleLearner) {
          const next = { ...state, candleLearner };
          await save(next);
          state = next;
          console.log('Treino por vela', { historical: candleLearner.historical, live: candleLearner.live });
        }
        const research = advancePaperResearch(candles, state.research);
        if (research) {
          const next = { ...state, research };
          await save(next);
          state = next;
          console.log('Rodada de pesquisa simulada', JSON.stringify(research.cycles[0]));
        }
      }
      if (!last || last.time <= state.lastCandle || Date.now() - last.time > intervalMs * 2) {
        await delay(15_000);
        continue;
      }
      const features = workerFeatures(candles);
      if (!features) throw new Error('Histórico insuficiente');
      let decision = 'Aguardando';
      let action = 'Aguardou sinal';
      const position = state.position;
      const signal = workerDecision(state.brain, features, position);
      if (position) {
        decision = signal.reason;
        action = signal.action === 'SELL' ? 'Encerrou compra' : 'Manteve posição';
        if (signal.action === 'SELL') {
          const order = await fill(state, 'SELL', { quantity: position.quantity }, last.time, last.close);
          const quote = Number(order.cummulativeQuoteQty);
          const filled = Number(order.executedQty);
          const quoteFee = (order.fills || []).filter((item) => item.commissionAsset === 'USDT')
            .reduce((sum, item) => sum + Number(item.commission), 0);
          const trade = {
            ...tradeFromFill(position, filled, quote, quoteFee, signal.reason, last.time),
            exitOrderId: order.orderId,
          };
          state.brain = learnFromTrade(state.brain, trade, features);
          if (paper) {
            const previousPnl = state.paperPnl ?? state.trades.reduce((sum, item) => sum + item.pnlUsd, 0);
            state.paperPnl = previousPnl + trade.pnlUsd;
          }
          state.trades = [trade, ...state.trades].slice(0, 200);
          state.position = null;
        }
      } else {
        decision = signal.reason;
        if (signal.action === 'BUY') {
          action = 'Abriu compra';
          const order = await fill(state, 'BUY', { quoteOrderQty: (paper ? PAPER_ORDER_USD : size).toFixed(2) }, last.time, last.close);
          const filled = Number(order.executedQty);
          const quote = Number(order.cummulativeQuoteQty);
          const fee = (asset) => (order.fills || []).filter((item) => item.commissionAsset === asset)
            .reduce((sum, item) => sum + Number(item.commission), 0);
          const quantity = paper ? filled : (Math.floor((filled - fee('BTC')) / step + 1e-9) * step).toFixed(decimals);
          if (!(Number(quantity) > 0)) throw new Error('Quantidade abaixo do lote de saída');
          state.position = {
            ...positionFromFill(features, filled, quote, fee('USDT'), last.time),
            quantity, entryOrderId: order.orderId,
          };
        }
        if (signal.action === 'SELL') action = 'Venda sem posição · aguardou';
      }
      state.lastCandle = last.time;
      state.lastDecision = decision;
      const next = {
        ...state,
        pending: null,
        decisionsCount: (state.decisionsCount || 0) + 1,
        liveDecisions: [{ time: last.time, close: last.close, action, decision }, ...(state.liveDecisions || [])].slice(0, 40),
      };
      await save(next);
      state = next;
      console.log(mode, new Date(last.time).toISOString(), decision, '| Aprendidas:', state.brain.totalTrades);
    } catch (error) {
      if (state.pending) throw new Error(`Ordem ${state.pending.clientId} precisa de conferência. ${error.message}`);
      console.error('Falha ao processar vela:', error.message);
    }
    await delay(15_000);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
