import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { CANDLE_INTERVAL_MS } from './src/engine/candleLearner.js';

export function startPaperDashboard(port, getState) {
  const html = readFile(new URL('./paper-dashboard.html', import.meta.url), 'utf8');
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'GET') return res.writeHead(405).end();
    if (req.url === '/api/status') {
      const state = getState();
      const position = state.position && { entryPrice: state.position.entryPrice, cost: state.position.cost };
      const trades = state.trades.slice(0, 20).map(({ time, entryTime, exitReason, pnlUsd, entryPrice, exitPrice, entryStateKey, fees }) => ({
        time, entryTime, exitReason, pnlUsd, entryPrice, exitPrice, entryStateKey, fees,
      }));
      const learner = state.candleLearner;
      const candleTraining = learner && {
        historical: learner.historical, initial: learner.initial || 0, catchUp: learner.catchUp || 0, live: learner.live, correct: learner.correct,
        noGainCorrect: learner.noGainCorrect, pending: learner.pending.length,
        lastResolved: learner.lastResolved ? learner.lastResolved + CANDLE_INTERVAL_MS : null,
        recentLive: (learner.recentLive || []).map(({ predictedAt, evaluatedAt, ...evaluation }) => ({
          ...evaluation, predictedAt: predictedAt + CANDLE_INTERVAL_MS, evaluatedAt: evaluatedAt + CANDLE_INTERVAL_MS,
        })),
        scheduled: learner.pending.map(({ due, origin, historical, score }) => ({
          closeAt: due + CANDLE_INTERVAL_MS, origin, historical, predictedGain: score > 0.5,
        })),
        missing: learner.missing || 0,
      };
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify({
        position, trades, learned: state.brain.totalTrades - (state.training?.historicalSamplesInMemory ??
          (state.training?.adopted ? state.training.trainedTrades : 0)),
        decisionsCount: state.decisionsCount ?? 0,
        training: state.training, liveDecisions: state.liveDecisions || [],
        researchCycles: state.research?.cycles || [],
        candleTraining,
        decision: state.lastDecision,
        lastCandle: state.lastCandle, checkedAt: state.checkedAt, candles: state.chart || [],
        netPnl: state.paperPnl ?? state.trades.reduce((sum, trade) => sum + trade.pnlUsd, 0),
      }));
    }
    if (req.url !== '/') return res.writeHead(404).end();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(await html);
  });
  server.listen(port, '0.0.0.0', () => console.log(`Dashboard de simulação na porta ${port}`));
}
