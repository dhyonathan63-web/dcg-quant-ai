import { setTimeout as pause } from 'node:timers/promises';
import { createInitialBrain } from './src/engine/rlAgent.js';
import { trainOnHistoricalCandles } from './src/engine/trainer.js';

console.log('DCG Quant AI | Replay local com velas sintéticas e saldo simulado');
console.log('Cada rodada usa 500 velas novas. Os últimos 30% são avaliados com o aprendizado desligado.');

let brain = createInitialBrain();
let price = 100;
for (let round = 1; round <= 6; round++) {
  const candles = Array.from({ length: 500 }, (_, index) => {
    const step = (round - 1) * 500 + index;
    const open = price;
    const trend = Math.floor(step / 85) % 2 === 0 ? 1 : -1;
    price *= 1 + trend * 0.002 + Math.sin(step * 0.73) * 0.008;
    return {
      open,
      close: price,
      high: Math.max(open, price) * 1.001,
      low: Math.min(open, price) * 0.999,
      volume: step % 7 === 0 ? 2400 : 1000,
      timeLabel: String(step + 1),
    };
  });
  const result = trainOnHistoricalCandles(brain, candles, {});
  brain = result.brain;
  console.log(
    `Rodada ${round}/6 | Treino: ${result.trainMetrics.tradesCount} operações | ` +
    `Memória: ${brain.totalTrades} operações aprendidas, ${Object.keys(brain.qTable).length} estados | ` +
    `Teste da rodada: ${result.blindMetrics.tradesCount} operações, saldo US$ ${result.blindMetrics.finalBalance.toFixed(2)}`,
  );
  if (round < 6) await pause(1000);
}

console.log('Replay concluído. A memória deste replay fica em memória durante a execução.');
