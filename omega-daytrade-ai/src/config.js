// Ômega — configuração central.
//
// REGRA DE SEGURANÇA Nº 1: este projeto NÃO tem código de ordem real.
// Não existe função de envio de ordem assinada, não existe modo LIVE.
// O único "broker" é o paperBroker (simulação em memória). Dinheiro real
// é impossível por construção, não só por configuração.
export const CONFIG = {
  name: 'Ômega',
  nickname: 'a paciente',
  version: '1.0.0',
  mode: 'paper', // TRAVADO. Qualquer outro valor é rejeitado na inicialização.
  pairs: ['ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'BTCUSDT', 'XRPUSDT'],
  timeframe: '4h',
  macroTimeframe: '1d',
  startingBankrollUsdt: 1000,

  // Taxas: 0,05% por lado = 0,10% ida e volta (padrão spot Binance).
  feePerSidePct: 0.05,
  positionPct: 25, // 25% da banca por operação (o código divide por 100)
  maxPositionPct: 35, // teto igual ao do DCG Quant AI (duelo justo)

  // Limites de risco — iguais aos do DCG Quant AI para o duelo ser justo.
  risk: {
    dailyLossPct: 5, // para o dia se perder 5% da banca inicial
    maxDrawdownPct: 8, // para tudo se a banca cair 8% do pico
  },

  strategy: {
    bbPeriod: 20,
    bbMult: 2,
    rsiPeriod: 14,
    rsiLong: 40, // entrada comprada quando RSI <= este valor (4h Mais Ativa validada 2025-2026: quase 2x mais ops e +31,7%)
    rsiShort: 60, // entrada vendida quando RSI >= este valor
    rsiLongMin: 32, // o Q-learning pode apertar/afrouxar dentro destes limites
    rsiLongMax: 44,
    rsiShortMin: 56,
    rsiShortMax: 68,
    atrPeriod: 14,
    volPeriod: 20,
    minVolRatio: 0.8, // volume do candle >= 0,8x a média de 20
    tpMode: 'opposite_band', // alvo na banda oposta de Bollinger (sem corte precoce na média/RSI 50)
    tpAtr: 3.0, // fallback de alvo
    slAtr: 2.0, // stop duro: 2,0x ATR além da entrada
    maxHoldCandles: 36, // 36 velas de 4h (6 dias): se não reverteu, sai
    cooldownCandles: 1, // espera 1 vela de 4h depois de fechar antes de reentrar
    entryMode: 'hook', // gancho de Connors (validado 4h-D: 2025 PF 1.28, S1-2026 PF 1.65, S2-2026 PF 2.35)
  },

  // Q-learning (tabela Q): aprende com cada operação fechada.
  q: {
    alpha: 0.15, // taxa de aprendizado
    gamma: 0.85, // desconto do futuro
    epsilonTrain: 0.15, // explora 15% das vezes no treino
    epsilonLive: 0.05, // explora 5% ao vivo (para não travar num estado ruim)
    initialOptimism: 0.01, // Q inicial de "entrar": estados novos são testados
  },

  pollSeconds: 60, // verifica sinais a cada 60s (vela de 15m só fecha 4x por hora)
  port: 3100,
  // Origens permitidas a falar com este servidor (nunca '*').
  allowedOrigins: [
    'http://localhost:3100',
    'http://127.0.0.1:3100',
    'http://100.91.15.47:3100', // PC do usuário na Tailscale
  ],
};

// Trava de segurança: se alguém editar o modo, o processo morre na largada.
if (CONFIG.mode !== 'paper') {
  throw new Error('Ômega só opera em PAPER. Modo LIVE não existe neste projeto.');
}
