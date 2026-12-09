/**
 * AI Supervisor & Coach module:
 * - Built-in Quantitative Auditor (zero API keys needed)
 * - Meta Llama 3.3 (via free Groq API) Supervisor
 * - WhatsApp / Meta AI Mobile Report Exporter
 * - Telegram Push Alerts
 */

export function analyzePerformanceLocally({ brain, trades, blindMetrics, config, liveStats }) {
  const closed = trades || [];
  let grossProfit = 0;
  let grossLoss = 0;
  let stopLosses = 0;
  let takeProfits = 0;
  let chopLosses = 0;

  for (const t of closed) {
    if (t.pnlUsd > 0) grossProfit += t.pnlUsd;
    else {
      grossLoss += Math.abs(t.pnlUsd);
      if (t.exitReason === 'Stop Loss') stopLosses++;
      if (t.entryStateKey && t.entryStateKey.includes('CHOP')) chopLosses++;
    }
    if (t.exitReason === 'Take Profit') takeProfits++;
  }

  const sessionPF = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 9.99 : 0;
  const pf = blindMetrics ? blindMetrics.profitFactor : Number(sessionPF.toFixed(2));
  const dd = blindMetrics ? blindMetrics.maxDrawdownPct : 0;
  const winRate = brain.totalTrades > 0 ? (brain.wins / brain.totalTrades) * 100 : 0;

  const liveTrades = Number(liveStats?.binanceTotal || 0);
  const livePF = Number(liveStats?.binancePF || 0);

  // Readiness criteria before moving from Testnet to Real Money (requires BOTH offline AND 30+ live Testnet trades!)
  const checks = [
    {
      label: 'Experiência Mínima Offline (≥ 200 operações aprendidas)',
      passed: brain.totalTrades >= 200,
      value: `${brain.totalTrades} / 200`,
    },
    {
      label: 'Profit Factor Offline ≥ 1.50 (Ganha $1.50+ para cada $1 perdido)',
      passed: pf >= 1.5,
      value: pf.toFixed(2),
    },
    {
      label: 'Drawdown Máximo < 8.0% no Teste Cego (30%)',
      passed: blindMetrics ? dd < 8.0 : false,
      value: blindMetrics ? `${dd.toFixed(2)}%` : 'Execute 1 treino',
    },
    {
      label: 'Taxa de Acerto Offline Saudável (≥ 52%)',
      passed: winRate >= 52,
      value: `${winRate.toFixed(1)}%`,
    },
    {
      label: 'Amostra Mínima Ao Vivo na Binance Testnet (≥ 30 operações)',
      passed: liveTrades >= 30,
      value: `${liveTrades} / 30`,
    },
    {
      label: 'Profit Factor Ao Vivo na Testnet ≥ 1.25 (com 30+ ops)',
      passed: liveTrades >= 30 && livePF >= 1.25,
      value: liveTrades >= 30 ? livePF.toFixed(2) : `Aguardando (${liveTrades}/30)`,
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;
  const rawScore = Math.round((passedCount / checks.length) * 100);
  // Hard cap: NEVER report 100% ready before 30+ live Binance Testnet trades!
  const readinessScore = liveTrades < 30 ? Math.min(67, rawScore) : rawScore;

  const tips = [];
  const recommendedSettings = {};

  if (chopLosses >= 2 && !config.regimeFilter) {
    tips.push('Detectei vários prejuízos em mercado lateral (CHOP). Ative o Filtro ADX para bloquear entradas sem tendência.');
    recommendedSettings.regimeFilter = true;
  }
  if (!config.useDynamicATR) {
    tips.push('Stop/Alvo fixo está sofrendo com variação de volatilidade. Ative o ATR Dinâmico (1:2) para adaptar alvos ao ativo.');
    recommendedSettings.useDynamicATR = true;
  }
  if (stopLosses > takeProfits * 1.5 && closed.length >= 6) {
    tips.push('Muitos Stop Loss acionados cedo demais. Mantenha o tempo gráfico em 15m com ATR Dinâmico ativado (1,9x ATR).');
    recommendedSettings.useDynamicATR = true;
  }
  if (brain.totalTrades < 200) {
    tips.push(`A IA ainda está jovem (${brain.totalTrades} trades). Deixe o "Treino Contínuo" rodando até passar de 200 operações e testar na Binance Testnet.`);
  }
  if (pf >= 1.5 && brain.totalTrades >= 200 && dd < 8) {
    tips.push('Desempenho consistente! O modelo passou nos critérios de Teste Cego e está pronto para validação prolongada na Binance Testnet.');
  }
  if (tips.length === 0) {
    tips.push('Parâmetros equilibrados. Continue monitorando o Profit Factor no Teste Cego (30%) e evite alterar configurações no meio de uma sequência.');
  }

  return {
    profitFactor: pf,
    maxDrawdownPct: dd,
    winRate: Number(winRate.toFixed(1)),
    readinessScore,
    checks,
    tips,
    recommendedSettings,
    hasRecommendations: Object.keys(recommendedSettings).length > 0,
  };
}

/**
 * Calls Meta Llama 3.3 (70B) via Groq's free API to supervise and coach the trading robot.
 */
export async function askMetaLlamaSupervisor(groqApiKey, payload) {
  const key = String(groqApiKey || '').trim();

  const { symbol, timeframe, brain, audit, blindMetrics, recentTrades } = payload;
  const topWeights = Object.entries(brain.weights || {})
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k.toUpperCase()}: ${(v * 100).toFixed(1)}%`)
    .join(', ');

  const prompt = `Você é um Especialista Quantitativo em Day Trade supervisionando um robô autônomo com Rede Neural MLP + Q-Learning chamado AlphaBot.
Analise os dados atuais abaixo e dê um diagnóstico objetivo em português do Brasil (máximo 6 tópicos curtos):
- Ativo/Timeframe: ${symbol} (${timeframe})
- Geração da IA: #${brain.generation} | Total Trades Aprendidos: ${brain.totalTrades} | Win Rate: ${audit.winRate}%
- Profit Factor: ${audit.profitFactor} | Drawdown Máx (Teste Cego 30%): ${audit.maxDrawdownPct}%
- Teste Cego 30%: ${blindMetrics ? `${blindMetrics.tradesCount} trades, PnL ${blindMetrics.netPnlPct}%` : 'ainda não rodado'}
- MLP Replay Buffer: ${brain.neuralNet?.replayBuffer?.length || 0}/400 | Loss: ${(brain.neuralNet?.lastLoss || 0).toFixed(4)}
- Pesos Neurais Atuais: ${topWeights}
- Últimas 5 operações: ${JSON.stringify((recentTrades || []).slice(0, 5).map((t) => ({ side: t.side, pnlPct: (t.pnlPct * 100).toFixed(2) + '%', motivo: t.exitReason })))}

Diga: (1) Nota de 0 a 10 para o momento atual, (2) Principal ponto fraco detectado, (3) 2 ajustes práticos de risco/timeframe/indicadores para melhorar o Profit Factor, (4) Se já está pronto para Binance Testnet ou dinheiro real.`;

  // 1. Try local secure backend proxy (/api/supervisor/llama) when running locally
  if (!key) {
    try {
      const localRes = await fetch('/api/supervisor/llama', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      if (localRes.ok) {
        const localData = await localRes.json();
        if (localData.ok && localData.reply) return localData.reply;
      }
    } catch {
      // fall through to require key on static hosting
    }
    throw new Error('Informe sua chave gratuita da Groq (console.groq.com) para consultar a IA Meta Llama 3.3.');
  }

  // 2. Direct Groq API call (works on GitHub Pages / mobile browser too)
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'openai/gpt-oss-120b',
      temperature: 0.4,
      max_tokens: 600,
      messages: [
        { role: 'system', content: 'Você é o Supervisor IA (120B via Groq) de um robô de Day Trade. Seja direto, técnico, realista sobre risco e fale em português.' },
        { role: 'user', content: prompt },
      ],
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || `Erro API Groq (${res.status})`);
  }
  return data.choices?.[0]?.message?.content || 'Sem resposta do modelo.';
}

/**
 * Generates a WhatsApp share link formatted as a prompt for Meta AI on the user's phone.
 */
export function buildWhatsAppReportUrl({ symbol, timeframe, brain, audit, blindMetrics }) {
  const weightsStr = Object.entries(brain.weights || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([k, v]) => `${k.toUpperCase()} ${(v * 100).toFixed(0)}%`)
    .join(' | ');

  const text = [
    `🤖 *Relatório AlphaBot DayTrade IA* (${symbol} ${timeframe})`,
    `• Geração: #${brain.generation} (${brain.totalTrades} trades)`,
    `• Taxa de Acerto: ${audit.winRate}%`,
    `• Profit Factor: ${audit.profitFactor} | Drawdown Cego: ${audit.maxDrawdownPct}%`,
    `• Prontidão p/ Real: ${audit.readinessScore}%`,
    blindMetrics ? `• Teste Cego (30%): ${blindMetrics.tradesCount} ops | ${blindMetrics.netPnlPct >= 0 ? '+' : ''}${blindMetrics.netPnlPct}%` : '',
    `• Top Pesos: ${weightsStr}`,
    '',
    `Meta AI, analise esse desempenho do meu robô de Day Trade e me dê 3 dicas práticas de melhoria de risco e estratégia!`,
  ]
    .filter(Boolean)
    .join('\n');

  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/**
 * Sends a push report to a Telegram chat via Telegram Bot API.
 */
export async function sendTelegramAlert(botToken, chatId, message) {
  const token = String(botToken || '').trim();
  const chat = String(chatId || '').trim();
  if (!token || !chat) {
    throw new Error('Informe o Bot Token e o Chat ID do Telegram.');
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chat,
      text: message,
      parse_mode: 'Markdown',
    }),
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(data.description || 'Falha ao enviar alerta no Telegram.');
  }
  return true;
}
