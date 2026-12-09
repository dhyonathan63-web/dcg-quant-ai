# Ω Ômega — a paciente

Rival oficial do DCG Quant AI no duelo da sala de comparação.
Criada pelo Muse a pedido de Dhyonathan, só para o PC, só papel
(Binance Testnet), nunca dinheiro real.

## Personalidade

A Ômega é **a paciente**. Enquanto o DCG Quant AI persegue tendência e o
Beta segue tendência com EMA, a Ômega faz o contrário: ela espera.
Ela fica em dinheiro a maior parte do tempo, olhando o preço esticar
demais da média, e só ataca quando o elástico está no limite — para
operar o retorno à média. Ela não corre atrás do preço; ela deixa o
preço vir até ela.

- **Contrária e seletiva:** poucas operações, só em extremos.
- **Disciplinada:** nunca opera contra o macro de 4h, nunca sem volume,
  nunca sem stop. Quando o Q-learning diz que um tipo de entrada está
  perdendo, ela aperta o critério sozinha.
- **Paciente:** se não há extremo, ela não opera. Ficar fora também é
  uma decisão — e o log registra cada não-entrada com o motivo.

Frase dela: *"O preço sempre volta para a média. Eu espero ele voltar."*

## Estratégia — reversão à média (o gancho)

Pares: ETHUSDT, SOLUSDT, BNBUSDT. Velas de 15m. Banca simulada US$ 1.000.

**Entrada — o gancho (modo `hook`):**
1. O fechamento da vela anterior tocou ou passou da banda de Bollinger
   (20, 2σ) — o preço esticou demais.
2. O fechamento atual voltou PARA DENTRO da banda — a reversão começou.
3. RSI(14) em extremo: compra com RSI ≤ 26, venda com RSI ≥ 70
   (os limiares começam em 30/70 e o Q-learning ajusta entre 25–35 e 65–75).
4. Volume do candle ≥ 1,1x a média de 20.
5. Macro 4h a favor: compra só com fechamento acima da EMA200 de 4h,
   venda só com fechamento abaixo.

**Saída — o que vier primeiro:**
- Alvo: banda do meio (a média) ou 1,5x ATR.
- Stop: 1,0x ATR além da entrada.
- RSI volta a 50 (o fôlego acabou).
- 12 velas (3h) sem reverter: sai para não ficar presa na tendência.

**Tamanho:** 25% da banca por operação (teto 35%, igual ao DCG Quant AI).
**Taxas:** 0,05% por lado (0,10% ida e volta).

## Como ela aprende — Q-learning tabular

Cada decisão de entrar é um par (estado, ação):
- **Estado:** lado (compra/venda) + faixa de RSI (extremo/moderado) +
  profundidade além da banda (profundo/raso) + macro (alta/baixa) +
  volume (alto/normal).
- **Ações:** ENTRAR ou PULAR.
- **Recompensa:** o lucro/prejuízo líquido da operação fechada.
- **Atualização:** Q(s,a) += 0,15 × [r + 0,85 × max Q(s',·) − Q(s,a)].

A tabela também **veta** entradas: se Q(estado, ENTRAR) ≤ Q(estado, PULAR),
ela pula o sinal. Além disso, cada faixa de RSI acumula vitórias e
derrotas: faixa com menos de 40% de acerto (mínimo 8 operações) fica
mais exigente (limiar mais extremo); acima de 60%, pode afrouxar.
A tabela é salva em `data/qtable.json` e carregada ao iniciar.

Exemplo real do backtest: o limiar de compra foi de 30 para 26 porque
a faixa extrema de RSI estava perdendo (2 vitórias / 7 derrotas).

## Risco — igual ao DCG Quant AI (duelo justo)

- Perda diária de 5% da banca inicial: o dia acabou.
- Drawdown de 8% do pico: tudo parado até reset manual.
- Posição máxima de 35% por operação.
- Kill-switch: `POST /api/kill` trava tudo na hora.

## Veredito honesto do backtest (v1.0)

Período real: 11/07/2026 a 08/12/2026, 14.483 velas por par (Binance).
Taxas incluídas. Banca de US$ 1.000 por fase.

| Fase | Trades | Acerto | PF | Líquido |
|---|---|---|---|---|
| Treino 60% | 24 | 45,8% | 0,71 | −US$ 3,88 |
| Validação 20% | 7 | 42,9% | 0,67 | −US$ 1,49 |
| **Teste travado 20%** | **11** | **54,5%** | **2,01** | **+US$ 7,65** |
| **Walk-forward OOS** | **23** | **43,5%** | **0,74** | **−US$ 4,16** |

Buy & hold no período do teste travado: ETH −35,72%, SOL −32,85%,
BNB −35,81% — a Ômega perdeu muito menos do que segurar, mas...

**Conclusão: sem edge comprovado ainda.** O teste travado foi positivo
(+0,77%), mas o walk-forward fora-da-amostra ficou negativo (−0,42%,
PF 0,74). A entrada em gancho cortou ~80% do prejuízo da entrada no
toque (que perdia −US$ 20 a −23 no OOS), mas ainda não lucra de forma
consistente. A Ômega v1.0 entra na arena ao vivo **em observação**:
opera no papel, aprende com operações reais, e só será considerada
competitiva quando o placar ao vivo mostrar PF acima de 1,25 com
amostra de pelo menos 30 operações. Backtest não é resultado ao vivo.
