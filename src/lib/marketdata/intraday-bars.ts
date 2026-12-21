/**
 * Bougies intraday (5 min par défaut) via le transport Yahoo partagé.
 * Parseur distinct de `parseChartBars` : celui-ci déduplique par jour UTC (un
 * glitch connu du journalier), ce qui écraserait toutes les bougies d'une
 * même séance ici. Chaque horodatage = une bougie.
 */

import type { Bar } from "./bars";
import { fetchYahooChart, type ChartInterval } from "./yahoo-chart";

export type IntradayInterval = Exclude<ChartInterval, "1d">;

/**
 * Parse PURE (exportée pour les tests) :
 *  - bougie sans clôture finie → sautée ;
 *  - o/h/l manquants remplacés par la clôture, volume manquant → 0 ;
 *  - aucune dédup : les filtres de validité (OHLC cohérent, séance régulière,
 *    bougie terminée) appartiennent au consommateur.
 */
export function parseIntradayBars(data: unknown): Bar[] | null {
  const result = (data as { chart?: { result?: unknown[] } })?.chart
    ?.result?.[0] as
    | {
        timestamp?: unknown;
        indicators?: { quote?: Array<Record<string, unknown[]>> };
      }
    | undefined;
  const ts: unknown = result?.timestamp;
  const quote = result?.indicators?.quote?.[0];
  if (!result || !Array.isArray(ts) || !quote) return null;

  const bars: Bar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const c = quote.close?.[i];
    if (c == null || !Number.isFinite(Number(c))) continue;
    const close = Number(c);
    bars.push({
      t: Number(ts[i]) * 1000,
      o: Number(quote.open?.[i] ?? close),
      h: Number(quote.high?.[i] ?? close),
      l: Number(quote.low?.[i] ?? close),
      c: close,
      v: Number(quote.volume?.[i] ?? 0),
    });
  }
  return bars.length > 0 ? bars : null;
}

/** Séance régulière uniquement (pas de pré/post-marché). `null` si indisponible. */
export async function fetchIntradayBars(
  symbol: string,
  interval: IntradayInterval = "5m",
  range = "1mo"
): Promise<Bar[] | null> {
  const data = await fetchYahooChart(
    symbol,
    interval,
    range,
    "&includePrePost=false"
  );
  return data ? parseIntradayBars(data) : null;
}
