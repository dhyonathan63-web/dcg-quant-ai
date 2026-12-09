# Ômega — a paciente · README

IA rival de day trade para competir com o AlphaBot DayTrade IA.
Reversão à média (Bollinger + RSI) com Q-learning. **Só papel,
Binance Testnet. Nunca dinheiro real — não existe código de ordem
real neste projeto.**

## Rodar no PC

Pré-requisito: Node.js 18 ou mais (testado no Node 24).

```bash
cd omega-daytrade-ai
node server.js
# Ω Ômega v1.0.0 no ar: http://localhost:3100 — modo PAPER
```

Sem `npm install`: o projeto não tem dependências externas, só
módulos nativos do Node. O painel abre em http://localhost:3100.

Parar: `Ctrl+C`. O estado (banca, placar, tabela Q) é salvo em
`data/state.json` e `data/qtable.json`.

## Ligar na Binance Testnet

**Não precisa de chave de API para rodar no papel.** A Ômega lê
velas públicas da Binance e simula as operações em memória.

Se um dia quiser que ela coloque ordens de verdade na Testnet
(dinheiro de mentira da Binance), isso **não existe** nesta versão:
não há código de ordem assinada. É uma decisão de segurança — para
operar de verdade seria preciso criar esse código do zero, com
trava de Testnet e revisão. Por enquanto, papel.

Regras de chaves (para qualquer bot, inclusive o AlphaBot):
- Chave só de Testnet, criada em https://testnet.binance.vision
  (login com GitHub → Generate HMAC_SHA256 Key).
- Permissão só de trade (spot), **sem saque**.
- Nunca cole chave em arquivo que vai para o GitHub nem mande por chat.

## Endpoints (para a vigília alimentar a sala)

| Rota | O que devolve |
|---|---|
| `GET /` | painel simples |
| `GET /api/status` | modo, rodando, posições, banca, última decisão |
| `GET /api/scoreboard` | placar: acerto, trades, vitórias/derrotas, lucro líquido, banca (inicial + líquido) |
| `GET /api/trades` | operações fechadas |
| `GET /api/decisions` | log de decisões com o motivo de cada não-entrada |
| `GET /api/qtable` | tabela Q + limiares de RSI aprendidos |
| `POST /api/start` / `/api/stop` | liga / pausa |
| `POST /api/kill` / `/api/reset-kill` | kill-switch / destrava |

## Backtest (como reproduzir)

```bash
node scripts/download-candles.js  # baixa velas reais da Binance
npm run backtest                   # 60/20/20 + walk-forward, seed fixa
node scripts/grid-search.js        # grade de variantes (escolha por treino+validação)
```

Resultado oficial (v1.0, variante gancho TP 1,5 / SL 1,0 / 12 velas):
treino −US$ 3,88 · validação −US$ 1,49 · **teste travado +US$ 7,65
(PF 2,01)** · **walk-forward OOS −US$ 4,16 (PF 0,74)**.
Veredito: sem edge comprovado ainda — ver OMEGA.md.

## Arquivos

```
server.js                  servidor de papel + painel (porta 3100)
src/config.js              configuração + trava de modo PAPER
src/indicators.js          SMA, EMA, RSI, ATR, Bollinger, volume
src/qlearning.js           tabela Q + ajuste dos limiares de RSI
src/strategy.js            sinais de reversão (gancho) + saídas
src/risk.js                perda diária 5%, drawdown 8%, kill-switch
src/paperBroker.js         simulação, taxas, placar, log de decisões
src/binance.js             velas públicas (sem chave)
src/backtest.js            60/20/20 + walk-forward
scripts/download-candles.js
scripts/run-backtest.js
scripts/grid-search.js
data/                      velas, qtable.json, state.json, backtest-report.json
OMEGA.md                   personalidade, estratégia e veredito
FONTES.md                  fontes da pesquisa
MESSAGE-ANTIGRAVITY.txt    rascunho para instalar no projeto do PC
```
