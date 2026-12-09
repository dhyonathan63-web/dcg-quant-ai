# DCG Quant AI na OKX Demo

Use um serviço separado para manter o painel público da simulação disponível. Monte um volume persistente em `/app/data` e mantenha apenas uma réplica do serviço demo.

Cadastre as variáveis diretamente no serviço:

- `DCG_BROKER=OKX_DEMO`
- `DCG_OKX_DEMO_KEY`
- `DCG_OKX_DEMO_SECRET`
- `DCG_OKX_DEMO_PASSPHRASE`
- `DCG_TESTNET_ORDER_USDT` com o valor de cada compra de teste (até 100 USDT).

Use chaves da área Demo Trading da OKX com permissão de negociação na conta demo. O adaptador sempre envia o cabeçalho de simulação e usa ordens Spot BTC-USDT sem alavancagem. O processo autentica uma consulta de saldo antes de analisar as velas. Confira os logs do serviço para acompanhar as decisões.

Se uma execução ficar sem confirmação, o robô grava o identificador da ordem e para. Confira o estado da ordem e faça a reconciliação antes de retomar o serviço. A memória e o histórico da conta demo ficam em `data/okx-demo-worker`.
