/**
 * Chaîne d'options via Yahoo (v7) — source GRATUITE mais EOD et fragile.
 *
 * Yahoo protège cet endpoint par un handshake cookie + « crumb » (anti-bot) :
 * on récupère un cookie sur la home, un crumb via /v1/test/getcrumb, puis on
 * appelle /v7/finance/options avec les deux. Le couple est mis en cache et
 * rafraîchi sur 401 (crumb périmé). Tout échec → `null` (analyse dormante,
 * jamais de donnée fausse). En environnement très throttlé, Yahoo peut refuser
 * (429) : c'est attendu, la couche appelante affiche « indisponible ».
 * Chaque essai prend une place dans le budget Yahoo commun (`yahooSlot`) et un
 * 429 ouvre le disjoncteur commun : cotations, bougies et chaîne partagent la
 * même identité, une chaîne trop bavarde ne doit plus aveugler le reste.
 *
 * Données EOD : l'open interest n'est publié qu'en fin de séance.
 */

import {
  analyzeOptions,
  type OptionsAnalysis,
  type OptionLeg,
  type OptionsChain,
} from "@/lib/options/analysis";
import { lastUsTradingDay } from "@/lib/options/iv-rank";
import { yahooOutcome, yahooSlot, yahooUserAgent } from "./yahoo-chart";

/**
 * Sources du cookie de session, dans l'ordre. `fc.yahoo.com` répond 404 mais
 * pose le cookie A3 dans une réponse minuscule ; la page d'accueil renvoie
 * désormais des en-têtes qui débordent le client HTTP de Node
 * (UND_ERR_HEADERS_OVERFLOW, constaté le 23 déc. 2026) — gardée en repli.
 */
const COOKIE_SOURCES = ["https://fc.yahoo.com/", "https://finance.yahoo.com/"];
const HANDSHAKE_TIMEOUT_MS = 10_000;
const SESSION_TTL_MS = 60 * 60 * 1000;
const ANALYSIS_TTL_MS = 30 * 60 * 1000;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

interface YahooSession {
  cookie: string;
  crumb: string;
  at: number;
}
interface OptionsCacheState {
  session: YahooSession | null;
  analysis: Map<string, { data: OptionsAnalysis | null; at: number }>;
  lastOkAt?: number | null;
  lastFailAt?: number | null;
  lastFailReason?: string | null;
}

const globalRef = globalThis as unknown as {
  __alertDeskOptions?: OptionsCacheState;
};
function state(): OptionsCacheState {
  if (!globalRef.__alertDeskOptions) {
    globalRef.__alertDeskOptions = { session: null, analysis: new Map() };
  }
  return globalRef.__alertDeskOptions;
}

function fail(reason: string): null {
  const s = state();
  s.lastFailAt = Date.now();
  s.lastFailReason = reason;
  return null;
}

/** État du dernier accès à la chaîne d'options — exposé dans la santé de l'app. */
export function optionsChainStatus(): {
  lastOkAt: number | null;
  lastFailAt: number | null;
  lastFailReason: string | null;
} {
  const s = state();
  return {
    lastOkAt: s.lastOkAt ?? null,
    lastFailAt: s.lastFailAt ?? null,
    lastFailReason: s.lastFailReason ?? null,
  };
}

async function getSession(force = false): Promise<YahooSession | null> {
  const s = state();
  if (!force && s.session && Date.now() - s.session.at < SESSION_TTL_MS) {
    return s.session;
  }
  const ua = yahooUserAgent();
  let reason = "aucune source de cookie";
  for (const source of COOKIE_SOURCES) {
    try {
      const res = await fetch(source, {
        headers: { "User-Agent": ua, Accept: "text/html" },
        redirect: "follow",
        signal: AbortSignal.timeout(HANDSHAKE_TIMEOUT_MS),
      });
      const setCookies =
        (res.headers as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
      const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
      if (!cookie) {
        reason = `pas de cookie (${new URL(source).hostname})`;
        continue;
      }
      const crumbRes = await fetch(
        "https://query1.finance.yahoo.com/v1/test/getcrumb",
        {
          headers: { "User-Agent": ua, Cookie: cookie, Accept: "text/plain" },
          signal: AbortSignal.timeout(HANDSHAKE_TIMEOUT_MS),
        }
      );
      if (!crumbRes.ok) {
        if (crumbRes.status === 429) yahooOutcome("rate_limited");
        reason = `crumb HTTP ${crumbRes.status}`;
        continue;
      }
      const crumb = (await crumbRes.text()).trim();
      // Une réponse throttlée ("Too Many Requests") ou vide n'est pas un crumb.
      if (!crumb || crumb.length > 64 || /\s/.test(crumb)) {
        reason = "crumb invalide";
        continue;
      }
      s.session = { cookie, crumb, at: Date.now() };
      return s.session;
    } catch (e) {
      // ex. UND_ERR_HEADERS_OVERFLOW sur la page d'accueil → source suivante
      const cause = (e as { cause?: { code?: string } })?.cause?.code;
      reason = `${new URL(source).hostname}: ${cause ?? (e instanceof Error ? e.name : "erreur")}`;
    }
  }
  return fail(`poignée de main impossible (${reason})`);
}

function toLegs(arr: unknown): OptionLeg[] {
  if (!Array.isArray(arr)) return [];
  const num = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  return arr
    .map((o) => ({
      standardContract: (o as Record<string, unknown>).contractSize === "REGULAR" &&
        (o as Record<string, unknown>).currency === "USD"
        ? String((o as Record<string, unknown>).contractSymbol ?? "") : undefined,
      strike: Number((o as Record<string, unknown>).strike),
      openInterest: Number((o as Record<string, unknown>).openInterest ?? 0),
      volume: Number((o as Record<string, unknown>).volume ?? 0),
      iv: Number((o as Record<string, unknown>).impliedVolatility ?? 0),
      // Fourchette conservée pour les contrôles de spread (null si absente —
      // fréquent hors séance sur les strikes peu traités)
      bid: num((o as Record<string, unknown>).bid),
      ask: num((o as Record<string, unknown>).ask),
    }))
    .filter((l) => Number.isFinite(l.strike) && l.strike > 0);
}

/** Échéance Yahoo en secondes UTC, la plus proche par défaut. */
export async function fetchOptionsChain(
  symbol: string, expiration?: number
): Promise<OptionsChain | null> {
  const sym = symbol.trim().toUpperCase();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!(await yahooSlot("daily"))) return fail(`chaîne ${sym}: Yahoo en pause (disjoncteur)`);
    const session = await getSession(attempt > 0);
    if (!session) return null;
    let res: Response;
    try {
      res = await fetch(
        `https://query2.finance.yahoo.com/v7/finance/options/${encodeURIComponent(
          sym
        )}?crumb=${encodeURIComponent(session.crumb)}${expiration ? "&date=" + expiration : ""}`,
        {
          headers: {
            "User-Agent": yahooUserAgent(),
            Cookie: session.cookie,
            Accept: "application/json",
          },
          cache: "no-store",
          signal: AbortSignal.timeout(HANDSHAKE_TIMEOUT_MS),
        }
      );
    } catch (e) {
      yahooOutcome("failed");
      return fail(`chaîne ${sym}: ${e instanceof Error ? e.name : "erreur réseau"}`);
    }
    if (res.status === 401) {
      state().session = null; // crumb périmé → on refait le handshake
      continue;
    }
    if (res.status === 429) {
      yahooOutcome("rate_limited");
      return fail(`chaîne ${sym}: HTTP 429`);
    }
    if (!res.ok) {
      yahooOutcome("failed");
      return fail(`chaîne ${sym}: HTTP ${res.status}`);
    }
    yahooOutcome("ok");
    const data = (await res.json().catch(() => null)) as {
      optionChain?: { result?: unknown[] };
    } | null;
    const result = data?.optionChain?.result?.[0] as
      | {
          expirationDates?: number[];
          quote?: { regularMarketPrice?: number; regularMarketTime?: number };
          options?: Array<{
            expirationDate?: number;
            calls?: unknown;
            puts?: unknown;
          }>;
        }
      | undefined;
    const spot = Number(result?.quote?.regularMarketPrice);
    const opt = result?.options?.[0];
    if (!result || !spot || !opt || !opt.expirationDate) {
      return fail(`chaîne ${sym}: réponse sans cotation ni échéance`);
    }
    state().lastOkAt = Date.now();
    const expMs = Number(opt.expirationDate) * 1000;
    // Jour de bourse de la donnée : le regularMarketTime Yahoo (epoch s) fait
    // foi — un fetch du week-end reste daté du vendredi. Repli calendaire si
    // le champ manque OU est aberrant (une date future empoisonnerait le tri
    // `orderBy dataDate desc` de l'IV rank pour un an).
    const marketTime = Number(result.quote?.regularMarketTime);
    const marketMs = marketTime * 1000;
    const dataDate =
      Number.isFinite(marketTime) &&
      marketTime > 0 &&
      marketMs < Date.now() + 24 * 60 * 60 * 1000
        ? new Date(marketMs).toISOString().slice(0, 10)
        : lastUsTradingDay(Date.now());
    return {
      expirations: result.expirationDates,
      marketTimeMs: marketMs,
      symbol: sym,
      spot,
      timeToExpiryYears: Math.max((expMs - Date.now()) / YEAR_MS, 1 / 365),
      expiry: new Date(expMs).toISOString().slice(0, 10),
      calls: toLegs(opt.calls),
      puts: toLegs(opt.puts),
      asOf: Date.now(),
      dataDate,
    };
  }
  return fail(`chaîne ${sym}: crumb refusé deux fois (401)`);
}

/**
 * Lecture SYNCHRONE de l'analyse en cache (sans fetch) — pour l'évaluateur
 * d'alertes, qui doit rester synchrone. `null` si pas encore chargée : la
 * règle reste dormante jusqu'au prochain refresh du moteur.
 */
export function getCachedAnalysis(symbol: string): OptionsAnalysis | null {
  return state().analysis.get(symbol.trim().toUpperCase())?.data ?? null;
}

/** Analyse mise en cache (EOD) — `null` si la chaîne est indisponible. */
export async function getOptionsAnalysis(
  symbol: string
): Promise<OptionsAnalysis | null> {
  const sym = symbol.trim().toUpperCase();
  const cache = state().analysis;
  const hit = cache.get(sym);
  if (hit && Date.now() - hit.at < ANALYSIS_TTL_MS) return hit.data;
  const chain = await fetchOptionsChain(sym);
  const data = chain ? analyzeOptions(chain) : null;
  cache.set(sym, { data, at: Date.now() });
  return data;
}
