# AlphaBot DayTrade IA V2 — endurecimento inicial

Esta versão foi criada a partir do repositório original e mantém o projeto original separado.

## Alterações aplicadas

- Bloqueio de alta volatilidade usando `atrRatio` no sinal ao vivo e no motor de evolução.
- Backtest de treino e evolução usando máxima/mínima da vela, com regra conservadora quando stop e alvo aparecem na mesma vela.
- Teste travado removido da decisão de promoção do DNA; ele agora é relatório independente.
- Entradas intrabar foram removidas do fluxo normal para manter paridade com o backtest.
- Bridge Spot não finge abrir operações short; vendas de entrada são bloqueadas.
- Posição local é cancelada quando a ordem da corretora falha ou não é confirmada.
- Gate externo da IA passou a bloquear a operação quando está indisponível ou retorna resposta inválida.
- Chamada de limite de risco inexistente da rota da Ômega foi substituída pelo controle real do servidor.
- Adicionados testes automatizados mínimos para regime, volatilidade e setup.

## Limitações ainda pendentes

- O bridge atual continua sendo Spot e não suporta short real.
- A confiança exibida ainda é um score heurístico; precisa de calibração estatística.
- O estado de risco e posição ainda precisa de autenticação de servidor antes de qualquer uso real.
- Dados históricos da Ômega continuam fora do Git por serem ignorados pelo `.gitignore`; o backtest precisa de um dataset reproduzível.

Modo recomendado: Paper/Testnet somente.
