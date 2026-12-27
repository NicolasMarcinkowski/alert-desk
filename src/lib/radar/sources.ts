import { sourceUrl } from "@/lib/opportunities/news";
import type { Bar } from "@/lib/marketdata/bars";
import { fetchIntradayBars } from "@/lib/marketdata/intraday-bars";
import { saveIntradayBars } from "@/lib/marketdata/intraday-store";
import { clean, step, type Article } from "./patterns";

const MONTH_MS = 30 * 86400000;

// Série 5 min par symbole, gardée par globalThis (invariant 8). Premier fetch :
// un mois ; ensuite 5 jours fusionnés — plus de mois complet retéléchargé
// toutes les 5 min pour 20 titres. Seules les bougies TERMINÉES à l'instant
// du fetch sont conservées : une bougie en cours stockée passerait ensuite
// pour complète avec de fausses valeurs.
type Series = { bars: Map<number, Bar>; fetchedAt: number };
const globalRef = globalThis as unknown as {
  __alertDeskRadarSeries?: Map<string, Series>;
};
function series() {
  return (globalRef.__alertDeskRadarSeries ??= new Map());
}

export async function prices(symbol: string) {
  const now = Date.now();
  const cached = series().get(symbol);
  const fresh = await fetchIntradayBars(symbol, "5m", cached ? "5d" : "1mo");
  // Échec réseau/429 : on ne ré-évalue pas une série périmée comme si elle
  // était fraîche (le relevé daterait à tort de maintenant) — le cache reste.
  if (!fresh) throw Error("Source de cours indisponible");
  const bars = cached?.bars ?? new Map<number, Bar>();
  const completed = fresh.filter((b) => b.t + step <= now);
  for (const b of completed) bars.set(b.t, b);
  // Mémoire longue des backtests (table intraday_bars) — idempotent, et un
  // échec d'écriture ne doit jamais empêcher le scan.
  await saveIntradayBars(symbol, "5m", completed, "yahoo", now).catch((e) =>
    console.warn("[radar] persistance des bougies impossible", symbol, e instanceof Error ? e.message : e),
  );
  for (const t of bars.keys()) if (t < now - MONTH_MS) bars.delete(t);
  series().set(symbol, { bars, fetchedAt: now });
  const result = clean([...bars.values()], now);
  if (!result.length) throw Error("Historique vide");
  return result;
}

type ArticleWithSummary = Article & { summary?: string };

export async function headlines(symbol: string): Promise<ArticleWithSummary[] | null> {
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
    const items: ArticleWithSummary[] = [];
    for (const row of await res.json()) {
      const time = Number(row?.datetime) * 1000;
      const link = sourceUrl(row?.url);
      if (
        !(time <= now && time > now - 86400000) ||
        typeof row.headline !== "string" ||
        !link
      )
        continue;
      if (items.some((x) => x.headline === row.headline)) continue;
      items.push({
        time,
        headline: row.headline.slice(0, 220),
        ...(typeof row.summary === "string" ? { summary: row.summary.slice(0, 320) } : {}),
        url: link,
        source: String(row.source || "Finnhub").slice(0, 50),
      });
    }
    return items.sort((a, b) => b.time - a.time).slice(0, 3);
  } catch {
    return null;
  }
}
