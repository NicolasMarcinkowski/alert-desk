/**
 * Transport PARTAGÉ vers l'endpoint chart Yahoo (non officiel, gratuit).
 * Tout appel chart de l'app passe ici : bougies journalières (`bars.ts`),
 * bougies intraday du radar (`intraday-bars.ts`).
 *
 *  - fallback query1 → query2 (Yahoo répartit la charge, l'un peut 429 quand
 *    l'autre répond) ;
 *  - un seul limiteur (20/min) pour que le radar ne puisse pas assécher les
 *    bougies des alertes, ni l'inverse ;
 *  - disjoncteur : après un 429 sur les deux hôtes, on coupe quelques minutes
 *    plutôt que d'aggraver le throttling IP (la chaîne d'options partage l'IP).
 *
 * Répond `null` plutôt que de jeter : sans données, la fonction appelante
 * reste dormante. Les parseurs restent séparés : la dédup par jour du
 * journalier écraserait les bougies intraday.
 */

import { RateLimiter } from "./rate-limiter";

const CHART_HOSTS = [
  "https://query1.finance.yahoo.com/v8/finance/chart",
  "https://query2.finance.yahoo.com/v8/finance/chart",
];
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const BREAKER_COOLDOWN_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 10_000;

// Singletons gardés par globalThis (invariant 8 : hot-reload dev).
const globalRef = globalThis as unknown as {
  __alertDeskYahooChart?: { limiter: RateLimiter; breakerUntil: number };
};
function state() {
  return (globalRef.__alertDeskYahooChart ??= {
    limiter: new RateLimiter(20, 60_000),
    breakerUntil: 0,
  });
}

export type ChartInterval = "1m" | "5m" | "15m" | "60m" | "1d";

/**
 * JSON brut de la réponse chart, ou `null` (4xx, disjoncteur ouvert, réseau).
 * `extra` = paramètres de requête additionnels déjà encodés (ex. `&includePrePost=false`).
 */
export async function fetchYahooChart(
  symbol: string,
  interval: ChartInterval,
  range: string,
  extra = ""
): Promise<unknown | null> {
  const s = state();
  if (Date.now() < s.breakerUntil) return null;
  await s.limiter.acquire();
  const path = `/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}${extra}`;
  let rateLimited = false;
  try {
    for (const host of CHART_HOSTS) {
      const res = await fetch(`${host}${path}`, {
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.ok) return await res.json();
      if (res.status === 429) {
        rateLimited = true;
        continue;
      }
      // 5xx → on tente l'autre hôte ; autre 4xx (symbole inconnu…) → abandon.
      if (res.status < 500) return null;
    }
  } catch {
    return null;
  }
  if (rateLimited) s.breakerUntil = Date.now() + BREAKER_COOLDOWN_MS;
  return null;
}
