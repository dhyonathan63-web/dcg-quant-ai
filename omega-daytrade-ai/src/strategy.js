// Estratégia da Ômega — reversão à média, a paciente.
//
// Ela NÃO persegue tendência (é o contrário do DCG Quant AI e do Beta).
// Ela espera o preço esticar demais da média e opera o retorno:
//
// COMPRA (o preço caiu demais):
//   - fechamento ABAIXO da banda inferior de Bollinger (20, 2σ)
//   - RSI(14) <= limiar de compra (30, ajustado pelo Q-learning entre 25 e 35)
//   - volume do candle >= 1,1x a média de 20 (o movimento tem participação)
//   - macro 4h em alta (fechamento acima da EMA200 de 4h): compra a baixa
//     DENTRO de uma tendência de alta — nunca contra o macro.
//
// VENDA (o preço subiu demais):
//   - fechamento ACIMA da banda superior de Bollinger
//   - RSI(14) >= limiar de venda (70, ajustado pelo Q-learning entre 65 e 75)
//   - volume >= 1,1x a média
//   - macro 4h em baixa (fechamento abaixo da EMA200 de 4h).
//
// SAÍDA (o que vier primeiro):
//   - alvo: banda do meio (a média — a reversão se completou) ou 1,5x ATR
//   - stop: 1,0x ATR além da entrada
//   - RSI volta a 50 (o fôlego da reversão acabou)
//   - 24 velas (6h) sem reverter: sai para não ficar presa na tendência.
//
// Pesquisa que fundamenta: reversão BB+RSI tem taxa de acerto alta
// (54–81% em 24 backtests de 1 ano em cripto), mas a maioria dos testes
// terminou no negativo sem filtro e sem stop — por isso o filtro macro,
// o stop de 1x ATR e o limite de 6h são parte da estratégia, não enfeite.
// Fontes em FONTES.md.
import { CONFIG } from './config.js';

const S = CONFIG.strategy;

// Avalia um candle fechado. `ind` traz os indicadores já calculados.
// Retorna { side, reasons[] } ou { side: null, reasons[] }.
export function evaluateSignal(ctx) {
  const reasons = [];
  const { close, rsi, lower, upper, mid, atr, volRatio, macro, q } = ctx;

  if (rsi == null || lower == null || atr == null || volRatio == null || macro == null) {
    return { side: null, reasons: ['sem indicadores suficientes'] };
  }

  const thLong = q.thresholds.rsiLong;
  const thShort = q.thresholds.rsiShort;

  // --- Modo 'hook' (gancho): entra só quando o preço volta para dentro
  // da banda depois de ter tocado nela — a reversão já começou.
  if (S.entryMode === 'hook' && ctx.prev) {
    const p = ctx.prev;
    if (p.close <= p.lower && close > lower && rsi <= thLong) {
      if (volRatio < S.minVolRatio) return { side: null, reasons: [`volume fraco (${volRatio.toFixed(2)}x < ${S.minVolRatio}x)`] };
      if (macro !== 'alta') return { side: null, reasons: ['macro 4h não está em alta — não compra a baixa contra o macro'] };
      return { side: 'LONG', reasons: [`gancho: voltou para dentro da banda, RSI ${rsi.toFixed(1)} <= ${thLong}`, `volume ${volRatio.toFixed(2)}x`, 'macro 4h em alta'] };
    }
    if (p.close >= p.upper && close < upper && rsi >= thShort) {
      if (volRatio < S.minVolRatio) return { side: null, reasons: [`volume fraco (${volRatio.toFixed(2)}x < ${S.minVolRatio}x)`] };
      if (macro !== 'baixa') return { side: null, reasons: ['macro 4h não está em baixa — não vende o topo contra o macro'] };
      return { side: 'SHORT', reasons: [`gancho: voltou para dentro da banda, RSI ${rsi.toFixed(1)} >= ${thShort}`, `volume ${volRatio.toFixed(2)}x`, 'macro 4h em baixa'] };
    }
    return { side: null, reasons: ['sem gancho: preço não voltou para dentro da banda'] };
  }

  // --- Modo 'touch' (padrão): entra no toque da banda. ---

  // --- Candidata a COMPRA ---
  if (close <= lower && rsi <= thLong) {
    if (volRatio < S.minVolRatio) return { side: null, reasons: [`volume fraco (${volRatio.toFixed(2)}x < ${S.minVolRatio}x)`] };
    if (macro !== 'alta') return { side: null, reasons: ['macro 4h não está em alta — não compra a baixa contra o macro'] };
    return { side: 'LONG', reasons: [`abaixo da banda inferior, RSI ${rsi.toFixed(1)} <= ${thLong}`, `volume ${volRatio.toFixed(2)}x`, 'macro 4h em alta'] };
  }

  // --- Candidata a VENDA ---
  if (close >= upper && rsi >= thShort) {
    if (volRatio < S.minVolRatio) return { side: null, reasons: [`volume fraco (${volRatio.toFixed(2)}x < ${S.minVolRatio}x)`] };
    if (macro !== 'baixa') return { side: null, reasons: ['macro 4h não está em baixa — não vende o topo contra o macro'] };
    return { side: 'SHORT', reasons: [`acima da banda superior, RSI ${rsi.toFixed(1)} >= ${thShort}`, `volume ${volRatio.toFixed(2)}x`, 'macro 4h em baixa'] };
  }

  // Nenhuma candidata: registra o motivo mais próximo, para o log de decisões.
  if (close <= lower) reasons.push(`na banda inferior mas RSI ${rsi.toFixed(1)} > ${thLong}`);
  else if (close >= upper) reasons.push(`na banda superior mas RSI ${rsi.toFixed(1)} < ${thShort}`);
  else reasons.push('preço dentro das bandas — nada esticado');
  return { side: null, reasons };
}

// Preço de stop e de alvo a partir da entrada.
export function exitLevels(side, entryPrice, atr, mid) {
  if (side === 'LONG') {
    return {
      stop: entryPrice - S.slAtr * atr,
      target: Math.min(mid, entryPrice + S.tpAtr * atr),
    };
  }
  return {
    stop: entryPrice + S.slAtr * atr,
    target: Math.max(mid, entryPrice - S.tpAtr * atr),
  };
}
