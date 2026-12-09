/**
 * Real-time market data feed via Binance public REST + WebSocket APIs.
 * Includes Order Book Imbalance (/api/v3/depth) and Multi-Timeframe Macro Trend.
 */
import { calcEMASeries } from './indicators.js';

export const SUPPORTED_PAIRS = [
  { symbol: 'BTCUSDT', label: 'BTC / USDT', name: 'Bitcoin', base: 'BTC' },
  { symbol: 'ETHUSDT', label: 'ETH / USDT', name: 'Ethereum', base: 'ETH' },
  { symbol: 'SOLUSDT', label: 'SOL / USDT', name: 'Solana', base: 'SOL' },
  { symbol: 'BNBUSDT', label: 'BNB / USDT', name: 'BNB', base: 'BNB' },
  { symbol: 'XRPUSDT', label: 'XRP / USDT', name: 'Ripple', base: 'XRP' },
];

export const TIMEFRAMES = [
  { id: '15m', label: '15 min (Recomendado)' },
  { id: '1h', label: '1 hora (Alta Precisão)' },
  { id: '5m', label: '5 min (Day Trade)' },
  { id: '1m', label: '1 min (Scalping)' },
];

export async function fetchHistoricalCandles(symbol = 'BTCUSDT', interval = '1m', limit = 250) {
  const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Erro ao carregar velas de ${symbol} (${res.status})`);
  }
  const raw = await res.json();
  return raw.map((k) => ({
    time: k[0],
    timeLabel: new Date(k[0]).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    open: parseFloat(k[1]),
    high: parseFloat(k[2]),
    low: parseFloat(k[3]),
    close: parseFloat(k[4]),
    volume: parseFloat(k[5]),
  }));
}

/**
 * Fetches top 20 bids/asks from Binance Order Book to measure live buying vs selling pressure [-1, +1].
 */
export async function fetchOrderBookImbalance(symbol = 'BTCUSDT') {
  const url = `https://api.binance.com/api/v3/depth?symbol=${symbol}&limit=20`;
  const res = await fetch(url);
  if (!res.ok) return { imbalance: 0, buyPressurePct: 50 };
  const data = await res.json();
  const bidVol = (data.bids || []).reduce((acc, [p, q]) => acc + parseFloat(p) * parseFloat(q), 0);
  const askVol = (data.asks || []).reduce((acc, [p, q]) => acc + parseFloat(p) * parseFloat(q), 0);
  const total = bidVol + askVol;
  if (total <= 0) return { imbalance: 0, buyPressurePct: 50 };
  const imbalance = (bidVol - askVol) / total; // [-1, +1]
  const buyPressurePct = (bidVol / total) * 100;
  return {
    imbalance: Number(imbalance.toFixed(4)),
    buyPressurePct: Number(buyPressurePct.toFixed(1)),
  };
}

/**
 * Fetches higher-timeframe (15m or 1h) candles to determine Macro Trend [-1, +1].
 */
export async function fetchMacroTrend(symbol = 'BTCUSDT', macroInterval = '15m') {
  const candles = await fetchHistoricalCandles(symbol, macroInterval, 40);
  const closes = candles.map((c) => c.close);
  if (closes.length < 22) return 0;
  const ema9 = calcEMASeries(closes, 9);
  const ema21 = calcEMASeries(closes, 21);
  const last9 = ema9[ema9.length - 1];
  const last21 = ema21[ema21.length - 1];
  const diffPct = last21 > 0 ? (last9 - last21) / last21 : 0;
  return Number(Math.max(-1, Math.min(1, diffPct * 220)).toFixed(4));
}

/**
 * Fetches 120 1h candles (EMA 50 vs EMA 100 ≈ EMA 200 vs EMA 400 on 15m) to determine 4h Macro Trend: +1 (UP), -1 (DOWN), 0 (NEUTRAL).
 */
export async function fetchMacro4hTrend(symbol = 'ETHUSDT') {
  const candles = await fetchHistoricalCandles(symbol, '1h', 120);
  const closes = candles.map((c) => c.close);
  if (closes.length < 100) return 0;
  const ema50 = calcEMASeries(closes, 50);
  const ema100 = calcEMASeries(closes, 100);
  const last50 = ema50[ema50.length - 1];
  const last100 = ema100[ema100.length - 1];
  if (!last100) return 0;
  return last50 >= last100 ? 1 : -1;
}

export function subscribeLiveKline(symbol, interval, onCandleUpdate, onStatusChange) {
  const stream = `${symbol.toLowerCase()}@kline_${interval}`;
  const ws = new WebSocket(`wss://stream.binance.com:9443/ws/${stream}`);

  ws.onopen = () => {
    if (onStatusChange) onStatusChange('CONNECTED');
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (!msg.k) return;
      const k = msg.k;
      const candle = {
        time: k.t,
        timeLabel: new Date(k.t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        open: parseFloat(k.o),
        high: parseFloat(k.h),
        low: parseFloat(k.l),
        close: parseFloat(k.c),
        volume: parseFloat(k.v),
        isClosed: k.x,
      };
      onCandleUpdate(candle);
    } catch {
      // ignore malformed frame
    }
  };

  ws.onerror = () => {
    if (onStatusChange) onStatusChange('ERROR');
  };

  ws.onclose = () => {
    if (onStatusChange) onStatusChange('DISCONNECTED');
  };

  return () => {
    try {
      ws.close();
    } catch {
      // ignore
    }
  };
}
