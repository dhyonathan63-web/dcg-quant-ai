// Q-learning tabular da Ômega — o cérebro que aprende com a experiência.
//
// Ideia (padrão clássico de RL tabular, como no projeto open-source
// TradingAgentClassicRL — Q-Learning/SARSA sobre simulação de mercado):
// cada decisão de entrar é um par (estado, ação). O estado descreve o
// contexto do sinal; a ação é ENTRAR ou PULAR. Quando a operação fecha,
// a recompensa é o lucro/prejuízo líquido da operação e a tabela Q é
// atualizada: Q(s,a) += α [ r + γ · max Q(s',·) − Q(s,a) ].
//
// A tabela também VETA entradas: se Q(estado, ENTRAR) <= Q(estado, PULAR),
// a Ômega pula o sinal — é o mesmo mecanismo de veto da Q-table do DCG Quant AI.
//
// Além da tabela, os limiares de RSI são ajustados pela experiência:
// cada faixa de RSI acumula vitórias/derrotas; faixa que perde demais
// fica mais exigente (limiar mais extremo), faixa que ganha pode afrouxar.

import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from './config.js';

const Q_FILE = path.join(process.cwd(), 'data', 'qtable.json');

function bucketRsi(side, rsi, thLong, thShort) {
  if (side === 'LONG') {
    if (rsi <= 25) return 'extremo';
    if (rsi <= thLong) return 'moderado';
    return 'fraco';
  }
  if (rsi >= 75) return 'extremo';
  if (rsi >= thShort) return 'moderado';
  return 'fraco';
}

function bucketBb(side, close, upper, lower, atr) {
  if (side === 'LONG') {
    const beyond = (lower - close) / (atr || 1); // quanto além da banda, em ATRs
    return beyond > 0.5 ? 'profundo' : 'raso';
  }
  const beyond = (close - upper) / (atr || 1);
  return beyond > 0.5 ? 'profundo' : 'raso';
}

export class QLearner {
  constructor() {
    this.q = {}; // { estado: { enter: n, skip: n } }
    this.thresholds = { rsiLong: CONFIG.strategy.rsiLong, rsiShort: CONFIG.strategy.rsiShort };
    // Estatísticas por faixa de RSI, para ajustar os limiares.
    this.bucketStats = {}; // { 'LONG|extremo': { wins, losses }, ... }
    this.updates = 0;
    this.load();
  }

  stateKey(ctx) {
    const rsiB = bucketRsi(ctx.side, ctx.rsi, this.thresholds.rsiLong, this.thresholds.rsiShort);
    const bbB = bucketBb(ctx.side, ctx.close, ctx.upper, ctx.lower, ctx.atr);
    const volB = ctx.volRatio >= 1.5 ? 'alto' : 'normal';
    return `${ctx.side}|${rsiB}|${bbB}|${ctx.macro}|${volB}`;
  }

  qValues(state) {
    if (!this.q[state]) {
      // Otimismo inicial: estados novos merecem ser testados uma vez.
      this.q[state] = { enter: CONFIG.q.initialOptimism, skip: 0 };
    }
    return this.q[state];
  }

  // Decide ENTRAR ou PULAR. `training=true` usa epsilon de treino.
  decide(ctx, training = false) {
    const state = this.stateKey(ctx);
    const q = this.qValues(state);
    const eps = training ? CONFIG.q.epsilonTrain : CONFIG.q.epsilonLive;
    if (Math.random() < eps) {
      return { action: Math.random() < 0.5 ? 'enter' : 'skip', state, qEnter: q.enter, qSkip: q.skip, explored: true };
    }
    const action = q.enter > q.skip ? 'enter' : 'skip';
    return { action, state, qEnter: q.enter, qSkip: q.skip, explored: false };
  }

  // Atualiza a tabela quando uma operação fecha.
  // reward = lucro líquido da operação / valor aplicado (fração, ex.: +0,02).
  learn(state, reward, nextState) {
    const q = this.qValues(state);
    const qNext = nextState ? this.qValues(nextState) : { enter: 0, skip: 0 };
    const target = reward + CONFIG.q.gamma * Math.max(qNext.enter, qNext.skip);
    q.enter += CONFIG.q.alpha * (target - q.enter);
    this.updates++;
  }

  // Registra o resultado numa faixa de RSI e ajusta o limiar se houver
  // amostra suficiente (>= 8 operações na faixa).
  recordBucket(side, rsi, won) {
    const key = `${side}|${rsi <= 25 || rsi >= 75 ? 'extremo' : 'moderado'}`;
    const st = (this.bucketStats[key] ||= { wins: 0, losses: 0 });
    if (won) st.wins++;
    else st.losses++;
    const total = st.wins + st.losses;
    if (total < 8) return null;
    const winRate = st.wins / total;
    const s = CONFIG.strategy;
    if (side === 'LONG') {
      if (winRate < 0.4 && this.thresholds.rsiLong - 2 >= s.rsiLongMin) {
        this.thresholds.rsiLong -= 2; // faixa ruim: fica mais exigente
        return { key, winRate, change: 'rsiLong -> ' + this.thresholds.rsiLong };
      }
      if (winRate > 0.6 && this.thresholds.rsiLong < s.rsiLongMax) {
        this.thresholds.rsiLong += 1;
        return { key, winRate, change: 'rsiLong -> ' + this.thresholds.rsiLong };
      }
    } else {
      if (winRate < 0.4 && this.thresholds.rsiShort + 2 <= s.rsiShortMax) {
        this.thresholds.rsiShort += 2;
        return { key, winRate, change: 'rsiShort -> ' + this.thresholds.rsiShort };
      }
      if (winRate > 0.6 && this.thresholds.rsiShort > s.rsiShortMin) {
        this.thresholds.rsiShort -= 1;
        return { key, winRate, change: 'rsiShort -> ' + this.thresholds.rsiShort };
      }
    }
    return null;
  }

  snapshot() {
    return {
      thresholds: { ...this.thresholds },
      updates: this.updates,
      states: Object.keys(this.q).length,
      bucketStats: this.bucketStats,
      topStates: Object.entries(this.q)
        .map(([state, v]) => ({ state, enter: +v.enter.toFixed(4), skip: +v.skip.toFixed(4) }))
        .sort((a, b) => b.enter - a.enter)
        .slice(0, 10),
    };
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(Q_FILE), { recursive: true });
      fs.writeFileSync(Q_FILE, JSON.stringify({
        q: this.q, thresholds: this.thresholds, bucketStats: this.bucketStats, updates: this.updates,
      }, null, 2));
    } catch { /* arquivo é cache de aprendizado; falhar não pode parar o bot */ }
  }

  load() {
    try {
      if (!fs.existsSync(Q_FILE)) return;
      const d = JSON.parse(fs.readFileSync(Q_FILE, 'utf8'));
      this.q = d.q || {};
      this.thresholds = d.thresholds || this.thresholds;
      this.bucketStats = d.bucketStats || {};
      this.updates = d.updates || 0;
    } catch { /* começa do zero se o arquivo estiver corrompido */ }
  }
}
