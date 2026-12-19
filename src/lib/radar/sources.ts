import { clean, type Article } from "./patterns";

export async function prices(symbol: string) {
  const response = await fetch(
    `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=5m&range=1mo&includePrePost=false`,
    {
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!response.ok) throw Error("Source de cours indisponible");
  const result = (await response.json()).chart.result[0];
  const q = result.indicators.quote[0];
  const bars = clean(
    result.timestamp.map((t: number, i: number) => ({
      t: t * 1000,
      o: q.open[i],
      h: q.high[i],
      l: q.low[i],
      c: q.close[i],
      v: q.volume[i],
    })),
    Date.now(),
  );
  if (!bars.length) throw Error("Historique vide");
  return bars;
}

export async function headlines(symbol: string): Promise<Article[] | null> {
  const key = process.env.FINNHUB_API_KEY;
  if (!key) return null;
  const now = Date.now();
  const date = (n: number) => new Date(n).toISOString().slice(0, 10);
  try {
    const url = new URL("https://finnhub.io/api/v1/company-news");
    url.search = new URLSearchParams({
      symbol,
      from: date(now - 86400000),
      to: date(now),
    }).toString();
    const res = await fetch(url, {
      headers: { "X-Finnhub-Token": key },
      cache: "no-store",
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return null;
    const items: Article[] = [];
    for (const row of await res.json()) {
      const time = Number(row.datetime) * 1000;
      if (
        !(time <= now && time > now - 86400000) ||
        typeof row.headline !== "string" ||
        typeof row.url !== "string" ||
        !/^https:\/\//i.test(row.url)
      )
        continue;
      if (items.some((x) => x.headline === row.headline)) continue;
      items.push({
        time,
        headline: row.headline.slice(0, 220),
        url: row.url,
        source: String(row.source || "Finnhub").slice(0, 50),
      });
    }
    return items.sort((a, b) => b.time - a.time).slice(0, 3);
  } catch {
    return null;
  }
}
