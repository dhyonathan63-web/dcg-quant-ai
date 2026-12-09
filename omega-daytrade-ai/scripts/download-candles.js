// Baixa velas reais da Binance (dados públicos) para o backtest.
// Uso: node scripts/download-candles.js
// Período padrão: 2026-07-11 até agora (~150 dias, 15m + 4h, 3 pares).

import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from '../src/config.js';
import { fetchKlinesRange } from '../src/binance.js';

const DATA_DIR = path.join(process.cwd(), 'data');
const START = Date.UTC(2026, 6, 11); // 11 jul 2026
const END = Date.now();

fs.mkdirSync(DATA_DIR, { recursive: true });

for (const pair of CONFIG.pairs) {
  for (const interval of [CONFIG.timeframe, CONFIG.macroTimeframe]) {
    const file = path.join(DATA_DIR, `candles-${pair}-${interval}.json`);
    console.log(`Baixando ${pair} ${interval}...`);
    const candles = await fetchKlinesRange(pair, interval, START, END);
    fs.writeFileSync(file, JSON.stringify(candles));
    console.log(`  ${candles.length} velas -> ${file} (${new Date(candles[0].t).toISOString().slice(0, 10)} a ${new Date(candles[candles.length - 1].t).toISOString().slice(0, 10)})`);
  }
}
console.log('Pronto. Rode: npm run backtest');
