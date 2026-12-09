# Fontes da pesquisa — Ômega

O que foi usado para desenhar a Ômega, com as lições tiradas de cada fonte.

## 1. Reversão à média com Bollinger + RSI (backtests reais)

- **Hyperfolio — "Hyperliquid Mean Reversion Strategy: RSI & Bollinger Backtest"**
  https://www.hyperfolio.fun/en/blog/hyperliquid-mean-reversion-strategy-guide
  24 backtests de 1 ano (BTC, ETH, SOL, HYPE, velas de 4h, taxas incluídas).
  Lições: acerto alto (54–81%) mas 20 dos 24 testes terminaram no negativo;
  Bollinger (20, 2) long/short foi a regra mais consistente (+21,9% em SOL,
  +1,4% em ETH num ano em que segurar perdeu 48% e 42%). RSI(14) long/short
  perdeu em tudo. **Por isso a Ômega usa Bollinger como base e RSI como
  filtro, e não o contrário — e por isso o backtest dela precisa de PF,
  não só de acerto.**
- **Canomi — "Mean Reversion Techniques Compared for S&P 500 and Nasdaq"**
  https://www.canomi.com/mean-reversion-comparison.html
  Reversão de Bollinger tem acerto ~65–70% mas sofre em tendência forte
  (o preço "anda na banda"); sair após 5 dias sem reversão e combinar
  com um segundo indicador melhora. **Daqui vieram o limite de tempo
  (12 velas) e o filtro macro 4h.**
- **TradingStrategies.work — "Bollinger Bands + RSI Strategy — Backtest"**
  https://tradingstrategies.work/strategies/bb-rsi
  Entrada exige banda + RSI juntos; comunidade em BTC diário: acerto 61%,
  CAGR −2,7%, drawdown −53% em 1.585 backtests. **Confirma: BB+RSI sem
  filtro de tendência e sem stop não lucra sozinho.**
- **Rexius Finance (YouTube) — Bollinger + RSI em 191 ações americanas**
  https://www.youtube.com/watch?v=2HTri-JZltQ
  O combinado BB+RSI fez 57% de acerto no ativo típico, mas o que mais
  importou foi a SAÍDA (vender na volta à média), não a entrada.

## 2. Q-learning / aprendizado por reforço em trading

- **twisted1g/TradingAgentClassicRL (GitHub/DeepWiki)**
  https://deepwiki.com/twisted1g/TradingAgentClassicRL
  Q-Learning, SARSA e Monte Carlo tabulares para cripto em simulador,
  com tabela Q em `defaultdict` e ambiente de trading próprio.
  **Modelo direto da tabela Q da Ômega (estado → entrar/pular).**
- **pskrunner14/trading-bot (GitHub, DQN)**
  https://github.com/pskrunner14/trading-bot
  Deep Q-Learning com buy/sell/hold a partir de janelas de preço;
  treino em dados históricos e avaliação em período separado.
- **RohanSreelesh/Reinforcement-learning-based-trading-bot (GitHub)**
  https://@github.com/RohanSreelesh/Reinforcement-learning-based-trading-bot
  Q-Learning com aproximação linear, SARSA, PPO e DQN (Gymnasium).
- **ahmedonour/binance_trading_bot-V1.2 (GitHub)**
  https://github.com/ahmedonour/binance_trading_bot-v1.2
  Bot de Binance com Dueling DQN + LSTM, Testnet por padrão.
  **Referência de segurança: Testnet como padrão.**

## 3. Bots open-source com Testnet em primeiro lugar

- **PopovAndrii/spot-trading-bot**
  https://github.com/popovandrii/spot-trading-bot/blob/HEAD/DOCKERHUB.md
  Testnet por padrão; modo real sem chaves reais cai de volta para a
  Testnet sozinho ("não dá para operar com dinheiro real por acidente").
  Chaves sem permissão de saque. **Padrão de segurança copiado pela Ômega
  (que vai além: nem tem código de ordem real).**
- **synkfr/Signal-Engine-Futures** — https://github.com/synkfr/Signal-Engine-Futures
  Ordens de demonstração na Testnet com travas explícitas.
- **zzzizo/HFT-bot-mainscript** — https://github.com/zzzizo/HFT-bot-mainscript
  "Testnet-first for safe development".

## 4. Validação honesta (o que a Ômega cobra do DCG Quant AI)

- **QuantIDE — "Walk-Forward Validation for Systematic Strategies"**
  https://www.quantide.io/guides/walk-forward-validation-systematic-strategies
  Ajusta numa janela, testa na próxima que nunca viu, rola para frente;
  julga só nas janelas fora-da-amostra.
- **dhawal.org — "Statistical Validation: Avoiding the Curve-Fit Trap"**
  https://dhawal.org/research/futures-ta/chapters/ch16-validation
  Walk-forward é o mínimo; robustez de parâmetro e correção para
  testes múltiplos (probabilidade de overfitting de Bailey et al.).
- **marketmaker.cc — "Walk-Forward Optimization: The Only Honest Strategy Test"**
  https://www.marketmaker.cc/blog/walk-forward-optimization/
  Um único split treino/teste é uma estimativa de um ponto só.
- **mql5.com — "Walk-Forward Testing: Avoiding Over-Optimized Strategies"**
  https://www.mql5.com/en/blogs/post/772184
  Proporção 4:1 (treino:teste) como ponto de partida.
