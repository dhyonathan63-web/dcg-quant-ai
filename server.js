import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { trainLargeGBDTModel, loadGBDTModel, predictGBDT, buildAlphaVector } from './mlEngine.js';
import { loadChampionDNA, loadEvolutionLog, runGeneticEvolution, runLargeWalkForward, compareTimeframes } from './evolutionEngine.js';
import { runParityTest } from './parityTest.js';
import { readDuelScoreboard } from './duelArena.js';
import { extractMarketFeatures } from './src/engine/indicators.js';

let cachedGBDT = loadGBDTModel();

// Item 5: Restricted CORS allowlist (replaces wildcard '*')
const ALLOWED_ORIGINS = new Set([
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://192.168.24.66:5174',
  'http://100.91.15.47:5174',
  'https://dhyonathan63-web.github.io',
  'capacitor://localhost',
  'https://localhost',
]);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const RISK_STATE_FILE = path.join(DATA_DIR, 'risk_state.json');
const OPEN_POS_FILE = path.join(DATA_DIR, 'open_position.json');
const WATCHDOG_LOG_FILE = path.join(DATA_DIR, 'watchdog_closes.jsonl');
const AI_VETO_FILE = path.join(DATA_DIR, 'ai_veto_audit.jsonl');

let activeServerPosition = null;
let watchdogBusy = false;

function loadOpenPositionFromDisk() {
  try {
    if (!fs.existsSync(OPEN_POS_FILE)) return;
    const saved = JSON.parse(fs.readFileSync(OPEN_POS_FILE, 'utf-8'));
    activeServerPosition = saved && saved.symbol && saved.entryPrice ? saved : null;
  } catch {
    activeServerPosition = null;
  }
}

function saveOpenPositionToDisk(pos) {
  activeServerPosition = pos && pos.symbol && pos.entryPrice ? pos : null;
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (activeServerPosition) {
      fs.writeFileSync(OPEN_POS_FILE, JSON.stringify({ ...activeServerPosition, syncedAt: Date.now() }, null, 2), 'utf-8');
    } else if (fs.existsSync(OPEN_POS_FILE)) {
      fs.unlinkSync(OPEN_POS_FILE);
    }
  } catch {
    // ignore
  }
}

loadOpenPositionFromDisk();

let emergencyStopped = false;
const serverRiskConfig = {
  dailyMaxLossPct: 5.0,
  maxDrawdownPct: 8.0,
  maxPositionPct: 35.0,
};
const serverRiskState = {
  dateKey: new Date().toISOString().slice(0, 10),
  dayStartEquity: 1000,
  peakEquity: 1000,
  currentEquity: 1000,
};

function saveRiskStateToDisk() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(
      RISK_STATE_FILE,
      JSON.stringify(
        {
          emergencyStopped,
          config: serverRiskConfig,
          state: serverRiskState,
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf-8'
    );
  } catch {
    // ignore disk write error
  }
}

function loadRiskStateFromDisk() {
  try {
    if (!fs.existsSync(RISK_STATE_FILE)) return;
    const saved = JSON.parse(fs.readFileSync(RISK_STATE_FILE, 'utf-8'));
    if (typeof saved.emergencyStopped === 'boolean') emergencyStopped = saved.emergencyStopped;
    if (saved.config) {
      if (Number.isFinite(Number(saved.config.dailyMaxLossPct))) serverRiskConfig.dailyMaxLossPct = Number(saved.config.dailyMaxLossPct);
      if (Number.isFinite(Number(saved.config.maxDrawdownPct))) serverRiskConfig.maxDrawdownPct = Number(saved.config.maxDrawdownPct);
      if (Number.isFinite(Number(saved.config.maxPositionPct))) serverRiskConfig.maxPositionPct = Number(saved.config.maxPositionPct);
    }
    if (saved.state) {
      if (saved.state.dateKey) serverRiskState.dateKey = String(saved.state.dateKey);
      if (Number.isFinite(Number(saved.state.dayStartEquity))) serverRiskState.dayStartEquity = Number(saved.state.dayStartEquity);
      if (Number.isFinite(Number(saved.state.peakEquity))) serverRiskState.peakEquity = Number(saved.state.peakEquity);
      if (Number.isFinite(Number(saved.state.currentEquity))) serverRiskState.currentEquity = Number(saved.state.currentEquity);
    }
  } catch {
    // ignore corrupt risk file
  }
}

loadRiskStateFromDisk();

function getServerRiskSnapshot() {
  const today = new Date().toISOString().slice(0, 10);
  if (serverRiskState.dateKey !== today) {
    serverRiskState.dateKey = today;
    serverRiskState.dayStartEquity = serverRiskState.currentEquity;
    saveRiskStateToDisk();
  }
  const dayStart = Math.max(1, Number(serverRiskState.dayStartEquity || 1000));
  const peak = Math.max(1, Number(serverRiskState.peakEquity || dayStart));
  const cur = Math.max(0, Number(serverRiskState.currentEquity ?? dayStart));
  const dailyLossPct = Number(Math.max(0, ((dayStart - cur) / dayStart) * 100).toFixed(2));
  const drawdownPct = Number(Math.max(0, ((peak - cur) / peak) * 100).toFixed(2));
  const maxAllowedOrderUsd = Number((cur * (serverRiskConfig.maxPositionPct / 100)).toFixed(2));
  return {
    config: { ...serverRiskConfig },
    state: { ...serverRiskState },
    dailyLossPct,
    drawdownPct,
    maxAllowedOrderUsd,
  };
}

function evaluateServerRisk(orderUsd = 0, isClosing = false) {
  const snap = getServerRiskSnapshot();
  if (isClosing) return { blocked: false, snap };
  if (snap.dailyLossPct >= serverRiskConfig.dailyMaxLossPct) {
    return {
      blocked: true,
      status: 423,
      code: 'DAILY_LOSS_LIMIT',
      error: `Ordem recusada pelo servidor: perda diária atingiu ${snap.dailyLossPct}% (limite: ${serverRiskConfig.dailyMaxLossPct}%).`,
      snap,
    };
  }
  if (snap.drawdownPct >= serverRiskConfig.maxDrawdownPct) {
    return {
      blocked: true,
      status: 423,
      code: 'MAX_DRAWDOWN_LIMIT',
      error: `Ordem recusada pelo servidor: drawdown máximo atingiu ${snap.drawdownPct}% (limite: ${serverRiskConfig.maxDrawdownPct}%).`,
      snap,
    };
  }
  if (orderUsd > 0 && orderUsd > snap.maxAllowedOrderUsd) {
    return {
      blocked: true,
      status: 403,
      code: 'MAX_POSITION_EXCEEDED',
      error: `Ordem recusada pelo servidor: valor $${orderUsd.toFixed(2)} excede o teto de posição de ${serverRiskConfig.maxPositionPct}% ($${snap.maxAllowedOrderUsd.toFixed(2)} sobre banca $${snap.state.currentEquity.toFixed(2)}).`,
      snap,
    };
  }
  return { blocked: false, snap };
}

const AUDIT_LOG_FILE = path.join(path.resolve(process.cwd(), 'data'), 'decision_audit.jsonl');
const SCORECARD_ARCHIVE_FILE = path.join(path.resolve(process.cwd(), 'data'), 'scorecard_archive.json');
const lastAuditLogTs = new Map();

const PORT = 3001;
const BRAIN_FILE = path.join(DATA_DIR, 'brain.json');
const EXP_FILE = path.join(DATA_DIR, 'experiences.jsonl');
const TRADES_FILE = path.join(DATA_DIR, 'trades.jsonl');
const RULES_FILE = path.join(DATA_DIR, 'memory_rules.json');

function loadSemanticRules() {
  ensureDataDir();
  if (!fs.existsSync(RULES_FILE)) return [];
  try {
    const arr = JSON.parse(fs.readFileSync(RULES_FILE, 'utf-8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveSemanticRule(ruleObj) {
  ensureDataDir();
  const current = loadSemanticRules();
  const next = [ruleObj, ...current].slice(0, 40); // Keep top 40 most recent lessons on D:
  fs.writeFileSync(RULES_FILE, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

let cachedLineCounts = { exp: null, trades: null, lastAt: 0 };

function getDiskMemoryStats(deltaExp = 0, deltaTrades = 0) {
  ensureDataDir();
  let totalSizeBytes = 0;
  let expBytes = 0;
  let tradeBytes = 0;
  if (fs.existsSync(BRAIN_FILE)) totalSizeBytes += fs.statSync(BRAIN_FILE).size;
  if (fs.existsSync(EXP_FILE)) { expBytes = fs.statSync(EXP_FILE).size; totalSizeBytes += expBytes; }
  if (fs.existsSync(TRADES_FILE)) { tradeBytes = fs.statSync(TRADES_FILE).size; totalSizeBytes += tradeBytes; }

  // Estimate line count fast (never block event loop reading 35+ MB synchronously every 4s)
  if (cachedLineCounts.exp === null) cachedLineCounts.exp = Math.round(expBytes / 240);
  if (cachedLineCounts.trades === null) cachedLineCounts.trades = Math.round(tradeBytes / 480);
  if (deltaExp > 0) cachedLineCounts.exp += deltaExp;
  if (deltaTrades > 0) cachedLineCounts.trades += deltaTrades;

  return {
    dir: DATA_DIR,
    totalExperiences: cachedLineCounts.exp,
    totalTrades: cachedLineCounts.trades,
    totalSizeBytes,
  };
}

function readTailJsonl(filePath, limit = 150) {
  if (!fs.existsSync(filePath)) return [];
  try {
    const stat = fs.statSync(filePath);
    const maxBytes = Math.min(stat.size, Math.max(65536, limit * 800));
    const buf = Buffer.alloc(maxBytes);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, buf, 0, maxBytes, Math.max(0, stat.size - maxBytes));
    } finally {
      fs.closeSync(fd);
    }
    const raw = buf.toString('utf-8');
    const lines = raw.split('\n').filter(Boolean);
    if (stat.size > maxBytes && lines.length > 1) lines.shift(); // drop partial first line
    return lines
      .slice(-limit)
      .reverse()
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

// Load local .env safely (never committed to Git)
function loadLocalEnv() {
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (!fs.existsSync(envPath)) return;
    const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        const k = trimmed.slice(0, eq).trim();
        const v = trimmed.slice(eq + 1).trim();
        if (!process.env[k]) process.env[k] = v;
      }
    }
  } catch {
    // ignore missing .env
  }
}
loadLocalEnv();

// In-memory broker session config (loaded from local gitignored .env if present)
let brokerConfig = {
  environment: 'TESTNET', // 'TESTNET' | 'LIVE'
  apiKey: process.env.BINANCE_TESTNET_API_KEY || '',
  apiSecret: process.env.BINANCE_TESTNET_API_SECRET || '',
  connected: Boolean(process.env.BINANCE_TESTNET_API_KEY && process.env.BINANCE_TESTNET_API_SECRET),
};

function getBaseUrl(env) {
  return env === 'LIVE' ? 'https://api.binance.com' : 'https://testnet.binance.vision';
}

function signQuery(queryString, secret) {
  return crypto.createHmac('sha256', secret).update(queryString).digest('hex');
}

async function binanceSignedRequest(method, path, params = {}) {
  if (!brokerConfig.apiKey || !brokerConfig.apiSecret) {
    throw new Error('API Key e API Secret não configuradas.');
  }
  const baseUrl = getBaseUrl(brokerConfig.environment);
  const timestamp = Date.now();
  const query = new URLSearchParams({
    ...params,
    recvWindow: '10000',
    timestamp: String(timestamp),
  }).toString();

  const signature = signQuery(query, brokerConfig.apiSecret);
  const url = `${baseUrl}${path}?${query}&signature=${signature}`;

  const res = await fetch(url, {
    method,
    headers: {
      'X-MBX-APIKEY': brokerConfig.apiKey,
      'Content-Type': 'application/json',
    },
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.msg || `Erro Binance (${res.status})`);
  }
  return data;
}

function sendJson(res, status, payload, req = null) {
  const origin = req?.headers?.origin || '';
  const allowOrigin = ALLOWED_ORIGINS.has(origin) ? origin : 'http://localhost:5174';
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': allowOrigin,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

const exchangeStepCache = new Map();
const recentOrderLock = new Map(); // Server-side dedup lock (prevents duplicate orders from multiple tabs/devices)

async function getStepSize(symbol) {
  if (exchangeStepCache.has(symbol)) return exchangeStepCache.get(symbol);
  try {
    const baseUrl = getBaseUrl(brokerConfig.environment);
    const res = await fetch(`${baseUrl}/api/v3/exchangeInfo?symbol=${symbol}`);
    if (!res.ok) return 0.00001;
    const data = await res.json();
    const symInfo = data.symbols?.[0];
    const lotFilter = symInfo?.filters?.find((f) => f.filterType === 'LOT_SIZE');
    const step = lotFilter ? parseFloat(lotFilter.stepSize) : 0.00001;
    exchangeStepCache.set(symbol, step);
    return step;
  } catch {
    return 0.00001;
  }
}

function roundToStep(qty, stepSize) {
  if (!stepSize || stepSize <= 0) return String(qty);
  const precision = Math.max(0, Math.round(-Math.log10(stepSize)));
  const floored = Math.floor(qty / stepSize) * stepSize;
  return floored.toFixed(precision);
}

const GROQ_MODELS = ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];

async function callGroqSmart(apiKey, messages, maxTokens = 900, temperature = 0.25) {
  let lastError = 'Erro desconhecido na Groq';
  for (const model of GROQ_MODELS) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          temperature,
          max_tokens: maxTokens,
          messages,
        }),
      });
      const data = await res.json();
      if (res.ok && data.choices?.[0]?.message?.content) {
        return { ok: true, model, content: data.choices[0].message.content };
      }
      lastError = data.error?.message || `HTTP ${res.status} (${model})`;
      // On 429 rate limit or unavailable model, immediately try next model in pool
    } catch (err) {
      lastError = err.message || `Falha de rede (${model})`;
    }
  }
  return { ok: false, error: lastError };
}

const server = http.createServer(async (req, res) => {
  const reply = (status, payload) => sendJson(res, status, payload, req);
  if (req.method === 'OPTIONS') {
    return reply(204, {});
  }

  try {
    // 1. Health & status (never exposes API keys to frontend)
    if (req.method === 'GET' && req.url === '/api/broker/status') {
      return reply(200, {
        ok: true,
        environment: brokerConfig.environment,
        connected: brokerConfig.connected,
        hasKeys: Boolean(brokerConfig.apiKey && brokerConfig.apiSecret),
        emergencyStopped,
        liveLockedByDefault: true,
        risk: getServerRiskSnapshot(),
      });
    }

    // 1b. Item 5: Emergency Kill Switch & Server-Side Risk Controls (persisted to data/risk_state.json)
    if (req.method === 'POST' && req.url === '/api/emergency/stop') {
      emergencyStopped = true;
      saveRiskStateToDisk();
      return reply(200, { ok: true, emergencyStopped: true });
    }
    if (req.method === 'POST' && req.url === '/api/emergency/resume') {
      emergencyStopped = false;
      saveRiskStateToDisk();
      return reply(200, { ok: true, emergencyStopped: false });
    }
    if (req.method === 'GET' && req.url === '/api/risk/status') {
      return reply(200, { ok: true, ...getServerRiskSnapshot() });
    }
    if (req.method === 'POST' && req.url === '/api/risk/config') {
      const body = await readBody(req);
      if (body.dailyMaxLossPct !== undefined) {
        serverRiskConfig.dailyMaxLossPct = Math.max(0.5, Math.min(50, Number(body.dailyMaxLossPct)));
      }
      if (body.maxDrawdownPct !== undefined) {
        serverRiskConfig.maxDrawdownPct = Math.max(1, Math.min(50, Number(body.maxDrawdownPct)));
      }
      if (body.maxPositionPct !== undefined) {
        serverRiskConfig.maxPositionPct = Math.max(5, Math.min(50, Number(body.maxPositionPct)));
      }
      saveRiskStateToDisk();
      return reply(200, { ok: true, ...getServerRiskSnapshot() });
    }
    if (req.method === 'POST' && req.url === '/api/risk/state') {
      const body = await readBody(req);
      if (body.dayStartEquity !== undefined) serverRiskState.dayStartEquity = Math.max(1, Number(body.dayStartEquity));
      if (body.peakEquity !== undefined) serverRiskState.peakEquity = Math.max(1, Number(body.peakEquity));
      if (body.currentEquity !== undefined) {
        serverRiskState.currentEquity = Math.max(0, Number(body.currentEquity));
        if (body.peakEquity === undefined && serverRiskState.currentEquity > serverRiskState.peakEquity) {
          serverRiskState.peakEquity = serverRiskState.currentEquity;
        }
      }
      saveRiskStateToDisk();
      return reply(200, { ok: true, ...getServerRiskSnapshot() });
    }

    // 1c. Server-side Position Watchdog (protects SL / Partial 50% / TP even if browser tab closes)
    if (req.method === 'GET' && req.url === '/api/position/current') {
      return reply(200, {
        ok: true,
        openPosition: activeServerPosition,
        recentWatchdogCloses: readTailJsonl(WATCHDOG_LOG_FILE, 20),
      });
    }
    if (req.method === 'POST' && req.url === '/api/position/sync') {
      const body = await readBody(req);
      saveOpenPositionToDisk(body.position || null);
      return reply(200, { ok: true, openPosition: activeServerPosition });
    }

    // 2. Connect & verify broker account (Item 5: LIVE locked unless explicit confirmation phrase)
    if (req.method === 'POST' && req.url === '/api/broker/connect') {
      const body = await readBody(req);
      const requestedEnv = body.environment === 'LIVE' ? 'LIVE' : 'TESTNET';
      if (requestedEnv === 'LIVE' && body.confirmLivePhrase !== 'CONFIRMAR CONTA REAL') {
        return reply(403, {
          ok: false,
          error: 'Modo LIVE travado por segurança. Digite exatamente "CONFIRMAR CONTA REAL" para desbloquear.',
        });
      }
      brokerConfig = {
        environment: requestedEnv,
        apiKey: String(body.apiKey || '').trim(),
        apiSecret: String(body.apiSecret || '').trim(),
        connected: false,
      };

      const account = await binanceSignedRequest('GET', '/api/v3/account');
      brokerConfig.connected = true;

      const balances = (account.balances || [])
        .filter((b) => parseFloat(b.free) > 0 || parseFloat(b.locked) > 0)
        .map((b) => ({
          asset: b.asset,
          free: parseFloat(b.free),
          locked: parseFloat(b.locked),
        }));

      return sendJson(res, 200, {
        ok: true,
        environment: brokerConfig.environment,
        canTrade: account.canTrade,
        balances,
      });
    }

    // 3. Disconnect
    if (req.method === 'POST' && req.url === '/api/broker/disconnect') {
      brokerConfig = { environment: 'TESTNET', apiKey: '', apiSecret: '', connected: false };
      return sendJson(res, 200, { ok: true, connected: false });
    }

    // 4. Refresh account balances
    if (req.method === 'GET' && req.url === '/api/broker/account') {
      const account = await binanceSignedRequest('GET', '/api/v3/account');
      const balances = (account.balances || [])
        .filter((b) => parseFloat(b.free) > 0 || parseFloat(b.locked) > 0)
        .map((b) => ({
          asset: b.asset,
          free: parseFloat(b.free),
          locked: parseFloat(b.locked),
        }));
      return sendJson(res, 200, { ok: true, balances });
    }

    // 4b. Fetch real recent executed orders directly from Binance Testnet / Live + live PnL (GANHOU / PERDEU)
    if (req.method === 'GET' && req.url === '/api/broker/orders') {
      const syms = ['ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'BTCUSDT', 'XRPUSDT'];
      const baseUrl = getBaseUrl(brokerConfig.environment);

      // Fetch live ticker prices to compute real-time PnL for each Binance order
      const livePrices = {};
      try {
        const pRes = await fetch(`${baseUrl}/api/v3/ticker/price`);
        if (pRes.ok) {
          const pList = await pRes.json();
          for (const p of pList) {
            if (syms.includes(p.symbol)) livePrices[p.symbol] = parseFloat(p.price);
          }
        }
      } catch {
        // ignore price fetch error
      }

      const results = await Promise.all(
        syms.map(async (sym) => {
          try {
            const list = await binanceSignedRequest('GET', '/api/v3/allOrders', {
              symbol: sym,
              limit: '10',
            });
            return Array.isArray(list) ? list : [];
          } catch {
            return [];
          }
        })
      );

      // Match real Entry -> Exit round-trips per symbol (never double-count exit orders as new losing trades!)
      const allRaw = results.flat().filter((o) => o.status === 'FILLED');
      const bySym = {};
      for (const o of allRaw) {
        if (!bySym[o.symbol]) bySym[o.symbol] = [];
        bySym[o.symbol].push(o);
      }

      const enriched = [];
      for (const sym of Object.keys(bySym)) {
        const list = bySym[sym].sort((a, b) => (a.time || 0) - (b.time || 0));
        const usedAsExit = new Set();

        for (let i = 0; i < list.length; i++) {
          if (usedAsExit.has(i)) continue;
          const o = list[i];
          const qty = parseFloat(o.executedQty || '0');
          const quote = parseFloat(o.cummulativeQuoteQty || '0');
          const avgPrice = qty > 0 ? quote / qty : 0;

          // Pair with next unused opposite-side order as its real Exit
          let exitIdx = -1;
          for (let j = i + 1; j < list.length; j++) {
            if (!usedAsExit.has(j) && list[j].side !== o.side) {
              exitIdx = j;
              break;
            }
          }

          let refPrice = livePrices[sym] || avgPrice;
          let isClosedPair = false;
          if (exitIdx !== -1) {
            usedAsExit.add(exitIdx);
            const ex = list[exitIdx];
            const exQty = parseFloat(ex.executedQty || '0');
            const exQuote = parseFloat(ex.cummulativeQuoteQty || '0');
            refPrice = exQty > 0 ? exQuote / exQty : refPrice;
            isClosedPair = true;
          }

          const rawPct =
            avgPrice > 0
              ? o.side === 'BUY'
                ? (refPrice - avgPrice) / avgPrice
                : (avgPrice - refPrice) / avgPrice
              : 0;
          const netPct = rawPct - 0.001; // 0.10% fee
          const pnlUsd = quote * netPct;

          enriched.push({
            orderId: o.orderId,
            symbol: o.symbol,
            side: o.side,
            status: isClosedPair ? 'FECHADA' : 'ABERTA',
            qty,
            quote,
            avgPrice,
            refPrice,
            pnlUsd: Number(pnlUsd.toFixed(2)),
            pnlPct: Number((netPct * 100).toFixed(2)),
            outcome: pnlUsd >= 0 ? 'SUCESSO' : 'PERDEU',
            isClosedPair,
            timeRaw: o.time || 0,
            time: new Date(o.time).toLocaleTimeString('pt-BR'),
          });
        }
      }

      const merged = enriched.sort((a, b) => b.timeRaw - a.timeRaw).slice(0, 25);
      return sendJson(res, 200, { ok: true, orders: merged });
    }

    // 5. Place real MARKET order on Binance Testnet / Live
    if (req.method === 'POST' && req.url === '/api/broker/order') {
      if (emergencyStopped) {
        return reply(423, { ok: false, code: 'EMERGENCY_STOP', error: 'PARADA DE EMERGÊNCIA ATIVA — todas as ordens estão bloqueadas.' });
      }
      const body = await readBody(req);
      const { symbol, side, quoteOrderQty, quantity, price, isClosing } = body;
      if (!symbol || !side) {
        return reply(400, { ok: false, error: 'symbol e side são obrigatórios.' });
      }

      const upperSym = String(symbol).toUpperCase();
      const upperSide = String(side).toUpperCase();

      // This bridge uses Binance Spot endpoints. A SELL cannot open a short
      // position on Spot, so reject that ambiguity instead of pretending it did.
      if (upperSide === 'SELL' && !isClosing) {
        return reply(409, {
          ok: false,
          code: 'SPOT_SHORT_NOT_SUPPORTED',
          error: 'Short não é suportado pelo bridge Spot. Use paper trading ou implemente um bridge Futures separado.',
        });
      }

      // Server-side Risk Enforcement: daily loss (5%), max drawdown (8%), max position size (35%)
      let orderUsd = Number(quoteOrderQty || 0);
      if (orderUsd <= 0 && Number(quantity || 0) > 0) {
        let refPrice = Number(price || 0);
        if (refPrice <= 0) {
          try {
            const tRes = await fetch(`${getBaseUrl(brokerConfig.environment)}/api/v3/ticker/price?symbol=${upperSym}`);
            if (tRes.ok) {
              const tJson = await tRes.json();
              refPrice = parseFloat(tJson.price || '0');
            }
          } catch {
            // fallback
          }
        }
        orderUsd = Number(quantity) * refPrice;
      }

      const riskCheck = evaluateServerRisk(orderUsd, Boolean(isClosing));
      if (riskCheck.blocked) {
        return reply(riskCheck.status, {
          ok: false,
          code: riskCheck.code,
          error: riskCheck.error,
          risk: riskCheck.snap,
        });
      }

      // Server-side 30s deduplication lock (blocks duplicate orders from multiple open browser tabs/APK)
      const lockKey = `${upperSym}:${upperSide}`;
      const lastOrderTs = recentOrderLock.get(lockKey) || 0;
      if (Date.now() - lastOrderTs < 30000) {
        return sendJson(res, 200, {
          ok: false,
          deduplicated: true,
          error: `Ordem duplicada bloqueada (${lockKey} enviada há menos de 30s).`,
        });
      }
      recentOrderLock.set(lockKey, Date.now());

      const params = {
        symbol: upperSym,
        side: upperSide, // 'BUY' | 'SELL'
        type: 'MARKET',
      };

      if (quoteOrderQty) {
        params.quoteOrderQty = Number(quoteOrderQty).toFixed(2);
      } else if (quantity) {
        let sellQty = Number(quantity);
        if (upperSide === 'SELL') {
          const baseAsset = upperSym.replace(/USDT$|BUSD$|BRL$/, '');
          const acc = await binanceSignedRequest('GET', '/api/v3/account');
          const bal = (acc.balances || []).find((b) => b.asset === baseAsset);
          if (bal) {
            sellQty = Math.min(sellQty, parseFloat(bal.free));
          }
        }
        const stepSize = await getStepSize(upperSym);
        params.quantity = roundToStep(sellQty, stepSize);
      } else {
        return sendJson(res, 400, { ok: false, error: 'Informe quoteOrderQty ou quantity.' });
      }

      const order = await binanceSignedRequest('POST', '/api/v3/order', params);

      const executedQty = parseFloat(order.executedQty || '0');
      const cummulativeQuoteQty = parseFloat(order.cummulativeQuoteQty || '0');
      const avgPrice = executedQty > 0 ? cummulativeQuoteQty / executedQty : 0;

      return sendJson(res, 200, {
        ok: true,
        orderId: order.orderId,
        symbol: order.symbol,
        side: order.side,
        status: order.status,
        executedQty,
        cummulativeQuoteQty,
        avgPrice,
        transactTime: order.transactTime,
      });
    }

    // 5b. Dedicated TESTNET-ONLY Order Bridge for Ômega (NEVER allows LIVE / real money)
    if (req.method === 'POST' && req.url === '/api/broker/omega-testnet-order') {
      if (brokerConfig.environment !== 'TESTNET') {
        return reply(403, {
          ok: false,
          code: 'OMEGA_TESTNET_ONLY',
          error: 'Ômega só tem permissão para enviar ordens na BINANCE TESTNET (nunca conta real).',
        });
      }
      if (!brokerConfig.apiKey || !brokerConfig.apiSecret) {
        return reply(400, { ok: false, error: 'Chaves da Binance Testnet não configuradas no bridge.' });
      }
      if (emergencyStopped) {
        return reply(423, { ok: false, code: 'EMERGENCY_STOP', error: 'PARADA DE EMERGÊNCIA ATIVA.' });
      }
      const body = await readBody(req);
      const upperSym = String(body.symbol || '').toUpperCase();
      const upperSide = String(body.side || '').toUpperCase();
      const quoteUsd = Number(body.quoteOrderQty || 0);
      const isClosing = Boolean(body.isClosing);
      if (!upperSym || !['BUY', 'SELL'].includes(upperSide) || quoteUsd <= 0) {
        return reply(400, { ok: false, error: 'symbol, side (BUY/SELL) e quoteOrderQty > 0 são obrigatórios.' });
      }
      if (!isClosing) {
        const riskCheck = evaluateServerRisk(quoteUsd, false);
        if (riskCheck.blocked) {
          return reply(riskCheck.status, { ok: false, code: riskCheck.code, error: riskCheck.error, risk: riskCheck.snap });
        }
      }
      const params = { symbol: upperSym, side: upperSide, type: 'MARKET' };
      if (upperSide === 'BUY') {
        params.quoteOrderQty = quoteUsd.toFixed(2);
      } else {
        let sellQty = Number(body.quantity || 0);
        if (sellQty <= 0) {
          const tRes = await fetch(`${getBaseUrl('TESTNET')}/api/v3/ticker/price?symbol=${upperSym}`);
          const tJson = tRes.ok ? await tRes.json() : {};
          const px = parseFloat(tJson.price || '0');
          if (px > 0) sellQty = quoteUsd / px;
        }
        const acc = await binanceSignedRequest('GET', '/api/v3/account', {});
        const baseAsset = upperSym.replace('USDT', '');
        const bal = (acc.balances || []).find((b) => b.asset === baseAsset);
        if (bal && parseFloat(bal.free) > 0) {
          sellQty = Math.min(sellQty, parseFloat(bal.free));
        }
        const stepSize = await getStepSize(upperSym);
        params.quantity = roundToStep(sellQty, stepSize);
      }
      const order = await binanceSignedRequest('POST', '/api/v3/order', params);
      const executedQty = parseFloat(order.executedQty || '0');
      const cummulativeQuoteQty = parseFloat(order.cummulativeQuoteQty || '0');
      return reply(200, {
        ok: true,
        bot: 'Ômega',
        environment: 'TESTNET',
        orderId: order.orderId,
        symbol: order.symbol,
        side: order.side,
        status: order.status,
        executedQty,
        cummulativeQuoteQty,
        avgPrice: executedQty > 0 ? cummulativeQuoteQty / executedQty : 0,
      });
    }

    // 6. AI Supervisor via Groq (uses local .env key securely)
    if (req.method === 'GET' && req.url === '/api/supervisor/status') {
      return sendJson(res, 200, {
        ok: true,
        configured: Boolean(process.env.GROQ_API_KEY),
        model: 'openai/gpt-oss-120b',
      });
    }

    if (req.method === 'POST' && req.url === '/api/supervisor/llama') {
      const body = await readBody(req);
      const apiKey = String(body.apiKey || process.env.GROQ_API_KEY || '').trim();
      if (!apiKey) {
        return sendJson(res, 400, { ok: false, error: 'Chave GROQ_API_KEY não configurada.' });
      }
      const prompt = String(body.prompt || '');
      const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'openai/gpt-oss-120b',
          temperature: 0.4,
          max_tokens: 600,
          messages: [
            {
              role: 'system',
              content:
                'Você é o Supervisor IA (120B via Groq) do robô de Day Trade DCG Quant AI. Seja direto, técnico, realista sobre gestão de risco e responda em português do Brasil.',
            },
            { role: 'user', content: prompt },
          ],
        }),
      });
      const data = await groqRes.json();
      if (!groqRes.ok) {
        return sendJson(res, groqRes.status, {
          ok: false,
          error: data.error?.message || `Erro Groq (${groqRes.status})`,
        });
      }
      return sendJson(res, 200, {
        ok: true,
        reply: data.choices?.[0]?.message?.content || 'Sem resposta.',
        model: 'openai/gpt-oss-120b',
      });
    }

    // 6b. IA v4.0 Live Trade Gatekeeper: 120B AI analyzes Price Action (last 12 candles) + D: memory rules BEFORE any Binance order
    if (req.method === 'GET' && req.url === '/api/ai/rules') {
      return sendJson(res, 200, { ok: true, rules: loadSemanticRules() });
    }

    // 6b-2. Placar real dos vetos do Analista IA 120B (evitou derrota vs bloqueou ganho)
    if (req.method === 'GET' && req.url === '/api/ai/veto-scorecard') {
      const vetos = readTailJsonl(AI_VETO_FILE, 50);
      const syms = [...new Set(vetos.map((v) => v.symbol).filter(Boolean))];
      const prices = {};
      if (syms.length > 0) {
        try {
          const pRes = await fetch('https://api.binance.com/api/v3/ticker/price');
          if (pRes.ok) {
            const list = await pRes.json();
            for (const p of list) {
              if (syms.includes(p.symbol)) prices[p.symbol] = parseFloat(p.price);
            }
          }
        } catch {}
      }
      let avoidedLosses = 0;
      let missedWins = 0;
      const evaluated = vetos.map((v) => {
        const curPrice = prices[v.symbol] || v.entryPrice;
        const movePct =
          v.entryPrice > 0
            ? v.side === 'LONG'
              ? ((curPrice - v.entryPrice) / v.entryPrice) * 100
              : ((v.entryPrice - curPrice) / v.entryPrice) * 100
            : 0;
        const netMovePct = Number((movePct - 0.1).toFixed(2)); // after 0.10% fee
        const verdict = netMovePct < 0 ? 'EVITOU_DERROTA' : 'BLOQUEOU_GANHO';
        if (verdict === 'EVITOU_DERROTA') avoidedLosses++;
        else missedWins++;
        return { ...v, curPrice, netMovePct, verdict };
      });
      const total = avoidedLosses + missedWins;
      const accuracyPct = total > 0 ? Number(((avoidedLosses / total) * 100).toFixed(1)) : 0;
      return reply(200, {
        ok: true,
        totalVetos: total,
        avoidedLosses,
        missedWins,
        accuracyPct,
        items: evaluated.slice(0, 25),
      });
    }

    if (req.method === 'POST' && req.url === '/api/ai/decide') {
      const body = await readBody(req);
      const apiKey = String(body.apiKey || process.env.GROQ_API_KEY || '').trim();
      if (!apiKey) {
        return sendJson(res, 200, {
          ok: true,
          decision: 'REJECT',
          confidence: 0,
          sizeMultiplier: 0,
          reasoning: 'Gate IA indisponível: operação bloqueada por segurança.',
        });
      }

      const rules = loadSemanticRules().slice(0, 10);
      const rulesText =
        rules.length > 0
          ? rules.map((r, i) => `${i + 1}. [${r.symbol} ${r.outcome}] ${r.rule}`).join('\n')
          : 'Nenhuma regra aprendida ainda.';

      // Layer 2: FreqAI-style GBDT statistical probability trained on 10,400 real Binance candles
      let gbdtProbPct = null;
      if (!cachedGBDT) cachedGBDT = loadGBDTModel();
      if (cachedGBDT && Array.isArray(body.recentCandles) && body.recentCandles.length >= 6) {
        try {
          const histRes = await fetch(`https://api.binance.com/api/v3/klines?symbol=${body.symbol || 'ETHUSDT'}&interval=${body.timeframe || '15m'}&limit=65`);
          if (histRes.ok) {
            const rawK = await histRes.json();
            const kCandles = rawK.map((k) => ({
              time: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5],
            }));
            const f = extractMarketFeatures(kCandles, { macroTrend: parseFloat(body.macroTrend || '0') / 100 });
            const vec = buildAlphaVector(f);
            if (vec) {
              const prob =
                body.candidateSide === 'LONG'
                  ? predictGBDT(cachedGBDT.longModel, vec)
                  : predictGBDT(cachedGBDT.shortModel, vec);
              gbdtProbPct = Number((prob * 100).toFixed(1));
            }
          }
        } catch {
          // ignore
        }
      }

      const candlesSummary = (body.recentCandles || [])
        .slice(-6)
        .map((c) => {
          const dir = c.close >= c.open ? '+' : '-';
          const bodyPct = c.open > 0 ? (((c.close - c.open) / c.open) * 100).toFixed(2) : '0';
          return `${c.timeLabel}:${dir}${bodyPct}% H:${c.high} L:${c.low} C:${c.close}`;
        })
        .join(' | ');

      const prompt = `Analise ${body.symbol} (${body.timeframe}) ${body.candidateSide}. ADX=${body.adx} RSI=${body.rsi} Macro=${body.macroTrend} Book=${body.buyPressurePct}%C${gbdtProbPct !== null ? ` GBDT(10k velas)=${gbdtProbPct}%` : ''}.
Velas: ${candlesSummary}
Regras D:: ${rulesText}
Retorne APENAS JSON: {"decision":"APPROVE"|"REJECT","confidence":0-98,"sizeMultiplier":0.5-2.0,"reasoning":"1 frase curta em pt-BR"}`;

      const aiRes = await callGroqSmart(
        apiKey,
        [
          { role: 'system', content: 'Analista Price Action. Seja breve. Responda apenas JSON válido.' },
          { role: 'user', content: prompt },
        ],
        2000,
        0.2
      );

      if (!aiRes.ok) {
        return sendJson(res, 200, {
          ok: true,
          decision: 'REJECT',
          confidence: 0,
          sizeMultiplier: 0,
          reasoning: `Gate IA falhou; operação bloqueada (${aiRes.error}).`,
        });
      }
      const rawContent = aiRes.content;
      try {
        const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
        const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : rawContent);
        const decision = parsed.decision === 'REJECT' ? 'REJECT' : 'APPROVE';
        const confidence = Math.max(10, Math.min(98, Number(parsed.confidence) || 70));
        const sizeMultiplier = Math.max(0.5, Math.min(2.0, Number(parsed.sizeMultiplier) || 1.0));
        const reasoning = String(parsed.reasoning || 'Análise concluída pela IA 120B.');
        if (decision === 'REJECT' && body.symbol && Number(body.price) > 0) {
          try {
            ensureDataDir();
            fs.appendFileSync(
              AI_VETO_FILE,
              JSON.stringify({
                ts: Date.now(),
                symbol: String(body.symbol).toUpperCase(),
                side: body.candidateSide === 'SHORT' ? 'SHORT' : 'LONG',
                entryPrice: Number(body.price),
                reasoning,
              }) + '\n',
              'utf-8'
            );
          } catch {}
        }
        return sendJson(res, 200, {
          ok: true,
          decision,
          confidence,
          sizeMultiplier,
          reasoning,
        });
      } catch {
        return sendJson(res, 200, {
          ok: true,
          decision: 'REJECT',
          confidence: 0,
          sizeMultiplier: 0,
          reasoning: 'Resposta inválida do gate IA; operação bloqueada por segurança.',
        });
      }
    }

    // 6c. IA v4.0 Post-Mortem Learning: after a live trade closes, 120B writes a permanent rule to D:\...\data\memory_rules.json
    if (req.method === 'POST' && req.url === '/api/ai/postmortem') {
      const body = await readBody(req);
      const apiKey = String(body.apiKey || process.env.GROQ_API_KEY || '').trim();
      const trade = body.trade || {};
      const outcome = (trade.pnlUsd || 0) >= 0 ? 'SUCESSO' : 'PERDEU';

      if (!apiKey) {
        const rules = loadSemanticRules();
        return sendJson(res, 200, { ok: true, rules });
      }

      const prompt = `Um trade real acabou de encerrar na Binance:
- Par: ${trade.symbol} | Lado: ${trade.side} | Resultado: ${outcome} (${trade.pnlUsd >= 0 ? '+' : ''}$${trade.pnlUsd} / ${(trade.pnlPct * 100).toFixed(2)}%)
- Motivo da saída: ${trade.exitReason} | Estado: ${trade.entryStateKey}

Escreva UMA única regra curta, prática e acionável em português (máximo 18 palavras) para o robô lembrar no futuro sobre este tipo de operação.`;

      try {
        const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'openai/gpt-oss-120b',
            temperature: 0.3,
            max_tokens: 90,
            messages: [
              { role: 'system', content: 'Responda apenas a regra em 1 frase curta, sem aspas nem numeração.' },
              { role: 'user', content: prompt },
            ],
          }),
        });
        const data = await groqRes.json();
        const ruleText = (data.choices?.[0]?.message?.content || '').trim();
        if (ruleText) {
          const rules = saveSemanticRule({
            id: Date.now(),
            time: new Date().toLocaleTimeString('pt-BR'),
            symbol: trade.symbol || 'CRYPTO',
            side: trade.side || '',
            outcome,
            rule: ruleText,
          });
          return sendJson(res, 200, { ok: true, rule: ruleText, rules });
        }
      } catch {
        // ignore
      }
      return sendJson(res, 200, { ok: true, rules: loadSemanticRules() });
    }

    // 6d. FreqAI-style GBDT 10k-candle ML Model endpoints
    if (req.method === 'GET' && req.url === '/api/ml/status') {
      if (!cachedGBDT) cachedGBDT = loadGBDTModel();
      return sendJson(res, 200, {
        ok: true,
        trained: Boolean(cachedGBDT),
        totalCandles: cachedGBDT?.totalCandles || 0,
        trainSamples: cachedGBDT?.trainSamples || 0,
        trainedAt: cachedGBDT?.trainedAt || null,
      });
    }

    if (req.method === 'POST' && req.url === '/api/ml/train-10k') {
      const m = await trainLargeGBDTModel();
      cachedGBDT = m;
      return sendJson(res, 200, {
        ok: true,
        totalCandles: m.totalCandles,
        trainSamples: m.trainSamples,
        blindSamples: m.blindSamples,
        trainedAt: m.trainedAt,
      });
    }

    // 6e. IA v5.1 Genetic Evolution, Walk-Forward, 15m vs 5m & Parity endpoints
    if (req.method === 'GET' && req.url === '/api/evolution/dna') {
      return reply(200, { ok: true, ...loadChampionDNA(), autoEvolution: autoEvoState, fullHistory: loadEvolutionLog(30) });
    }

    if (req.method === 'POST' && req.url === '/api/evolution/run') {
      const evolved = await triggerAutoEvolution('manual');
      return reply(200, { ok: true, ...evolved, autoEvolution: autoEvoState, fullHistory: loadEvolutionLog(30) });
    }

    if (req.method === 'POST' && req.url === '/api/evolution/compare-tf') {
      const { dna } = loadChampionDNA();
      const cmp = await compareTimeframes(dna);
      return reply(200, { ok: true, ...cmp });
    }

    if (req.method === 'GET' && req.url === '/api/parity') {
      const report = await runParityTest('ETHUSDT', '15m', 250);
      return reply(200, { ok: true, ...report });
    }

    if (req.method === 'POST' && req.url === '/api/duel/omega/evolve') {
      try {
        const r = await fetch('http://localhost:3100/api/evolve', { method: 'POST', signal: AbortSignal.timeout(25000) });
        const data = await r.json();
        return reply(200, { ok: true, ...data });
      } catch (err) {
        return reply(502, { ok: false, error: `Ômega indisponível: ${err.message}` });
      }
    }

    if (req.method === 'GET' && req.url === '/api/duel/scoreboard') {
      const board = readDuelScoreboard();
      let omegaStatus = null;
      let omegaScoreboard = null;
      let omegaDecisions = [];
      let omegaTrades = [];
      let omegaQ = null;
      try {
        const [rs, rb, rd, rt, rq] = await Promise.all([
          fetch('http://localhost:3100/api/status', { signal: AbortSignal.timeout(2500) }),
          fetch('http://localhost:3100/api/scoreboard', { signal: AbortSignal.timeout(2500) }),
          fetch('http://localhost:3100/api/decisions', { signal: AbortSignal.timeout(2500) }),
          fetch('http://localhost:3100/api/trades', { signal: AbortSignal.timeout(2500) }),
          fetch('http://localhost:3100/api/qtable', { signal: AbortSignal.timeout(2500) }),
        ]);
        if (rs.ok) omegaStatus = await rs.json();
        if (rb.ok) omegaScoreboard = await rb.json();
        if (rd.ok) omegaDecisions = await rd.json();
        if (rt.ok) omegaTrades = await rt.json();
        if (rq.ok) omegaQ = await rq.json();
      } catch {
        // Omega offline
      }

      // Build DCG Quant AI error & self-correction learning feed
      const alphaTrades = readTailJsonl(path.join(DATA_DIR, 'duel_trades.jsonl'), 10)
        .filter((t) => t.bot === 'DCG Quant AI' || t.bot === 'AlphaBot' || !t.bot)
        .slice(-5)
        .reverse();
      const evoHist = loadEvolutionLog(5);
      const alphaLearningLog = [
        ...alphaTrades.map((t) => {
          const pnl = Number(t.netUsd ?? t.pnlUsd ?? 0);
          const isLoss = pnl < 0;
          return {
            at: t.time || t.closedAt || '',
            kind: isLoss ? 'erro' : 'acerto',
            summary: `${t.symbol || 'PAR'} ${t.side || ''} (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}) — ${t.reason || (isLoss ? 'Stop acionado' : 'Alvo atingido')}`,
            correction: isLoss
              ? 'Registrado para estudo: mão progressiva segura em 15% (reduz em sequência de perdas) e avaliado no próximo ciclo genético (6h).'
              : 'Setup validado: reforça padrão do DNA #28 rumo à promoção de mão (30+ ops com PF >= 1,25).',
          };
        }),
        ...evoHist.slice(0, 3).map((e) => ({
          at: e.timestamp || e.time || '',
          kind: 'estudo',
          summary: e.reason || e.rejectReason || `Estudo DNA #${e.generation} (${e.summary || e.type || 'evolução'})`,
          correction: e.type === 'virgin_rollback_to_28'
            ? 'Rollback automático aplicado: manteve DNA #28 que superou no período virgem.'
            : e.type === 'auto_evo_rejected_keep_champion'
              ? 'Trava anti-regressão ativa: candidato descartado por não bater PF >= 1,25 no teste travado.'
              : 'Portão PF >= 1,25 verificado antes de qualquer promoção.',
        })),
      ].slice(0, 6);

      // Build Ômega error & self-correction learning feed
      const omegaLearningLog = [
        ...(Array.isArray(omegaTrades) ? omegaTrades.slice(-4).reverse().map((t) => {
          const pnl = Number(t.netUsdt || 0);
          const isLoss = pnl < 0;
          return {
            at: t.exitTime || '',
            kind: isLoss ? 'erro' : 'acerto',
            summary: `${t.pair} ${t.side} (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}) — ${t.reason || ''}`,
            correction: isLoss
              ? 'Q-table penalizou este estado para evitar repetir a entrada ruim e ajustou faixa de RSI.'
              : 'Q-table reforçou este estado de reversão à média no 4h.',
          };
        }) : []),
        ...(Array.isArray(omegaDecisions) ? omegaDecisions.slice(-3).reverse().map((d) => ({
          at: d.at || '',
          kind: 'estudo',
          summary: `${d.pair || '5 pares'}: ${d.reason || d.type}`,
          correction: d.type === 'bloqueio'
            ? 'Filtro de disciplina protegeu a banca contra entrada fora do gancho 4h/macro 1d.'
            : 'Decisão gravada na memória da Ômega.',
        })) : []),
      ].slice(0, 6);

      return reply(200, {
        ok: true,
        duelRivals: ['DCG Quant AI (3001)', 'Ômega (3100)'],
        alpha: board?.liveScoreboard?.alpha || null,
        alphaAutoEvolution: autoEvoState,
        alphaLearningLog,
        omega: {
          online: Boolean(omegaStatus),
          status: omegaStatus,
          scoreboard: omegaScoreboard,
          qtable: omegaQ,
          learningLog: omegaLearningLog,
          backtestNote: '4h RSI 40/60 (Paper/Testnet ONLY — NÃO PROVADA EM ANO DE EUFORIA): 2025 PF 1,30 (+13,16%) | S1-2026 PF 1,25 (+7,41%) | S2-2026 PF 1,85 (+11,14%) | ⚠️ REPROVOU EM 2024 (euforia): PF 0,66 (-25,14%, DD 25,65%, 116 ops). Em observação.',
        },
        betaArchive: board?.liveScoreboard?.beta || null,
        scoreboard: board,
      });
    }

    // 6f. Item 6: No-Entry Decision Audit Log on Drive D:
    if (req.method === 'POST' && req.url === '/api/audit/decision') {
      ensureDataDir();
      const body = await readBody(req);
      const key = `${body.symbol || 'ETHUSDT'}:${body.reason || ''}`;
      const now = Date.now();
      if (now - (lastAuditLogTs.get(key) || 0) >= 15000) {
        lastAuditLogTs.set(key, now);
        const entry = {
          time: new Date().toLocaleTimeString('pt-BR'),
          timestamp: now,
          symbol: body.symbol,
          timeframe: body.timeframe,
          action: body.action || 'HOLD',
          reason: body.reason || 'Sem motivo',
          adx: body.adx,
          rsi: body.rsi,
          macroPct: body.macroPct,
          volRatio: body.volRatio,
        };
        fs.appendFileSync(AUDIT_LOG_FILE, JSON.stringify(entry) + '\n', 'utf-8');
      }
      return reply(200, { ok: true });
    }

    if (req.method === 'GET' && req.url === '/api/audit/decisions') {
      return reply(200, { ok: true, logs: readTailJsonl(AUDIT_LOG_FILE, 60) });
    }

    // 6g. Item 7: Archive Binance Scorecards (never delete old history!)
    if (req.method === 'GET' && req.url === '/api/broker/archives') {
      ensureDataDir();
      let archives = [];
      if (fs.existsSync(SCORECARD_ARCHIVE_FILE)) {
        try { archives = JSON.parse(fs.readFileSync(SCORECARD_ARCHIVE_FILE, 'utf-8')); } catch {}
      }
      return reply(200, { ok: true, minTradesForComparison: 30, archives });
    }

    if (req.method === 'POST' && req.url === '/api/broker/archive-score') {
      ensureDataDir();
      const body = await readBody(req);
      let archives = [];
      if (fs.existsSync(SCORECARD_ARCHIVE_FILE)) {
        try { archives = JSON.parse(fs.readFileSync(SCORECARD_ARCHIVE_FILE, 'utf-8')); } catch {}
      }
      const record = {
        id: Date.now(),
        archivedAt: new Date().toLocaleString('pt-BR'),
        total: Number(body.total || 0),
        wins: Number(body.wins || 0),
        losses: Number(body.losses || 0),
        winRate: Number(body.winRate || 0),
        netUsd: Number(body.netUsd || 0),
        dnaGeneration: Number(body.dnaGeneration || 1),
        note: String(body.note || 'Placar arquivado (não apagado)'),
      };
      archives.unshift(record);
      fs.writeFileSync(SCORECARD_ARCHIVE_FILE, JSON.stringify(archives.slice(0, 50), null, 2), 'utf-8');
      return reply(200, { ok: true, record, archives: archives.slice(0, 50) });
    }

    // 7. Gigantic Persistent Memory on Drive D: (data/)
    if (req.method === 'GET' && req.url === '/api/memory/load') {
      ensureDataDir();
      let brain = null;
      if (fs.existsSync(BRAIN_FILE)) {
        try {
          brain = JSON.parse(fs.readFileSync(BRAIN_FILE, 'utf-8'));
        } catch {
          brain = null;
        }
      }
      // Hydrate up to 5,000 recent experiences from D:\...\data\experiences.jsonl
      if (brain && brain.neuralNet) {
        const recentExps = readTailJsonl(EXP_FILE, 5000).reverse();
        if (recentExps.length > (brain.neuralNet.replayBuffer?.length || 0)) {
          brain.neuralNet.replayBuffer = recentExps;
        }
      }
      const recentTrades = readTailJsonl(TRADES_FILE, 120);
      return sendJson(res, 200, {
        ok: true,
        brain,
        recentTrades,
        diskStats: getDiskMemoryStats(),
      });
    }

    if (req.method === 'POST' && req.url === '/api/memory/save') {
      ensureDataDir();
      const body = await readBody(req);
      if (body.brain) {
        // Store compact brain (keep up to 2,000 active replay entries in brain.json; full archive lives in experiences.jsonl)
        const brainCopy = { ...body.brain };
        if (brainCopy.neuralNet && Array.isArray(brainCopy.neuralNet.replayBuffer)) {
          brainCopy.neuralNet = {
            ...brainCopy.neuralNet,
            replayBuffer: brainCopy.neuralNet.replayBuffer.slice(-2000),
          };
        }
        fs.writeFileSync(BRAIN_FILE, JSON.stringify(brainCopy), 'utf-8');
      }
      if (Array.isArray(body.newExperiences) && body.newExperiences.length > 0) {
        const lines = body.newExperiences.map((e) => JSON.stringify(e)).join('\n') + '\n';
        fs.appendFileSync(EXP_FILE, lines, 'utf-8');
      }
      if (Array.isArray(body.newTrades) && body.newTrades.length > 0) {
        const lines = body.newTrades.map((t) => JSON.stringify(t)).join('\n') + '\n';
        fs.appendFileSync(TRADES_FILE, lines, 'utf-8');
      }
      return sendJson(res, 200, {
        ok: true,
        diskStats: getDiskMemoryStats(),
      });
    }

    if (req.method === 'GET' && req.url === '/api/memory/stats') {
      return sendJson(res, 200, {
        ok: true,
        diskStats: getDiskMemoryStats(),
      });
    }

    if (req.method === 'POST' && req.url === '/api/memory/reset') {
      ensureDataDir();
      for (const f of [BRAIN_FILE, EXP_FILE, TRADES_FILE]) {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      }
      return sendJson(res, 200, { ok: true, diskStats: getDiskMemoryStats() });
    }

    return sendJson(res, 404, { ok: false, error: 'Rota não encontrada.' });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err.message || 'Erro interno no servidor.' });
  }
});

// Server-side 10s Position Watchdog: protects Stop Loss / Break-Even / Take Profit even if browser tab closes
setInterval(async () => {
  if (watchdogBusy || !activeServerPosition || !activeServerPosition.symbol || !activeServerPosition.entryPrice) return;
  watchdogBusy = true;
  try {
    const pos = activeServerPosition;
    const baseUrl = getBaseUrl(brokerConfig.environment);
    const pRes = await fetch(`${baseUrl}/api/v3/ticker/price?symbol=${pos.symbol}`);
    if (!pRes.ok) return;
    const pJson = await pRes.json();
    const curPrice = parseFloat(pJson.price || '0');
    if (!(curPrice > 0)) return;

    const rawPnlPct =
      pos.side === 'LONG'
        ? (curPrice - pos.entryPrice) / pos.entryPrice
        : (pos.entryPrice - curPrice) / pos.entryPrice;

    const sl = Number(pos.slPct || 0.01);
    const tp = Number(pos.tpPct || 0.02);
    const bestPnlPct = Math.max(Number(pos.bestPnlPct || 0), rawPnlPct);
    if (bestPnlPct > Number(pos.bestPnlPct || 0)) {
      pos.bestPnlPct = bestPnlPct;
      saveOpenPositionToDisk(pos);
    }

    const breakEvenTriggered = Boolean(pos.partialTaken) || bestPnlPct >= tp * 0.55;
    const effectiveFloor = breakEvenTriggered ? Math.max(0.0012, bestPnlPct - sl * 0.45) : -sl;

    let closeReason = null;
    if (rawPnlPct <= effectiveFloor) {
      closeReason = breakEvenTriggered ? 'Watchdog Servidor: Break-Even' : 'Watchdog Servidor: Stop Loss';
    } else if (rawPnlPct >= tp) {
      closeReason = 'Watchdog Servidor: Take Profit';
    }

    if (closeReason) {
      let brokerOrderId = null;
      if (brokerConfig.connected && (pos.brokerQty > 0 || pos.side === 'SHORT')) {
        try {
          const closeParams =
            pos.side === 'LONG'
              ? { symbol: pos.symbol, side: 'SELL', type: 'MARKET', quantity: roundToStep(pos.brokerQty, await getStepSize(pos.symbol)) }
              : { symbol: pos.symbol, side: 'BUY', type: 'MARKET', quoteOrderQty: Number(pos.notional || 20).toFixed(2) };
          const ord = await binanceSignedRequest('POST', '/api/v3/order', closeParams);
          brokerOrderId = ord?.orderId || null;
        } catch {}
      }
      const netPnlPct = rawPnlPct - 0.001;
      const pnlUsd = Number(((pos.notional || 0) * netPnlPct).toFixed(2));
      serverRiskState.currentEquity = Number(Math.max(0, serverRiskState.currentEquity + pnlUsd).toFixed(2));
      if (serverRiskState.currentEquity > serverRiskState.peakEquity) serverRiskState.peakEquity = serverRiskState.currentEquity;
      saveRiskStateToDisk();

      ensureDataDir();
      fs.appendFileSync(
        WATCHDOG_LOG_FILE,
        JSON.stringify({
          ts: Date.now(),
          symbol: pos.symbol,
          side: pos.side,
          entryPrice: pos.entryPrice,
          exitPrice: curPrice,
          pnlUsd,
          pnlPct: Number((netPnlPct * 100).toFixed(2)),
          reason: closeReason,
          brokerOrderId,
        }) + '\n',
        'utf-8'
      );
      saveOpenPositionToDisk(null);
      console.log(`[WATCHDOG] Fechou ${pos.symbol} (${pos.side}) por ${closeReason} | PnL: $${pnlUsd}`);
    }
  } catch {
    // ignore transient network error
  } finally {
    watchdogBusy = false;
  }
}, 10000);

// Scheduled Automatic Genetic Evolution (every 6h, strict 60/20/20 + PF>=1.25 gate, Testnet/Paper ONLY)
const AUTO_EVO_INTERVAL_MS = 6 * 60 * 60 * 1000;
const autoEvoState = {
  enabled: true,
  mode: 'TESTNET_PAPER_ONLY',
  cadenceHours: 6,
  running: false,
  totalRuns: 0,
  promotions: 0,
  rejections: 0,
  lastRunAt: null,
  lastOutcome: 'Aguardando próximo ciclo automático (6h)',
  nextRunAt: new Date(Date.now() + AUTO_EVO_INTERVAL_MS).toISOString(),
};

async function triggerAutoEvolution(source = 'scheduled') {
  if (autoEvoState.running) {
    return { ...loadChampionDNA(), skipped: true, reason: 'Evolução já em andamento.' };
  }
  autoEvoState.running = true;
  try {
    console.log(`[AUTO-EVO] (${source}) Iniciando evolução genética (5 pares, 18.000 velas, portão PF >= 1.25)...`);
    const evolved = await runGeneticEvolution(4, 24);
    autoEvoState.totalRuns++;
    autoEvoState.lastRunAt = new Date().toISOString();
    autoEvoState.nextRunAt = new Date(Date.now() + AUTO_EVO_INTERVAL_MS).toISOString();
    if (evolved.promoted) {
      autoEvoState.promotions++;
      autoEvoState.lastOutcome = `PROMOVIDO DNA #${evolved.generation} (Val PF ${evolved.validationMetrics?.profitFactor} | Locked PF ${evolved.lockedTestMetrics?.profitFactor})`;
    } else {
      autoEvoState.rejections++;
      autoEvoState.lastOutcome = `MANTIDO DNA #${evolved.generation} — ${evolved.rejectReason || 'candidato não superou o portão PF >= 1.25'}`;
    }
    console.log(`[AUTO-EVO] Concluída: ${autoEvoState.lastOutcome}`);
    return evolved;
  } catch (err) {
    autoEvoState.lastRunAt = new Date().toISOString();
    autoEvoState.lastOutcome = `Erro: ${err.message}`;
    console.error('[AUTO-EVO] Erro na evolução automática:', err.message);
    return { ...loadChampionDNA(), error: err.message };
  } finally {
    autoEvoState.running = false;
  }
}

setInterval(() => {
  triggerAutoEvolution('scheduled');
}, AUTO_EVO_INTERVAL_MS);

server.listen(PORT, () => {
  console.log(`DCG Quant AI Broker Bridge rodando em http://localhost:${PORT} (Auto-Evolução ativa: a cada 6h, Paper/Testnet ONLY)`);
});
