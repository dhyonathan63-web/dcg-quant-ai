# Piloto local de pesquisa: DCG × Kronos-mini
Não executa ordens e não depende de chaves ou conta. Sem alterações no worker implantado.

## Reproduzir
1. Capture as velas públicas da [Kraken](https://docs.kraken.com/api-reference/market-data/get-ohlc-data), XBTUSD, 15 minutos. Salve a resposta em `kraken.json`. O endpoint é móvel; salve o arquivo para reproduzir o mesmo recorte. O replay descarta a última vela, que ainda está aberta.
2. `node research/dcg-replay.mjs kraken.json > pilot.json`
3. Use o checkout do [Kronos](https://github.com/shiyu-coder/Kronos) fixado em `67b630e67f6a18c9e9be918d9b4337c960db1e9a`, com dependências oficiais. Baixe apenas config.json e model.safetensors de [Kronos-mini](https://huggingface.co/NeoQuasar/Kronos-mini/tree/f4e68697d9d5aed55cef5c96aabc3376bcad9f81) e do [tokenizador](https://huggingface.co/NeoQuasar/Kronos-Tokenizer-2k/tree/26966d0035065a0cae0ebad7af8ece35bc1fb51c).
4. `python research/kronos-pilot.py pilot.json /path/kronos /path/model /path/tokenizer` (CPU, semente 94, cinco amostras por previsão).

## Rodada de 11/12/2026
116 janelas não sobrepostas, 15 min, 4 velas por decisão, horizontes de 06/12 21:15 a 11/12 17:00 UTC. Dados até a vela fechada para sinais; entrada à abertura seguinte e saída no quarto fechamento. A abertura seguinte é uma aproximação de preenchimento e pode não estar disponível com latência real. Custos fixos idênticos aos do simulador (5 bps de taxa e 3 bps de desvio por lado, não são taxas confirmadas na Kraken). Compras hipotéticas com o mesmo montante relativo, sem alavancagem. Nenhum limiar foi otimizado neste recorte.

| Modelo | Classificações certas | Operações positivas/total | Saldo composto | Queda máxima |
|---|---:|---:|---:|---:|
| DCG (modelo por vela) | 63/116 | 18/41 | −8,28% | 11,05% |
| Kronos-mini | 62/116 | 12/30 | −9,63% | 12,73% |
| Sempre prever sem ganho / ficar fora | 68/116 | Sem ordens | 0% | 0% |

É um piloto retrospectivo de uma semana incompleta, não uma comparação da estratégia completa do worker, nem uma avaliação na Binance. Não é evidência de lucratividade futura. Acurácia do sinal e percentual de operações vencedoras são medidas diferentes. Kronos não foi promovido nem ativado no serviço.
