import { useEffect, useMemo, useState } from 'react';
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { createInitialBrain } from './engine/rlAgent.js';
import { simulateSlice } from './engine/trainer.js';
import { fetchHistoricalCandles } from './engine/marketFeed.js';

function demoCandles() {
  let price = 100;
  return Array.from({ length: 500 }, (_, time) => {
    const open = price;
    const trend = Math.floor(time / 85) % 2 === 0 ? 1 : -1;
    price *= 1 + trend * 0.002 + Math.sin(time * 0.73) * 0.008;
    return { time, timeLabel: String(time + 1), open, close: price,
      high: Math.max(open, price) * 1.001, low: Math.min(open, price) * 0.999,
      volume: time % 7 === 0 ? 2400 : 1000 };
  });
}

function runReplay(candles) {
  const steps = [];
  const split = Math.floor(candles.length * 0.7);
  const fresh = createInitialBrain();
  const config = (offset, phase) => ({
    onStep(index, decision, brain, balance, trade) {
      steps[index + offset] = { phase, decision, learned: brain.totalTrades, balance, trade };
    },
  });
  const trained = simulateSlice(fresh, candles.slice(0, split), config(0, 'Treino'));
  const offset = split - 35;
  const evaluation = candles.slice(offset);
  const learned = simulateSlice(trained.brain, evaluation, config(offset, 'Teste congelado'), false);
  const baseline = simulateSlice(fresh, evaluation, {}, false);
  return { steps, learned: learned.metrics, baseline: baseline.metrics };
}

const button = 'rounded-xl border border-slate-700 bg-slate-900 px-4 py-2 hover:border-teal-400 disabled:opacity-40';
const money = (value) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD' }).format(value);

export default function Replay() {
  const [candles, setCandles] = useState(demoCandles);
  const [source, setSource] = useState('Demonstração sintética');
  const [cursor, setCursor] = useState(35);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(10);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const replay = useMemo(() => runReplay(candles), [candles]);
  const end = cursor === candles.length - 1;
  const step = replay.steps[cursor];

  useEffect(() => {
    if (!playing || end) return;
    const timer = setInterval(() => setCursor((i) => Math.min(i + 1, candles.length - 1)), 1000 / speed);
    return () => clearInterval(timer);
  }, [playing, end, speed, candles.length]);

  function load(data, label) {
    setPlaying(false);
    setCursor(35);
    setCandles(data);
    setSource(label);
    setError('');
  }

  async function loadBinance() {
    setLoading(true);
    setPlaying(false);
    setError('');
    try {
      const data = await fetchHistoricalCandles('BTCUSDT', '15m', 501);
      const closed = data.filter((c) => c.time + 900_000 <= Date.now()).slice(-500);
      if (closed.length < 500) throw new Error('Histórico incompleto');
      load(closed, 'Binance · BTC/USDT · 15 min');
    } catch (e) {
      setError(`Falha ao carregar a Binance. ${e.message}`);
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-[#080e16] text-slate-100 px-5 py-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div><p className="font-mono text-sm text-teal-300">DCG QUANT AI</p><h1 className="text-4xl font-semibold">Laboratório de replay</h1></div>
          <a href="?mercado" className={button}>Abrir painel de mercado</a>
        </header>
        <section className="rounded-3xl border border-slate-800 bg-[#101b29] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="text-lg font-semibold">{source}</h2><p className="font-mono text-sm text-slate-400">Vela {cursor + 1}/{candles.length} · {step?.phase}</p></div>
            <div className="flex flex-wrap gap-2">
              <button className={button} disabled={loading} onClick={() => load(demoCandles(), 'Demonstração sintética')}>Demo offline</button>
              <button className={button} disabled={loading} onClick={loadBinance}>{loading ? 'Carregando…' : 'Histórico Binance'}</button>
            </div>
          </div>
          {error && <p role="alert" className="text-rose-300">{error}</p>}
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={candles.slice(0, cursor + 1)}>
                <XAxis dataKey="timeLabel" minTickGap={32} stroke="#94a3b8" />
                <YAxis domain={['auto', 'auto']} stroke="#94a3b8" width={75} />
                <Tooltip contentStyle={{ background: '#101b29', borderColor: '#334155' }} />
                <Line type="linear" dataKey="close" name="Fechamento" stroke="#5eead4" strokeWidth={2} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button className="rounded-xl bg-teal-300 px-4 py-2 font-semibold text-slate-950" onClick={() => {
              if (end) { setCursor(35); setPlaying(true); }
              else setPlaying(!playing);
            }}>{end ? 'Reproduzir de novo' : playing ? 'Pausar' : 'Reproduzir'}</button>
            <button className={button} disabled={end} onClick={() => { setPlaying(false); setCursor(cursor + 1); }}>Avançar uma vela</button>
            <label className="flex items-center gap-2">Velocidade
              <select className={button} value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
                {[1, 10, 30, 60].map((rate) => <option key={rate} value={rate}>{rate} velas/s</option>)}
              </select>
            </label>
          </div>
        </section>
        <section className="grid gap-4 md:grid-cols-3">
          {[
            ['Decisão', step?.decision || 'Aquecimento'],
            ['Operações aprendidas', step?.learned ?? 0],
            ['Saldo simulado', money(step?.balance ?? 1000)],
          ].map(([label, value]) => <div key={label} className="rounded-2xl border border-slate-800 p-4"><h2 className="text-sm text-slate-400">{label}</h2><p className="mt-2 font-mono text-teal-200">{value}</p></div>)}
        </section>
        <section className="rounded-2xl border border-slate-800 p-4">
          <h2 className="font-semibold">Últimas operações encerradas</h2>
          {replay.steps.slice(0, cursor + 1).filter((entry) => entry.trade).slice(-5).reverse().map((entry) =>
            <p key={entry.trade.id} className="mt-2 text-sm text-slate-300">{entry.trade.time} · {entry.phase} · {entry.trade.side} · {entry.trade.exitReason} · {money(entry.trade.pnlUsd)}{entry.phase === 'Treino' && ' · memória atualizada'}</p>)}
        </section>
        {end && <section className="rounded-2xl border border-slate-800 p-4 overflow-x-auto">
          <h2 className="font-semibold">Comparação nos mesmos 30% finais</h2>
          <table className="mt-3 w-full text-left text-sm">
            <thead><tr><th>Memória</th><th>Operações</th><th>Acerto</th><th>Saldo final</th><th>Queda máxima</th></tr></thead>
            <tbody>{[['Treinada', replay.learned], ['Inicial', replay.baseline]].map(([label, metrics]) =>
              <tr key={label}><td>{label}</td><td>{metrics.tradesCount}</td><td>{metrics.tradesCount ? `${metrics.winRate}%` : '—'}</td><td>{money(metrics.finalBalance)}</td><td>{metrics.maxDrawdownPct}%</td></tr>)}</tbody>
          </table>
        </section>}
      </div>
    </main>
  );
}
