/**
 * Mesure PURE d'une issue de signal à horizon fixe — aucune I/O, aucun prisma.
 * Partagée radar ∪ setups : seule la règle d'entrée diffère (voir types.ts).
 *
 * Conventions v1 (EXECUTION_VERSION = 1), volontairement simples :
 *  - bougies 5 min = séance régulière US, TERMINÉES, triées ; bougies
 *    journalières = séances closes (la bougie du jour NY courant est ignorée) ;
 *  - horizons intraday (15m, 1h) : sortie à la clôture de la bougie qui se
 *    termine à entrée + H, MÊME séance NY obligatoire (sinon INSUFFICIENT_DATA) ;
 *  - "close" : clôture de la dernière bougie de la séance d'entrée, mesurée
 *    seulement une fois la séance passée (jour NY suivant) ;
 *  - 1d / 5d / 20d : clôture de la N-ième séance après la séance de référence
 *    (celle qui contient l'entrée) ; pour signal_close la séance de référence
 *    est celle du signal, et le chemin démarre à la séance suivante ;
 *  - un trou dans le chemin = INSUFFICIENT_DATA (jamais extrapolé) ; données
 *    pas encore attendues = PENDING (délai de grâce de 2 jours) ;
 *  - rendement = direction × (sortie / entrée − 1) × 100, net = brut − coûts ;
 *    MFE/MAE sur les extrêmes du chemin, bornées à 0.
 */

import type { Bar } from "@/lib/marketdata/bars";
import type {
  OutcomeHorizon,
  OutcomeMeasure,
  OutcomeStatusKey,
  SignalInput,
} from "./types";

export const STEP_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const PENDING_GRACE_MS = 2 * DAY_MS;

const NY_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
/** Jour de bourse (New York) au format yyyy-mm-dd. */
export function nyDay(ms: number): string {
  return NY_DAY.format(ms);
}
/** Jour UTC — les bougies journalières Yahoo ouvrent le jour NY, donc égal à nyDay(t). */
function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const INTRADAY_MS: Partial<Record<OutcomeHorizon, number>> = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
};
const DAILY_SESSIONS: Partial<Record<OutcomeHorizon, number>> = {
  "1d": 1,
  "5d": 5,
  "20d": 20,
};

export interface MeasureInput {
  signal: SignalInput;
  horizon: OutcomeHorizon;
  /** Bougies 5 min terminées, séance régulière, triées par t croissant. */
  intraday: Bar[];
  /** Bougies journalières, triées par t croissant (la séance NY courante est ignorée). */
  daily: Bar[];
  now: number;
}

interface Entry {
  at: number;
  price: number;
  /** t de la première bougie 5 min du chemin (excursions). */
  pathStart: number;
}

function empty(
  horizon: OutcomeHorizon,
  status: OutcomeStatusKey,
  detail: string,
  entry?: Entry
): OutcomeMeasure {
  return {
    horizon,
    status,
    entryAt: entry?.at ?? null,
    entryPrice: entry?.price ?? null,
    exitAt: null,
    exitPrice: null,
    grossReturnPct: null,
    netReturnPct: null,
    mfePct: null,
    maePct: null,
    detail,
  };
}

/** Entrée commune à tous les horizons — ou le statut qui empêche d'entrer. */
export function resolveEntry(
  signal: SignalInput,
  intraday: Bar[],
  now: number
): { entry: Entry } | { status: OutcomeStatusKey; detail: string } {
  const { detectedAt, direction, entry } = signal;

  if (entry.kind === "signal_close") {
    let last: Bar | null = null;
    for (const b of intraday) {
      if (b.t + STEP_MS <= detectedAt) last = b;
      else break;
    }
    if (!last) {
      return {
        status: "INSUFFICIENT_DATA",
        detail: "aucune bougie 5 min close avant la détection",
      };
    }
    return {
      entry: { at: last.t + STEP_MS, price: last.c, pathStart: last.t + STEP_MS },
    };
  }

  if (entry.kind === "next_open") {
    const first = intraday.find((b) => b.t >= detectedAt);
    if (!first) {
      return now - detectedAt > PENDING_GRACE_MS
        ? { status: "INSUFFICIENT_DATA", detail: "aucune bougie 5 min après la détection" }
        : { status: "PENDING", detail: "ouverture suivante pas encore disponible" };
    }
    return { entry: { at: first.t, price: first.o, pathStart: first.t } };
  }

  // level_cross
  const windowDays = Math.max(1, entry.windowDays);
  const level = entry.level;
  const sessions = new Set<string>();
  for (const b of intraday) {
    if (b.t < detectedAt) continue;
    sessions.add(nyDay(b.t));
    if (sessions.size > windowDays) {
      return { status: "NOT_TRIGGERED", detail: `niveau ${level} non franchi sous ${windowDays} séance(s)` };
    }
    const crossed = direction > 0 ? b.h >= level : b.l <= level;
    if (!crossed) continue;
    // Gap traversant : personne n'est servi au niveau, on tarife à l'ouverture.
    const gapThrough = direction > 0 ? b.o >= level : b.o <= level;
    return { entry: { at: b.t, price: gapThrough ? b.o : level, pathStart: b.t } };
  }
  const deadline = detectedAt + (Math.ceil((windowDays * 7) / 5) + 3) * DAY_MS;
  return now > deadline
    ? { status: "INSUFFICIENT_DATA", detail: "fenêtre de franchissement sans données complètes" }
    : { status: "PENDING", detail: "fenêtre de franchissement en cours" };
}

function excursions(
  bars: Bar[],
  entryPrice: number,
  direction: number
): { mfePct: number; maePct: number } {
  let hi = -Infinity;
  let lo = Infinity;
  for (const b of bars) {
    if (b.h > hi) hi = b.h;
    if (b.l < lo) lo = b.l;
  }
  if (!bars.length) return { mfePct: 0, maePct: 0 };
  const up = (hi / entryPrice - 1) * 100;
  const down = (1 - lo / entryPrice) * 100;
  return direction > 0
    ? { mfePct: Math.max(0, up), maePct: Math.max(0, down) }
    : { mfePct: Math.max(0, down), maePct: Math.max(0, up) };
}

function finish(
  horizon: OutcomeHorizon,
  signal: SignalInput,
  entry: Entry,
  exitAt: number,
  exitPrice: number,
  path: Bar[]
): OutcomeMeasure {
  const gross = signal.direction * (exitPrice / entry.price - 1) * 100;
  const { mfePct, maePct } = excursions(path, entry.price, signal.direction);
  return {
    horizon,
    status: "RESOLVED",
    entryAt: entry.at,
    entryPrice: entry.price,
    exitAt,
    exitPrice,
    grossReturnPct: gross,
    netReturnPct: gross - signal.costBps / 100,
    mfePct,
    maePct,
    detail: null,
  };
}

export function measureOutcome(input: MeasureInput): OutcomeMeasure {
  const { signal, horizon, intraday, now } = input;
  const resolved = resolveEntry(signal, intraday, now);
  if (!("entry" in resolved)) return empty(horizon, resolved.status, resolved.detail);
  const { entry } = resolved;
  const byT = new Map(intraday.map((b) => [b.t, b]));
  const session = nyDay(entry.at);

  // --- Horizons intraday : même séance, chemin contigu
  const intradayMs = INTRADAY_MS[horizon];
  if (intradayMs !== undefined) {
    const exitAt = entry.at + intradayMs;
    const exitBarT = exitAt - STEP_MS;
    if (nyDay(exitBarT) !== session) {
      return empty(horizon, "INSUFFICIENT_DATA", "horizon hors séance", entry);
    }
    const path: Bar[] = [];
    for (let t = entry.pathStart; t <= exitBarT; t += STEP_MS) {
      const b = byT.get(t);
      if (!b) {
        return now > exitAt + PENDING_GRACE_MS
          ? empty(horizon, "INSUFFICIENT_DATA", `bougie manquante à ${new Date(t).toISOString()}`, entry)
          : empty(horizon, "PENDING", "bougies à venir", entry);
      }
      path.push(b);
    }
    const exitBar = byT.get(exitBarT)!;
    return finish(horizon, signal, entry, exitAt, exitBar.c, path);
  }

  // --- Clôture de la séance d'entrée
  if (horizon === "close") {
    if (nyDay(now) <= session) return empty(horizon, "PENDING", "séance en cours", entry);
    const candidates = intraday.filter(
      (b) => b.t >= entry.pathStart && nyDay(b.t) === session
    );
    if (!candidates.length) {
      return empty(horizon, "INSUFFICIENT_DATA", "aucune bougie après l'entrée dans la séance", entry);
    }
    const last = candidates[candidates.length - 1];
    const expected = (last.t - entry.pathStart) / STEP_MS + 1;
    if (candidates.length !== expected) {
      return empty(horizon, "INSUFFICIENT_DATA", "trou dans la séance", entry);
    }
    return finish(horizon, signal, entry, last.t + STEP_MS, last.c, candidates);
  }

  // --- Horizons en séances (bougies journalières)
  const n = DAILY_SESSIONS[horizon]!;
  const today = nyDay(now);
  const daily = input.daily.filter((b) => utcDay(b.t) < today);
  const idx = daily.findIndex((b) => utcDay(b.t) === session);
  const deadline = entry.at + (Math.ceil((n * 7) / 5) + 4) * DAY_MS;
  const notYet = (why: string) =>
    now > deadline
      ? empty(horizon, "INSUFFICIENT_DATA", why, entry)
      : empty(horizon, "PENDING", why, entry);
  if (idx === -1) return notYet("séance de référence absente des bougies journalières");
  const exitIdx = idx + n;
  if (exitIdx >= daily.length) return notYet("séance de sortie pas encore close");
  const startIdx = signal.entry.kind === "signal_close" ? idx + 1 : idx;
  for (let i = idx + 1; i <= exitIdx; i++) {
    // Deux séances consécutives ne peuvent pas être espacées de plus de 4 jours
    // (week-end + férié) : au-delà, il manque une bougie.
    if (daily[i].t - daily[i - 1].t > 4 * DAY_MS) {
      return empty(horizon, "INSUFFICIENT_DATA", "trou dans les bougies journalières", entry);
    }
  }
  const exitBar = daily[exitIdx];
  return finish(horizon, signal, entry, exitBar.t, exitBar.c, daily.slice(startIdx, exitIdx + 1));
}
