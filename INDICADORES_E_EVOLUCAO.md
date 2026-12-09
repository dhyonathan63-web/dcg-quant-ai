# Documentação de Indicadores, Limites e Rotina de Evolução — AlphaBot IA v5.1

## 1. Fórmulas e Limites dos Indicadores (`src/engine/indicators.js`)

| Indicador | Fórmula Exata | Intervalo / Limites | Interpretação e Casos Especiais |
| :--- | :--- | :--- | :--- |
| **EMA 9 / 21 / 50** | $EMA_t = P_t \cdot k + EMA_{t-1} \cdot (1-k)$, onde $k = \frac{2}{N+1}$ | Preço do ativo | Sinal normalizado: $\text{clamp}\left(\frac{EMA_9 - EMA_{21}}{EMA_{21}} \times 250,\; -1,\; +1\right)$. |
| **RSI (14)** | $RSI = 100 - \frac{100}{1 + \frac{\overline{Gain}_{14}}{\overline{Loss}_{14}}}$ | `0` a `100` | Zona neutra `[38..62]` = sinal `0` (evita brigar contra tendência). Abaixo de `38` = sobrevendido; acima de `62` = sobrecomprado. |
| **ADX (14)** | $+DI = 100 \cdot \frac{\sum +DM}{\sum TR}$, $-DI = 100 \cdot \frac{\sum -DM}{\sum TR}$, $DX = 100 \cdot \frac{\|+DI - -DI\|}{+DI + -DI}$ | `0` a `100` | **Por que aparece `0,0`?** Quando $+DI \approx -DI$ (força compradora e vendedora empatadas nas últimas 14 velas) ou quando $+DI + -DI = 0$ (velas totalmente paradas/laterais). Regime `TRENDING` se $ADX \ge 22$, senão `SIDEWAYS`. |
| **ATR (14) %** | $ATR\% = \frac{\overline{TR}_{14}}{\text{Preço}} \times 100$ | `0%` a `100%` | Mede volatilidade real. Define Stop Loss (`slAtrMult × ATR`, travado em `[0,35%..2,5%]`) e Take Profit (`tpAtrMult × ATR`, travado em `[0,55%..4,5%]`). |
| **Macro (1h ou 15m) em %** | $\text{clamp}\left(\frac{EMA_9(\text{macro}) - EMA_{21}(\text{macro})}{EMA_{21}(\text{macro})} \times 220,\; -1,\; +1\right) \times 100\%$ | `-100%` a `+100%` | Um valor de `+100%` significa que a EMA 9 do tempo gráfico maior está $\ge +0,45\%$ acima da EMA 21 (forte tendência macro de alta). `-27%` indica tendência macro moderada de baixa. |
| **Volume Relativo (`Vol`)** | $\frac{\max(V_{\text{atual}}, V_{\text{última fechada}})}{\overline{V}_{20\text{ anteriores}}}$ | `0.00x` a `∞` | Usa o maior entre a vela aberta e a última fechada para manter paridade 1:1 com o backtest (evitando `Vol: 0.25x` artificial no início da vela). |
| **Bollinger %B (20, 2σ)** | $\%B = \frac{P - BB_{\text{inf}}}{BB_{\text{sup}} - BB_{\text{inf}}}$ | `< 0` a `> 1` | `0.50` = média; `> 0.85` = rompimento superior; `< 0.15` = rompimento inferior. |
| **VWAP (60 velas)** | $\frac{\sum \frac{H+L+C}{3} \cdot V}{\sum V}$ | Preço do ativo | Preço médio ponderado por volume das últimas 60 velas. |
| **Book de Ofertas (% C)** | $\frac{\sum_{i=1}^{20} P_{\text{bid},i} Q_{\text{bid},i}}{\text{Total Bids + Asks}} \times 100\%$ | `0%` a `100%` | `> 55%` = pressão compradora no livro da Binance; `< 45%` = pressão vendedora. |
| **Filtro Pavio / S&R** | Pavio sup. = $\frac{H - \max(O,C)}{H-L}$; Resistência = $\max(H_{40})$; Suporte = $\min(L_{40})$ | `0%` a `100%` | Bloqueia entrada se pavio contra $> 45\%$ ou preço a menos de `0,20%` da barreira sem volume $\ge 1,5\times$. |

---

## 2. Rotina de Evolução Genética (`evolutionEngine.js`)

- **Frequência recomendada:** Manual ou semanal (nunca rodar sobre poucas horas de ruído).
- **Volume de dados:** `10.000` velas reais (`2.500 × 4 pares`: `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `BTCUSDT` em `15m`).
- **Divisão Estrita (Sem Vazamento):**
  - **60% Treino:** filtro inicial (`PF ≥ 1,15`, `≥ 25 trades`).
  - **20% Validação:** única fatia usada para escolher/promover um novo DNA (`fitness` maior + `PF ≥ 1,25` + `Drawdown < 10%` + `≥ 20 trades`).
  - **20% Teste Travado:** **nunca** usado para escolher ou salvar; avaliado uma única vez ao final apenas para relatório imparcial.
- **Histórico Permanente:** Toda execução (promovida ou não) é anexada em `data/evolution_history.jsonl` com o DNA completo e os 3 conjuntos de métricas.
