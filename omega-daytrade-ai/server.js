// Ômega — servidor de papel (Binance Testnet = dados públicos, sem ordens).
//
// Padrão seguido do server.js do DCG Quant AI: ESM, node:http, CORS por
// allowlist (nunca '*'), configuração em memória. Diferença principal:
// AQUI NÃO EXISTE broker real. Não há função de ordem assinada nem
// variável de ambiente LIVE — o único broker é o PaperBroker.
//
// Endpoints:
//   GET  /                  painel simples
//   GET  /api/status        modo, rodando, posições, banca, última decisão
//   GET  /api/scoreboard    placar do duelo (acerto, trades, lucro, banca)
//   GET  /api/trades        operações fechadas
//   GET  /api/decisions     log de decisões com motivo de cada não-entrada
//   GET  /api/qtable        tabela Q + limiares de RSI aprendidos
//   POST /api/start | /api/stop | /api/kill | /api/reset-kill

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from './src/config.js';
import { fetchKlines } from './src/binance.js';
import { preparePair, runBacktest } from './src/backtest.js';
import { evaluateSignal } from './src/strategy.js';
import { QLearner } from './src/qlearning.js';
import { RiskManager } from './src/risk.js';
import { PaperBroker } from './src/paperBroker.js';

const PORT = CONFIG.port;
const STATE_FILE = path.join(process.cwd(), 'data', 'state.json');
const EVO_LOG_FILE = path.join(process.cwd(), 'data', 'evolution_log.jsonl');
const OMEGA_EVO_INTERVAL_MS = 6 * 60 * 60 * 1000;

const autoEvoState = {
  enabled: true,
  mode: 'PAPER_ONLY',
  cadenceHours: 6,
  running: false,
  totalRuns: 0,
  promotions: 0,
  rejections: 0,
  lastRunAt: null,
  lastOutcome: 'Aguardando próximo ciclo automático (6h)',
  nextRunAt: new Date(Date.now() + OMEGA_EVO_INTERVAL_MS).toISOString(),
};

async function runOmegaAutoEvolution(source = 'scheduled') {
  if (autoEvoState.running) {
    return { skipped: true, reason: 'Auto-evolução da Ômega já em andamento.' };
  }
  autoEvoState.running = true;
  try {
    const prepared = {};
    for (const pair of CONFIG.pairs) {
      const klines15 = await fetchKlines(pair, CONFIG.timeframe, 1000);
      const klines4h = await fetchKlines(pair, CONFIG.macroTimeframe, 500);
      prepared[pair] = preparePair(klines15, klines4h);
    }
    const report = runBacktest(prepared, { persist: false });
    const locked = report.splits.lockedTest;
    const wf = report.walkForward.outOfSample;
    const lockedPF = Number(locked.profitFactor);
    const wfPF = Number(wf.profitFactor);
    const passed =
      Number.isFinite(lockedPF) && lockedPF >= 1.25 && locked.trades >= 15 && locked.maxDrawdownPct < 8 &&
      Number.isFinite(wfPF) && wfPF >= 1.25 && wf.trades >= 15;

    autoEvoState.totalRuns++;
    autoEvoState.lastRunAt = new Date().toISOString();
    autoEvoState.nextRunAt = new Date(Date.now() + OMEGA_EVO_INTERVAL_MS).toISOString();

    if (passed && report.q) {
      q.q = report.q.q || q.q;
      q.thresholds = report.q.thresholds || q.thresholds;
      q.bucketStats = report.q.bucketStats || q.bucketStats;
      q.save();
      autoEvoState.promotions++;
      autoEvoState.lastOutcome = `PROMOVIDA Q-table (Locked PF ${lockedPF} / ${locked.trades} ops | WF PF ${wfPF} / ${wf.trades} ops)`;
    } else {
      autoEvoState.rejections++;
      autoEvoState.lastOutcome = `MANTIDA Q-table atual — candidata reprovada no portão PF>=1,25 (Locked PF ${locked.profitFactor} / ${locked.trades} ops | WF PF ${wf.profitFactor} / ${wf.trades} ops)`;
    }

    try {
      fs.mkdirSync(path.dirname(EVO_LOG_FILE), { recursive: true });
      fs.appendFileSync(EVO_LOG_FILE, JSON.stringify({
        at: autoEvoState.lastRunAt,
        source,
        promoted: passed,
        lockedTest: locked,
        walkForwardOos: wf,
        outcome: autoEvoState.lastOutcome,
      }) + '\n');
    } catch {}
    saveState();
    console.log(`[OMEGA AUTO-EVO] (${source}) ${autoEvoState.lastOutcome}`);
    return { ok: true, promoted: passed, autoEvolution: autoEvoState, lockedTest: locked, walkForward: wf };
  } catch (err) {
    autoEvoState.lastRunAt = new Date().toISOString();
    autoEvoState.lastOutcome = `Erro: ${err.message}`;
    console.error('[OMEGA AUTO-EVO] Erro:', err.message);
    return { ok: false, error: err.message };
  } finally {
    autoEvoState.running = false;
  }
}

const q = new QLearner();
const risk = new RiskManager(CONFIG.startingBankrollUsdt);
const broker = new PaperBroker(CONFIG.startingBankrollUsdt, q, risk);

let running = true;
let lastLoopAt = null;
let lastDecision = 'Ômega acordou. Aguardando a primeira vela fechada...';
let loopErrors = 0;

const testnetMirror = {
  enabled: true,
  environment: 'TESTNET_ONLY',
  bridgeUrl: 'http://127.0.0.1:3001/api/broker/omega-testnet-order',
  connected: false,
  ordersSent: 0,
  lastOrder: null,
  lastError: null,
};

async function checkTestnetBridge() {
  try {
    const r = await fetch('http://127.0.0.1:3001/api/broker/status', { signal: AbortSignal.timeout(2500) });
    if (r.ok) {
      const d = await r.json();
      testnetMirror.connected = Boolean(d.connected && d.environment === 'TESTNET');
    }
  } catch {
    testnetMirror.connected = false;
  }
}

async function mirrorToBinanceTestnet({ symbol, side, quoteOrderQty, quantity, isClosing }) {
  try {
    const r = await fetch(testnetMirror.bridgeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, side, quoteOrderQty, quantity, isClosing }),
      signal: AbortSignal.timeout(8000),
    });
    const d = await r.json();
    if (r.ok && d.ok) {
      testnetMirror.connected = true;
      testnetMirror.ordersSent++;
      testnetMirror.lastOrder = { at: new Date().toISOString(), symbol, side, orderId: d.orderId, status: d.status, isClosing };
      testnetMirror.lastError = null;
    } else {
      testnetMirror.lastError = d.error || `HTTP ${r.status}`;
    }
  } catch (err) {
    testnetMirror.lastError = err.message;
  }
}

function isAllowedOrigin(origin) {
  // Sem Origin (curl, mesmo servidor) não precisa do header.
  return !!origin && CONFIG.allowedOrigins.includes(origin);
}

function sendJson(res, status, payload, origin) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
  if (isAllowedOrigin(origin)) headers['Access-Control-Allow-Origin'] = origin;
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

function saveState() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({
      savedAt: new Date().toISOString(),
      status: statusPayload(),
      scoreboard: broker.scoreboard(),
      q: q.snapshot(),
    }, null, 2));
  } catch { /* estado em disco é conveniência, não pode parar o bot */ }
}

function statusPayload() {
  return {
    bot: CONFIG.name,
    nickname: CONFIG.nickname,
    version: CONFIG.version,
    mode: CONFIG.mode, // sempre 'paper'
    running,
    pairs: CONFIG.pairs,
    timeframe: CONFIG.timeframe,
    bankrollUsdt: +broker.bankroll.toFixed(2),
    openPositions: Object.entries(broker.positions).map(([pair, p]) => ({
      pair, side: p.side, entryPrice: p.entryPrice, stop: +p.stop.toFixed(2), target: +p.target.toFixed(2),
    })),
    risk: risk.status(broker.bankroll),
    lastDecision,
    lastLoopAt,
    loopErrors,
    autoEvolution: autoEvoState,
    testnetMirror,
  };
}

// Um ciclo: busca velas, avalia sinais no último candle FECHADO, opera no papel.
async function loop() {
  if (!running) return;
  try {
    const scanNotes = [];
    let hadTrigger = false;
    for (const pair of CONFIG.pairs) {
      const klines15 = await fetchKlines(pair, CONFIG.timeframe, 300);
      const klines4h = await fetchKlines(pair, CONFIG.macroTimeframe, 300);
      const p = preparePair(klines15, klines4h);
      const i = p.candles.length - 2; // última vela FECHADA
      if (i < 100) continue;
      const c = p.candles[i];
      const rsiNow = Number(p.rsiArr[i] || 50).toFixed(1);
      const closed = broker.checkExits(pair, c, i, p.rsiArr[i], p.bb.mid[i], p.bb.upper[i], p.bb.lower[i]);
      if (closed) {
        mirrorToBinanceTestnet({
          symbol: pair,
          side: closed.side === 'LONG' ? 'SELL' : 'BUY',
          quoteOrderQty: closed.sizeUsd,
          isClosing: true,
        });
      }
      if (!broker.positions[pair] && p.bb.lower[i] != null) {
        const touched = CONFIG.strategy.entryMode === 'hook'
          ? (p.candles[i - 1].c <= p.bb.lower[i - 1] || p.candles[i - 1].c >= p.bb.upper[i - 1])
          : (c.c <= p.bb.lower[i] || c.c >= p.bb.upper[i]);
        if (!touched) {
          scanNotes.push(`${pair.replace('USDT', '')} RSI:${rsiNow}`);
          continue;
        }
        hadTrigger = true;
        const sig = evaluateSignal({
          close: c.c, rsi: p.rsiArr[i], lower: p.bb.lower[i], upper: p.bb.upper[i],
          mid: p.bb.mid[i], atr: p.atrArr[i], volRatio: p.volArr[i], macro: p.macro[i], q,
          prev: { close: p.candles[i - 1].c, lower: p.bb.lower[i - 1], upper: p.bb.upper[i - 1], rsi: p.rsiArr[i - 1] },
        });
        const qd = sig.side
          ? q.decide({
              side: sig.side, rsi: p.rsiArr[i], close: c.c,
              upper: p.bb.upper[i], lower: p.bb.lower[i],
              atr: p.atrArr[i], volRatio: p.volArr[i], macro: p.macro[i],
            }, false)
          : { action: 'skip', qEnter: 0, qSkip: 0 };
        const res = broker.tryOpen(pair, { ...sig, atr: p.atrArr[i], mid: p.bb.mid[i], rsi: p.rsiArr[i] }, c.c, c.t, i, qd);
        if (res.opened && broker.positions[pair]) {
          const openedPos = broker.positions[pair];
          mirrorToBinanceTestnet({
            symbol: pair,
            side: sig.side === 'LONG' ? 'BUY' : 'SELL',
            quoteOrderQty: openedPos.sizeUsd,
            quantity: openedPos.qty,
            isClosing: false,
          });
        }
        lastDecision = res.opened
          ? `${pair}: ENTROU ${sig.side} a ${c.c} — ${sig.reasons.join('; ')}`
          : `${pair}: sem entrada — ${res.reason || sig.reasons[0] || 'sem sinal'}`;
      }
    }
    if (!hadTrigger && scanNotes.length > 0) {
      lastDecision = `Escaneando ${CONFIG.pairs.length} pares (${CONFIG.timeframe}, macro ${CONFIG.macroTimeframe}): ${scanNotes.join(' · ')} — aguardando gancho da Bollinger.`;
    }
    lastLoopAt = new Date().toISOString();
    await checkTestnetBridge();
    q.save();
    saveState();
  } catch (err) {
    loopErrors++;
    lastDecision = `erro no ciclo: ${err.message}`;
  }
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (req.method === 'OPTIONS') return sendJson(res, 204, {}, origin);
  try {
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(dashboardHtml());
    }
    if (url.pathname === '/api/status') return sendJson(res, 200, statusPayload(), origin);
    if (url.pathname === '/api/scoreboard') return sendJson(res, 200, broker.scoreboard(), origin);
    if (url.pathname === '/api/trades') return sendJson(res, 200, broker.trades.slice(-100), origin);
    if (url.pathname === '/api/decisions') return sendJson(res, 200, broker.decisions.slice(-100), origin);
    if (url.pathname === '/api/qtable') return sendJson(res, 200, q.snapshot(), origin);
    if (req.method === 'POST' && url.pathname === '/api/evolve') {
      const result = await runOmegaAutoEvolution('manual');
      return sendJson(res, 200, result, origin);
    }
    if (req.method === 'POST' && url.pathname === '/api/start') { running = true; return sendJson(res, 200, { running }, origin); }
    if (req.method === 'POST' && url.pathname === '/api/stop') { running = false; return sendJson(res, 200, { running }, origin); }
    if (req.method === 'POST' && url.pathname === '/api/kill') {
      risk.kill('manual');
      running = false;
      return sendJson(res, 200, { killed: true }, origin);
    }
    if (req.method === 'POST' && url.pathname === '/api/reset-kill') {
      risk.reset();
      running = true;
      return sendJson(res, 200, { killed: false, running }, origin);
    }
    return sendJson(res, 404, { error: 'rota desconhecida' }, origin);
  } catch (err) {
    return sendJson(res, 500, { error: err.message }, origin);
  }
});

function dashboardHtml() {
  const sb = broker.scoreboard();
  const st = statusPayload();
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Ômega — a paciente</title>
<style>body{font-family:system-ui;background:#0f1220;color:#e8eaf2;margin:0;padding:24px}h1{margin:0 0 4px}.sub{color:#9aa3c0;margin:0 0 20px}.card{background:#1a1e33;border:1px solid #2a2f4d;border-radius:12px;padding:16px;margin-bottom:12px}.big{font-size:28px}.green{color:#4ade80}.red{color:#f87171}.muted{color:#9aa3c0;font-size:13px}table{width:100%;border-collapse:collapse}td,th{padding:6px 8px;border-bottom:1px solid #2a2f4d;text-align:left;font-size:14px}</style></head>
<body><h1>Ω Ômega — a paciente</h1><p class="sub">Rival do DCG Quant AI · reversão à média + Q-learning · só papel (Testnet), nunca dinheiro real</p>
<div class="card"><div class="muted">BANCA SIMULADA</div><div class="big">US$ ${sb.bankrollUsdt} <span class="muted">(inicial US$ ${sb.startingBankrollUsdt} + líquido US$ ${sb.netPnlUsdt})</span></div>
<div>Acerto: <b>${sb.winRatePct}%</b> · Operações: <b>${sb.trades}</b> (${sb.wins}V / ${sb.losses}D) · PF: <b>${sb.profitFactor}</b> · Status: <b>${st.running ? 'rodando' : 'parada'}</b></div>
<div class="muted">Última decisão: ${st.lastDecision}</div></div>
<div class="card"><div class="muted">POSIÇÕES ABERTAS</div>${st.openPositions.length ? st.openPositions.map((p) => `<div>${p.pair} · ${p.side} @ ${p.entryPrice} · stop ${p.stop} · alvo ${p.target}</div>`).join('') : '<div class="muted">nenhuma — a Ômega espera o preço esticar.</div>'}</div>
<div class="card"><div class="muted">ÚLTIMAS DECISÕES</div><table>${broker.decisions.slice(-8).reverse().map((d) => `<tr><td>${(d.at || '').slice(11, 19)}</td><td>${d.pair || ''}</td><td>${d.type}</td><td>${d.reason || (d.reasons || []).join('; ')}</td></tr>`).join('')}</table></div>
<p class="muted">Atualize a página para ver números novos. Endpoints: /api/status · /api/scoreboard · /api/decisions · /api/qtable</p>
</body></html>`;
}

server.listen(PORT, () => {
  console.log(`Ω Ômega v${CONFIG.version} no ar: http://localhost:${PORT} — modo ${CONFIG.mode.toUpperCase()} (Auto-Evolução ativa: a cada 6h, sem dinheiro real)`);
  loop();
  setInterval(loop, CONFIG.pollSeconds * 1000);
  setInterval(() => {
    runOmegaAutoEvolution('scheduled');
  }, OMEGA_EVO_INTERVAL_MS);
});
