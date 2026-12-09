# DCG Quant AI

Nova IA de day trade de Dhyonathan Castro Gouveia, criada a partir do projeto original e evoluída com foco em validação honesta, proteção operacional e paridade entre backtest e execução.

## Segurança

- Paper/Testnet é o modo recomendado.
- O bridge atual usa endpoints Spot da Binance.
- Short real não é suportado nesta versão e entradas vendidas são bloqueadas quando a corretora está conectada.
- Não coloque chaves em arquivos versionados. Use `.env` local e uma chave sem permissão de saque.

## Comandos

```bash
npm install
npm run build
npm run lint
npm test
```

O servidor de corretora continua sendo executado separadamente com `node server.js`.

## Critério de validação

O teste travado é apenas relatório e não participa da promoção genética. Antes de considerar qualquer estratégia, confira resultado fora da amostra, Profit Factor, expectativa por operação, drawdown, custos e quantidade suficiente de trades.

## Próximas etapas

1. Criar um motor único de execução para live e backtest.
2. Calibrar a confiança com resultados fora da amostra.
3. Adicionar slippage, spread, latência e regras de execução da Binance.
4. Autenticar as rotas de sincronização de risco e posição.
5. Disponibilizar dataset histórico reproduzível para o backtest da Ômega.
