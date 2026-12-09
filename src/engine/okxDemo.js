import { createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const ORIGIN = 'https://openapi.okx.com';
const PAIR = 'BTC-USDT';

export function createOkxDemo({ key, secret, passphrase }, fetcher = fetch) {
  async function request(path, { body, signed = false } = {}) {
    const method = body ? 'POST' : 'GET';
    const payload = body ? JSON.stringify(body) : '';
    const headers = { 'Content-Type': 'application/json', 'x-simulated-trading': '1' };
    if (signed) {
      const timestamp = new Date().toISOString();
      Object.assign(headers, {
        'OK-ACCESS-KEY': key,
        'OK-ACCESS-PASSPHRASE': passphrase,
        'OK-ACCESS-TIMESTAMP': timestamp,
        'OK-ACCESS-SIGN': createHmac('sha256', secret).update(timestamp + method + path + payload).digest('base64'),
      });
    }
    const response = await fetcher(ORIGIN + path, {
      method, headers, body: body ? payload : undefined, signal: AbortSignal.timeout(12_000),
    });
    const result = await response.json();
    if (!response.ok || result.code !== '0') throw new Error(`OKX Demo HTTP ${response.status}: ${result.msg || result.code}`);
    return result.data;
  }

  return {
    async verify() {
      await request('/api/v5/account/balance?ccy=USDT', { signed: true });
      const [instrument] = await request(`/api/v5/public/instruments?instType=SPOT&instId=${PAIR}`);
      const lotSize = Number(instrument?.lotSz);
      if (!(lotSize > 0) || instrument.state !== 'live') throw new Error('Mercado Spot BTC-USDT indisponível');
      return lotSize;
    },
    async candles() {
      const rows = await request(`/api/v5/market/candles?instId=${PAIR}&bar=15m&limit=101`);
      return rows.filter((row) => row[8] === '1').reverse().map(([time, open, high, low, close, volume]) => ({
        time: Number(time), open: Number(open), high: Number(high), low: Number(low), close: Number(close), volume: Number(volume),
      }));
    },
    async fill(side, amount, clientId) {
      const [placed] = await request('/api/v5/trade/order', {
        signed: true,
        body: {
          instId: PAIR, tdMode: 'cash', clOrdId: clientId, side: side.toLowerCase(), ordType: 'market',
          tgtCcy: side === 'BUY' ? 'quote_ccy' : 'base_ccy', sz: String(amount),
          banAmend: true,
        },
      });
      if (placed?.sCode !== '0' || !placed.ordId) throw new Error(placed?.sMsg || 'Ordem demo sem confirmação');
      for (let attempt = 0; attempt < 6; attempt++) {
        const [order] = await request(`/api/v5/trade/order?instId=${PAIR}&ordId=${encodeURIComponent(placed.ordId)}`, { signed: true });
        if (order?.state === 'canceled') break;
        if (order?.state === 'filled') {
          const quantity = Number(order.accFillSz);
          const quote = quantity * Number(order.avgPx);
          const fee = -Number(order.fee);
          if (!(quantity > 0 && quote > 0) || !Number.isFinite(fee) || (fee && !['BTC', 'USDT'].includes(order.feeCcy))) {
            throw new Error('Execução demo com valores ou moeda de taxa inesperados');
          }
          return {
            orderId: order.ordId,
            executedQty: quantity,
            cummulativeQuoteQty: quote,
            fills: fee ? [{ commissionAsset: order.feeCcy, commission: fee }] : [],
          };
        }
        if (attempt < 5) await delay(1500);
      }
      throw new Error('Execução integral demo não confirmada');
    },
  };
}
