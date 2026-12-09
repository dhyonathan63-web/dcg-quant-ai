// Gestão de risco — os mesmos limites do DCG Quant AI (duelo justo).
//
// - Perda diária de 5% da banca inicial: o dia acabou, sem novas entradas.
// - Drawdown de 8% do pico da banca: tudo parado até reset manual.
// - Posição máxima de 35% da banca por operação.
// - Kill-switch: trava tudo imediatamente (mão humana ou automática).

import { CONFIG } from './config.js';

export class RiskManager {
  constructor(startingBankroll) {
    this.starting = startingBankroll;
    this.peak = startingBankroll;
    this.dayKey = null;
    this.dayStartBankroll = startingBankroll;
    this.killed = false;
    this.killReason = null;
    this.blocks = []; // contador de bloqueios por motivo
  }

  _newDay(now) {
    const key = new Date(now).toISOString().slice(0, 10);
    if (key !== this.dayKey) {
      this.dayKey = key;
      this.dayStartBankroll = this.currentBankroll;
    }
  }

  // Chamado a cada tick com a banca atual. Retorna { ok, reason }.
  check(now, bankroll) {
    this.currentBankroll = bankroll;
    this._newDay(now);
    if (bankroll > this.peak) this.peak = bankroll;
    if (this.killed) return { ok: false, reason: `kill-switch ativo (${this.killReason})` };

    const dayLossPct = ((this.dayStartBankroll - bankroll) / this.dayStartBankroll) * 100;
    if (dayLossPct >= CONFIG.risk.dailyLossPct) {
      const reason = `limite de perda diária atingido (${dayLossPct.toFixed(2)}% >= ${CONFIG.risk.dailyLossPct}%)`;
      this._block(reason);
      return { ok: false, reason };
    }
    const ddPct = ((this.peak - bankroll) / this.peak) * 100;
    if (ddPct >= CONFIG.risk.maxDrawdownPct) {
      const reason = `drawdown máximo atingido (${ddPct.toFixed(2)}% >= ${CONFIG.risk.maxDrawdownPct}%)`;
      this._block(reason);
      return { ok: false, reason };
    }
    return { ok: true };
  }

  maxPositionUsd(bankroll) {
    return bankroll * (CONFIG.maxPositionPct / 100);
  }

  kill(reason) {
    this.killed = true;
    this.killReason = reason;
  }

  reset() {
    this.killed = false;
    this.killReason = null;
    this.peak = this.currentBankroll ?? this.starting;
    this.dayStartBankroll = this.currentBankroll ?? this.starting;
  }

  _block(reason) {
    this.blocks.push({ reason, at: new Date().toISOString() });
  }

  status(bankroll) {
    const ddPct = ((this.peak - bankroll) / this.peak) * 100;
    return {
      killed: this.killed,
      killReason: this.killReason,
      peakUsdt: +this.peak.toFixed(2),
      drawdownPct: +ddPct.toFixed(2),
      dailyLossLimitPct: CONFIG.risk.dailyLossPct,
      maxDrawdownPct: CONFIG.risk.maxDrawdownPct,
      maxPositionPct: CONFIG.maxPositionPct,
    };
  }
}
