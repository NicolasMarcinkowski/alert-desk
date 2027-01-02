/**
 * Transport PARTAGÉ vers l'endpoint chart Yahoo (non officiel, gratuit).
 * TOUT appel chart de l'app passe ici : cotations différées (`yahoo.ts`),
 * bougies journalières (`bars.ts`), bougies intraday du radar et du rejeu
 * (`intraday-bars.ts`).
 *
 * Pourquoi un seul point de passage (constat du 23 déc. 2026) : Yahoo limite
 * par couple adresse IP + User-Agent. Trois modules et deux environnements
 * partageaient la même identité « navigateur » et épuisaient son quota, d'où
 * des 429 en rafale. Donc :
 *  - une identité HONNÊTE et distincte par environnement (un `yarn dev`
 *    oublié ne peut plus affamer la prod) — `yahooUserAgent()` ;
 *  - un budget commun (30/min par défaut, `YAHOO_MAX_PER_MIN`), lissé
 *    (250 ms mini entre deux appels : pas de rafale) ;
 *  - des PRIORITÉS : cotations des positions et alertes d'abord, bougies
 *    journalières ensuite, radar / rejeu historique en dernier ;
 *  - fallback query1 → query2, puis disjoncteur 5 min si les deux répondent
 *    429 (on recule, on ne contourne pas) ;
 *  - des compteurs (`yahooStatus()`) exposés dans la santé de l'app.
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
const BREAKER_COOLDOWN_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 10_000;
const DEFAULT_MAX_PER_MIN = 30;
const MIN_GAP_MS = 250;

/**
 * Identité présentée à Yahoo (chart, crumb et chaîne d'options). Format
 * « robot honnête » vérifié le 23 déc. 2026 sur tous ces endpoints. Distincte
 * en dev et en prod : chaque environnement a son propre quota.
 * `YAHOO_USER_AGENT` permet de la changer sans redéployer si Yahoo durcit.
 */
export function yahooUserAgent(
  env: Record<string, string | undefined> = process.env
): string {
  const override = env.YAHOO_USER_AGENT?.trim();
  if (override) return override;
  return env.NODE_ENV === "production"
    ? "Mozilla/5.0 (compatible; alert-desk/1.0)"
    : "Mozilla/5.0 (compatible; alert-desk-dev/1.0)";
}

/** Ordre de service quand le budget est disputé. */
export type YahooPriority = "quote" | "daily" | "bulk";
const ORDER: readonly YahooPriority[] = ["quote", "daily", "bulk"];

export interface PriorityGate {
  /** Résout quand un créneau est accordé à cette priorité. */
  acquire(priority: YahooPriority): Promise<void>;
  pending(): number;
}

/**
 * Portillon à priorités au-dessus du limiteur à fenêtre glissante : chaque
 * demande réserve un créneau, mais un créneau libéré sert toujours la
 * demande la PLUS prioritaire en attente. `minGapMs` espace les départs.
 * Exporté pour les contrôles (aucune I/O).
 */
export function createPriorityGate(
  maxPerWindow: number,
  windowMs: number,
  minGapMs: number
): PriorityGate {
  const limiter = new RateLimiter(maxPerWindow, windowMs);
  const waiting: Record<YahooPriority, Array<() => void>> = {
    quote: [],
    daily: [],
    bulk: [],
  };
  let lastRelease = 0;
  let chain: Promise<void> = Promise.resolve();
  const spaced = (): Promise<void> => {
    chain = chain.then(async () => {
      // Borné à l'écart voulu : une horloge revenue en arrière ne suspend pas les départs
      const wait = Math.min(minGapMs, lastRelease + minGapMs - Date.now());
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastRelease = Date.now();
    });
    return chain;
  };
  return {
    acquire(priority) {
      return new Promise<void>((resolve) => {
        waiting[priority].push(resolve);
        void limiter
          .acquire()
          .then(spaced)
          .then(() => {
            for (const p of ORDER) {
              const next = waiting[p].shift();
              if (next) {
                next();
                return;
              }
            }
          });
      });
    },
    pending: () => ORDER.reduce((n, p) => n + waiting[p].length, 0),
  };
}

function maxPerMinute(): number {
  const n = Number(process.env.YAHOO_MAX_PER_MIN);
  return Number.isInteger(n) && n >= 1 && n <= 120 ? n : DEFAULT_MAX_PER_MIN;
}

interface TransportState {
  gate: PriorityGate;
  maxPerMinute: number;
  breakerUntil: number;
  ok: number;
  rateLimited: number;
  failed: number;
  lastOkAt: number | null;
  last429At: number | null;
}

// Singleton gardé par globalThis (invariant 8 : hot-reload dev).
const globalRef = globalThis as unknown as {
  __alertDeskYahooTransport?: TransportState;
};
function state(): TransportState {
  if (!globalRef.__alertDeskYahooTransport) {
    const max = maxPerMinute();
    globalRef.__alertDeskYahooTransport = {
      gate: createPriorityGate(max, 60_000, MIN_GAP_MS),
      maxPerMinute: max,
      breakerUntil: 0,
      ok: 0,
      rateLimited: 0,
      failed: 0,
      lastOkAt: null,
      last429At: null,
    };
  }
  return globalRef.__alertDeskYahooTransport;
}

export interface YahooStatus {
  userAgent: string;
  maxPerMinute: number;
  /** Compteurs depuis le démarrage du process. */
  ok: number;
  rateLimited: number;
  failed: number;
  lastOkAt: number | null;
  last429At: number | null;
  breakerOpen: boolean;
  breakerUntil: number | null;
  pending: number;
}

export function yahooStatus(now = Date.now()): YahooStatus {
  const s = state();
  return {
    userAgent: yahooUserAgent(),
    maxPerMinute: s.maxPerMinute,
    ok: s.ok,
    rateLimited: s.rateLimited,
    failed: s.failed,
    lastOkAt: s.lastOkAt,
    last429At: s.last429At,
    breakerOpen: now < s.breakerUntil,
    breakerUntil: now < s.breakerUntil ? s.breakerUntil : null,
    pending: s.gate.pending(),
  };
}

/**
 * Place dans le budget commun pour un AUTRE point d'entrée Yahoo (la chaîne
 * d'options) : même identité, même IP, donc même budget et même disjoncteur.
 * Faux si le disjoncteur est ouvert, avant ou après l'attente : ne pas tirer.
 */
export async function yahooSlot(priority: YahooPriority = "daily"): Promise<boolean> {
  const s = state();
  if (Date.now() < s.breakerUntil) return false;
  await s.gate.acquire(priority);
  return Date.now() >= s.breakerUntil;
}

/**
 * Issue d'un appel fait hors de `fetchYahooChart` (chaîne d'options). Un 429
 * ouvre le disjoncteur : Yahoo limite l'identité entière, on recule partout.
 */
export function yahooOutcome(outcome: "ok" | "rate_limited" | "failed"): void {
  const s = state();
  if (outcome === "ok") {
    s.ok++;
    s.lastOkAt = Date.now();
  } else if (outcome === "rate_limited") {
    s.rateLimited++;
    s.last429At = Date.now();
    s.breakerUntil = Date.now() + BREAKER_COOLDOWN_MS;
  } else {
    s.failed++;
  }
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
  extra = "",
  priority: YahooPriority = "daily"
): Promise<unknown | null> {
  const s = state();
  if (Date.now() < s.breakerUntil) return null;
  await s.gate.acquire(priority);
  // Le disjoncteur a pu s'ouvrir pendant l'attente : on ne tire pas quand même.
  if (Date.now() < s.breakerUntil) return null;
  const path = `/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}${extra}`;
  let rateLimited = false;
  try {
    for (const host of CHART_HOSTS) {
      const res = await fetch(`${host}${path}`, {
        headers: { "User-Agent": yahooUserAgent(), Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.ok) {
        const data = await res.json();
        s.ok++;
        s.lastOkAt = Date.now();
        return data;
      }
      if (res.status === 429) {
        rateLimited = true;
        s.rateLimited++;
        s.last429At = Date.now();
        continue;
      }
      // 5xx → on tente l'autre hôte ; autre 4xx (symbole inconnu…) → abandon.
      if (res.status < 500) {
        s.failed++;
        return null;
      }
    }
  } catch {
    s.failed++;
    return null;
  }
  if (rateLimited) s.breakerUntil = Date.now() + BREAKER_COOLDOWN_MS;
  else s.failed++;
  return null;
}
