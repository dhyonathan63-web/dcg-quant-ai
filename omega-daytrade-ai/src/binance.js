// Cliente de dados da Binance — SOMENTE dados públicos, sem chaves.
//
// Usa o espelho público data-api.binance.vision (o api.binance.com é
// geo-bloqueado em alguns ambientes). Nenhuma chamada aqui precisa de
// chave de API: velas são dados públicos. A Ômega é papel: ela lê o
// mercado e simula; nunca assina nem envia ordem.

const PUBLIC_BASE = 'https://data-api.binance.vision';

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'omega-daytrade-ai/1.0' } });
  if (!res.ok) throw new Error(`Binance ${res.status} em ${url}`);
  return res.json();
}

// Últimas `limit` velas fechadas (ou em formação) de um par.
export async function fetchKlines(symbol, interval, limit = 300) {
  const data = await getJson(
    `${PUBLIC_BASE}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
  );
  return data.map(normalizeKline);
}

// Todas as velas entre startTime e endTime (pagina de 1000 em 1000).
export async function fetchKlinesRange(symbol, interval, startTime, endTime) {
  const out = [];
  let start = startTime;
  while (start < endTime) {
    const data = await getJson(
      `${PUBLIC_BASE}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=1000&startTime=${start}&endTime=${endTime}`,
    );
    if (!data.length) break;
    for (const k of data) out.push(normalizeKline(k));
    const lastClose = data[data.length - 1][6];
    if (lastClose <= start) break;
    start = lastClose + 1;
    if (data.length < 1000) break;
  }
  return out;
}

export function normalizeKline(k) {
  return {
    t: k[0], // abertura (ms)
    o: +k[1],
    h: +k[2],
    l: +k[3],
    c: +k[4],
    v: +k[5],
    closeT: k[6],
  };
}
