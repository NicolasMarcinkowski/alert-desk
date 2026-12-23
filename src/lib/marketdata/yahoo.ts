/**
 * Yahoo Finance (endpoint chart v8, non officiel, sans clé) — fallback
 * différé (~15 min) : options via symbole OCC compact, et actions que
 * Finnhub ne couvre pas (pas de clé configurée, places non-US).
 *
 * Non officiel = peut casser : le provider répond null plutôt que de jeter,
 * l'UI affiche alors le dernier mark EOD.
 */

import type { MarketDataProvider, Quote, SymbolRef } from "./types";
import { cacheKey } from "./types";
import { fetchYahooChart } from "./yahoo-chart";

/**
 * Le transport partagé (`yahoo-chart.ts`) porte l'identité, le budget commun,
 * le disjoncteur 429 et le fallback query1 → query2 : les cotations y passent
 * en priorité HAUTE, devant les bougies et le radar.
 */
export class YahooProvider implements MarketDataProvider {
  readonly name = "yahoo";

  supports(ref: SymbolRef): boolean {
    if (ref.kind === "OPT") return Boolean(ref.occSymbol);
    return true; // fallback actions (différé)
  }

  async getQuote(ref: SymbolRef): Promise<Quote | null> {
    const yahooSymbol = ref.kind === "OPT" ? ref.occSymbol! : ref.symbol;
    try {
      const data = (await fetchYahooChart(
        yahooSymbol,
        "1d",
        "2d",
        "",
        "quote"
      )) as {
        chart?: { result?: Array<{ meta?: Record<string, unknown> }> };
      } | null;
      const meta = data?.chart?.result?.[0]?.meta;
      const last = Number(meta?.regularMarketPrice ?? 0);
      if (!meta || last === 0) return null;
      // previousClose = vraie clôture de la veille ; chartPreviousClose est
      // relatif au range (2d) → peut être à 2 séances et fausser le % du jour.
      const prevClose =
        Number(meta.previousClose ?? meta.chartPreviousClose ?? 0) || undefined;
      return {
        symbol: cacheKey(ref),
        last,
        prevClose,
        dayChangePct: prevClose
          ? ((last - prevClose) / prevClose) * 100
          : undefined,
        ts:
          meta.regularMarketTime != null
            ? Number(meta.regularMarketTime) * 1000
            : Date.now(),
        delayed: true,
        source: this.name,
      };
    } catch {
      return null;
    }
  }
}
