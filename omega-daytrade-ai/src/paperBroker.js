// Broker de papel da Ômega — simulação, nunca ordem real.
//
// Uma posição por par. Entrada com 25% da banca (teto 35%). Taxa de
// 0,05% por lado. O placar soma ganhos e subtrai derrotas, como na
// Binance de verdade: banca atual = banca inicial + lucro líquido.

import { CONFIG } from './config.js';
import { exitLevels } from './strategy.js';

const S = CONFIG.strategy;

export class PaperBroker {
  constructor(startingBankroll, qLearner, risk) {
    this.starting = startingBankroll;
    this.bankroll = startingBankroll;
    this.q = qLearner;
    this.risk = risk;
    this.positions = {}; // par -> posição aberta
    this.trades = [];
    this.decisions = []; // log de decisões (entradas, vetos, bloqueios)
    this.lastCandleIdx = {}; // cooldown por par
    this.maxDrawdown = 0;
    this.peak = startingBankroll;
    this.lossStreak = 0;
    // Quando false, fechar operação NÃO atualiza a tabela Q nem os limiares.
    // É assim que validação e teste travado mantêm o Q congelado.
    this.learningEnabled = true;
  }

  // Mão progressiva por desempenho ao vivo comprovado (teto 35%):
  // Base 15% -> 25% com 30+ trades e PF >= 1,25 -> 35% com 50+ trades e PF >= 1,45;
  // Reduz após perdas consecutivas (2 seguidas: -30%; 3+ seguidas ou PF < 1,0: 10%).
  progressivePositionPct() {
    const n = this.trades.length;
    const grossWin = this.trades.filter((t) => t.netUsdt > 0).reduce((s, t) => s + t.netUsdt, 0);
    const grossLoss = Math.abs(this.trades.filter((t) => t.netUsdt <= 0).reduce((s, t) => s + t.netUsdt, 0));
    const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 5.0 : 0;

    let pct = 15;
    if (n >= 50 && pf >= 1.45) pct = 35;
    else if (n >= 30 && pf >= 1.25) pct = 25;

    if (this.lossStreak >= 3 || (n >= 10 && pf < 1.0)) pct = 10;
    else if (this.lossStreak === 2) pct = +(pct * 0.7).toFixed(1);

    return Math.min(CONFIG.maxPositionPct, Math.max(10, pct));
  }

  fee(notionalUsd) {
    return notionalUsd * (CONFIG.feePerSidePct / 100);
  }

  _log(entry) {
    this.decisions.push({ at: new Date(entry.time).toISOString(), ...entry });
    if (this.decisions.length > 500) this.decisions.shift();
  }

  // Tenta abrir uma posição a partir de um sinal avaliado.
  // `qDecision` é o veredito do Q-learning. `training` liga a exploração.
  tryOpen(pair, signal, price, time, idx, qDecision) {
    const ctx = { pair, time, idx };
    if (this.positions[pair]) return this._block(ctx, 'já existe posição aberta neste par', signal);
    const sinceClose = this.lastCandleIdx[pair] == null ? 99 : idx - this.lastCandleIdx[pair];
    if (sinceClose < S.cooldownCandles) {
      return this._block(ctx, `cooldown: ${S.cooldownCandles - sinceClose} vela(s) restantes`, signal);
    }
    const riskCheck = this.risk.check(time, this.bankroll);
    if (!riskCheck.ok) return this._block(ctx, riskCheck.reason, signal);
    if (!signal.side) return this._block(ctx, signal.reasons[0] || 'sem sinal', signal);

    // Veto do Q-learning: só entra quando a experiência diz que vale.
    if (qDecision.action !== 'enter') {
      return this._block(ctx, `veto da Q-table (Q entrar ${qDecision.qEnter.toFixed(3)} <= Q pular ${qDecision.qSkip.toFixed(3)})`, signal);
    }

    const posPct = this.progressivePositionPct();
    const sizeUsd = Math.min(this.bankroll * (posPct / 100), this.risk.maxPositionUsd(this.bankroll));
    const qty = sizeUsd / price;
    const entryFee = this.fee(sizeUsd);
    const levels = exitLevels(signal.side, price, signal.atr, signal.mid);
    this.positions[pair] = {
      pair, side: signal.side, entryPrice: price, qty, sizeUsd,
      stop: levels.stop, target: levels.target,
      entryTime: time, entryIdx: idx, entryFee,
      qState: qDecision.state, rsiAtEntry: signal.rsi,
    };
    this._log({ ...ctx, type: 'entrada', side: signal.side, price, sizeUsd: +sizeUsd.toFixed(2), reasons: signal.reasons });
    return { opened: true };
  }

  // Verifica saídas da posição aberta neste candle (usa high/low do candle).
  checkExits(pair, candle, idx, rsiNow, midNow, upperNow = null, lowerNow = null) {
    const pos = this.positions[pair];
    if (!pos) return null;
    let exitPrice = null;
    let reason = null;
    const useOppositeBand = S.tpMode === 'opposite_band';
    if (pos.side === 'LONG') {
      if (candle.l <= pos.stop) { exitPrice = pos.stop; reason = 'stop (2x ATR)'; }
      else if (useOppositeBand && upperNow != null && candle.h >= upperNow) { exitPrice = upperNow; reason = 'alvo (banda superior)'; }
      else if (!useOppositeBand && candle.h >= pos.target) { exitPrice = pos.target; reason = 'alvo (reversão)'; }
      else if (!useOppositeBand && candle.c >= midNow) { exitPrice = candle.c; reason = 'voltou à média'; }
      else if (!useOppositeBand && rsiNow != null && rsiNow >= 50) { exitPrice = candle.c; reason = 'RSI voltou a 50'; }
      else if (idx - pos.entryIdx >= S.maxHoldCandles) { exitPrice = candle.c; reason = `tempo esgotado (${S.maxHoldCandles} velas)`; }
    } else {
      if (candle.h >= pos.stop) { exitPrice = pos.stop; reason = 'stop (2x ATR)'; }
      else if (useOppositeBand && lowerNow != null && candle.l <= lowerNow) { exitPrice = lowerNow; reason = 'alvo (banda inferior)'; }
      else if (!useOppositeBand && candle.l <= pos.target) { exitPrice = pos.target; reason = 'alvo (reversão)'; }
      else if (!useOppositeBand && candle.c <= midNow) { exitPrice = candle.c; reason = 'voltou à média'; }
      else if (!useOppositeBand && rsiNow != null && rsiNow <= 50) { exitPrice = candle.c; reason = 'RSI voltou a 50'; }
      else if (idx - pos.entryIdx >= S.maxHoldCandles) { exitPrice = candle.c; reason = `tempo esgotado (${S.maxHoldCandles} velas)`; }
    }
    if (exitPrice == null) return null;
    return this._close(pair, exitPrice, candle.t, idx, reason);
  }

  _close(pair, exitPrice, time, idx, reason) {
    const pos = this.positions[pair];
    delete this.positions[pair];
    this.lastCandleIdx[pair] = idx;
    const exitNotional = pos.qty * exitPrice;
    const exitFee = this.fee(exitNotional);
    const gross = pos.side === 'LONG'
      ? (exitPrice - pos.entryPrice) * pos.qty
      : (pos.entryPrice - exitPrice) * pos.qty;
    const net = gross - pos.entryFee - exitFee;
    this.bankroll += net;
    if (this.bankroll > this.peak) this.peak = this.bankroll;
    const dd = ((this.peak - this.bankroll) / this.peak) * 100;
    if (dd > this.maxDrawdown) this.maxDrawdown = dd;
    const won = net > 0;
    this.lossStreak = won ? 0 : this.lossStreak + 1;
    const trade = {
      pair, side: pos.side, entryPrice: pos.entryPrice, exitPrice,
      sizeUsd: +pos.sizeUsd.toFixed(2),
      grossUsdt: +gross.toFixed(2), feesUsdt: +(pos.entryFee + exitFee).toFixed(2),
      netUsdt: +net.toFixed(2), won, reason,
      entryTime: new Date(pos.entryTime).toISOString(),
      exitTime: new Date(time).toISOString(),
      holdCandles: idx - pos.entryIdx,
    };
    this.trades.push(trade);
    // A experiência realimenta a tabela Q e os limiares de RSI —
    // só quando o aprendizado está ligado (treino). Em validação e
    // teste travado o Q fica congelado: nada aqui pode aprender.
    if (this.learningEnabled) {
      const reward = Math.max(-0.2, Math.min(0.2, net / pos.sizeUsd));
      this.q.learn(pos.qState, reward, null);
      const adj = this.q.recordBucket(pos.side, pos.rsiAtEntry, won);
      this._log({ pair, time, idx, type: 'saída', side: pos.side, price: exitPrice, netUsdt: trade.netUsdt, reason, qAdjust: adj });
    } else {
      this._log({ pair, time, idx, type: 'saída', side: pos.side, price: exitPrice, netUsdt: trade.netUsdt, reason });
    }
    return trade;
  }

  _block(ctx, reason, signal) {
    this._log({ ...ctx, type: 'bloqueio', side: signal?.side || null, reason });
    return { opened: false, reason };
  }

  scoreboard() {
    const wins = this.trades.filter((t) => t.won);
    const losses = this.trades.filter((t) => !t.won);
    const grossProfit = wins.reduce((a, t) => a + t.netUsdt, 0);
    const grossLoss = Math.abs(losses.reduce((a, t) => a + t.netUsdt, 0));
    const net = this.trades.reduce((a, t) => a + t.netUsdt, 0);
    const perPair = {};
    for (const t of this.trades) {
      const p = (perPair[t.pair] ||= { trades: 0, wins: 0, netUsdt: 0 });
      p.trades++;
      if (t.won) p.wins++;
      p.netUsdt = +(p.netUsdt + t.netUsdt).toFixed(2);
    }
    return {
      bot: CONFIG.name,
      mode: CONFIG.mode,
      trades: this.trades.length,
      wins: wins.length,
      losses: losses.length,
      winRatePct: this.trades.length ? +(wins.length / this.trades.length * 100).toFixed(1) : 0,
      grossProfitUsdt: +grossProfit.toFixed(2),
      grossLossUsdt: +grossLoss.toFixed(2),
      netPnlUsdt: +net.toFixed(2),
      profitFactor: grossLoss > 0 ? +(grossProfit / grossLoss).toFixed(2) : (grossProfit > 0 ? Infinity : 0),
      startingBankrollUsdt: this.starting,
      bankrollUsdt: +this.bankroll.toFixed(2), // inicial + líquido, como na Binance
      maxDrawdownPct: +this.maxDrawdown.toFixed(2),
      openPositions: Object.keys(this.positions).length,
      currentPositionPct: this.progressivePositionPct(),
      lossStreak: this.lossStreak,
      perPair,
    };
  }
}
