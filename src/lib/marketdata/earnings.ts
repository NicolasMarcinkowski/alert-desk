/**
 * Calendrier d'earnings — Finnhub /calendar/earnings (clé FINNHUB_API_KEY).
 *
 * Contrat FAIL-CLOSED : `known: false` (pas de clé, échec réseau, réponse
 * invalide) signifie « date inconnue » et doit BLOQUER tout signal sur une
 * single name côté appelant — jamais être traité comme « pas d'earnings ».
 * `known: true, date: null` = l'API a répondu et rien n'est programmé sur
 * l'horizon (cas normal des ETF type SPY/QQQ).
 *
 * Cache mémoire par symbole (globalThis, un conteneur en prod) : succès 12 h,
 * échec 10 min — les dates bougent rarement, l'API ne doit pas être martelée.
 */

import { RateLimiter } from "./rate-limiter";

const REST_BASE = "https://finnhub.io/api/v1";
/** Horizon interrogé : couvre largement les filtres « 10 séances » (+ marge). */
export const HORIZON_DAYS = 45;
const OK_TTL_MS = 12 * 60 * 60 * 1000;
const FAIL_TTL_MS = 10 * 60 * 1000;

// Instance dédiée : les appels earnings sont rares et cachés, ne pas assécher
// les slots du provider de quotes (60 req/min partagées côté Finnhub).
const limiter = new RateLimiter(10, 60_000);

export interface EarningsInfo {
  /** false = donnée indisponible (fail-closed : bloquer le signal). */
  known: boolean;
  /** Prochaine date d'earnings `yyyy-mm-dd` dans l'horizon, null si aucune. */
  date: string | null;
}

interface EarningsCacheEntry extends EarningsInfo {
  at: number;
}

interface EarningsCacheState {
  bySymbol: Map<string, EarningsCacheEntry>;
}

const globalRef = globalThis as unknown as {
  __alertDeskEarningsCache?: EarningsCacheState;
};

function state(): EarningsCacheState {
  if (!globalRef.__alertDeskEarningsCache) {
    globalRef.__alertDeskEarningsCache = { bySymbol: new Map() };
  }
  return globalRef.__alertDeskEarningsCache;
}

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Prochaine date d'earnings du symbole sur les ~45 prochains jours. */
export async function getNextEarnings(symbol: string): Promise<EarningsInfo> {
  const cached = state().bySymbol.get(symbol);
  if (cached) {
    const ttl = cached.known ? OK_TTL_MS : FAIL_TTL_MS;
    if (Date.now() - cached.at < ttl) {
      return { known: cached.known, date: cached.date };
    }
  }

  const result = await fetchNextEarnings(symbol);
  state().bySymbol.set(symbol, { ...result, at: Date.now() });
  return result;
}

async function fetchNextEarnings(symbol: string): Promise<EarningsInfo> {
  const apiKey = process.env.FINNHUB_API_KEY;
  if (!apiKey) return { known: false, date: null };

  await limiter.acquire();
  try {
    const from = isoDay(Date.now());
    const to = isoDay(Date.now() + HORIZON_DAYS * 24 * 60 * 60 * 1000);
    const url =
      `${REST_BASE}/calendar/earnings?from=${from}&to=${to}` +
      `&symbol=${encodeURIComponent(symbol)}&token=${apiKey}`;
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { known: false, date: null };

    const data = (await res.json()) as {
      earningsCalendar?: Array<{ date?: unknown; symbol?: unknown }>;
    };
    // Champ absent = réponse d'une autre forme que le contrat → indisponible.
    if (!Array.isArray(data.earningsCalendar)) return { known: false, date: null };

    const dates = data.earningsCalendar
      .filter((e) => e.symbol === symbol && typeof e.date === "string")
      .map((e) => e.date as string)
      .filter((d) => d >= from)
      .sort();
    return { known: true, date: dates[0] ?? null };
  } catch {
    return { known: false, date: null };
  }
}
