/**
 * Mesure PURE d'une issue de signal à horizon fixe — aucune I/O, aucun prisma.
 * Partagée radar ∪ setups : seule la règle d'entrée diffère (voir types.ts).
 *
 * Conventions v1 (EXECUTION_VERSION = 1), volontairement simples :
 *  - bougies 5 min = séance régulière US, TERMINÉES, triées ; bougies
 *    journalières = séances closes (la bougie du jour NY courant est ignorée) ;
 *  - horizons intraday (15m, 1h) : sortie à la clôture de la bougie qui se
 *    termine à entrée + H, MÊME séance NY obligatoire (sinon INSUFFICIENT_DATA) ;
 *  - "close" : clôture de la DERNIÈRE bougie de la séance d'entrée (fin à 16:00,
 *    ou 13:00 / 13:05 NY les demi-séances — voir SESSION_END_MINUTES ; un flux
 *    tronqué n'est jamais pris pour une clôture), mesurée une fois la séance
 *    passée ;
 *  - 1d / 5d / 20d : clôture de la N-ième séance après la séance d'entrée ;
 *  - chemin des excursions = bougies 5 min de l'entrée à la fin de la séance
 *    d'entrée, PUIS bougies journalières des séances suivantes. Jamais la
 *    bougie journalière de la séance d'entrée : elle contient des extrêmes
 *    antérieurs à l'entrée. Si ce reste de séance est incomplet en 5 min, le
 *    rendement reste mesuré mais MFE/MAE valent null ;
 *  - un trou dans le chemin intraday = INSUFFICIENT_DATA (jamais extrapolé) ;
 *    données pas encore attendues = PENDING (délai de grâce de 2 jours) ;
 *  - rendement = direction × (sortie / entrée − 1) × 100, net = brut − coûts ;
 *    MFE/MAE bornées à 0 ;
 *  - référence (SPY) : rendement brut non signé sur les MÊMES instants
 *    d'entrée et de sortie, null si une bougie de référence manque.
 */

import { isTradingDay, sessionClose } from "@/lib/ideas/calendar";
import { replaySetup } from "@/lib/setups/replay";
import { DEFAULT_COST_BPS } from "./types";
import type { Bar } from "@/lib/marketdata/bars";
import {
  nyDay,
  nyMinute,
  sessionCloseMinute,
  SESSION_END_MINUTES,
  SESSION_OPEN_MINUTE,
} from "@/lib/marketdata/ny-time";
import type {
  OutcomeHorizon,
  OutcomeMeasure,
  OutcomeStatusKey,
  SignalInput,
} from "./types";

export { nyDay };

export const STEP_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const PENDING_GRACE_MS = 2 * DAY_MS;
/** La séance suivante ouvre au plus tard 4 jours après (week-end et férié accolés). */
const NEXT_SESSION_WAIT_MS = 4 * DAY_MS;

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
  /** Référence de marché (SPY) : mêmes formats que `intraday` / `daily`. */
  benchmark?: { intraday: Bar[]; daily: Bar[] };
}

interface Entry {
  at: number;
  price: number;
  /** t de la première bougie 5 min du chemin (excursions). */
  pathStart: number;
}

// Index t → bougie, mémoïsé par tableau : la résolution mesure des centaines
// de signaux sur la même série.
const INDEX = new WeakMap<Bar[], Map<number, Bar>>();
function indexByT(bars: Bar[]): Map<number, Bar> {
  let map = INDEX.get(bars);
  if (!map) {
    map = new Map(bars.map((b) => [b.t, b]));
    INDEX.set(bars, map);
  }
  return map;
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
    benchmarkReturnPct: null,
    detail,
  };
}

/** Entrée commune à tous les horizons — ou le statut qui empêche d'entrer. */
export function resolveEntry(
  signal: Pick<SignalInput, "detectedAt" | "direction" | "entry">,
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

  if (entry.kind === "next_session_open") {
    const day = nyDay(detectedAt);
    const first = intraday.find((b) => b.t > detectedAt && nyDay(b.t) > day);
    if (!first) {
      return now - detectedAt > NEXT_SESSION_WAIT_MS + PENDING_GRACE_MS
        ? { status: "INSUFFICIENT_DATA", detail: "aucune bougie 5 min de la séance suivante" }
        : { status: "PENDING", detail: "séance suivante pas encore disponible" };
    }
    // Une séance qui ne commence pas à 9 h 30 est un flux tronqué : sa
    // première bougie n'est pas une ouverture.
    if (nyMinute(first.t) !== SESSION_OPEN_MINUTE) {
      return { status: "INSUFFICIENT_DATA", detail: "séance suivante sans sa bougie d'ouverture" };
    }
    return { entry: { at: first.t, price: first.o, pathStart: first.t } };
  }

  // level_cross
  const windowDays = Math.max(1, entry.windowDays);
  const level = entry.level;
  const sessions = new Set<string>();
  for (const b of intraday) {
    if (b.t < detectedAt) continue;
    if (entry.validUntil && sessions.size < windowDays && nyDay(b.t) > entry.validUntil) {
      return { status: "INSUFFICIENT_DATA", detail: "séance manquante avant expiration" };
    }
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

/**
 * Bougies 5 min de `pathStart` à la fin de la séance — ou null si ce reste de
 * séance est incomplet (trou, ou flux arrêté avant 16:00 / 13:00 NY). Tableau
 * vide = entrée exactement à la clôture : rien ne reste, et c'est complet.
 */
export function sessionRemainder(
  intraday: Bar[],
  pathStart: number,
  session: string
): Bar[] | null {
  const bars = intraday.filter(
    (b) => b.t >= pathStart && nyDay(b.t) === session
  );
  if (!bars.length) {
    return SESSION_END_MINUTES.has(nyMinute(pathStart)) ? [] : null;
  }
  const last = bars[bars.length - 1];
  const contiguous =
    bars[0].t === pathStart &&
    bars.length === (last.t - pathStart) / STEP_MS + 1;
  if (!contiguous || !SESSION_END_MINUTES.has(nyMinute(last.t + STEP_MS))) {
    return null;
  }
  return bars;
}

function excursions(
  bars: Bar[],
  entryPrice: number,
  direction: number
): { mfePct: number; maePct: number } {
  if (!bars.length) return { mfePct: 0, maePct: 0 };
  let hi = -Infinity;
  let lo = Infinity;
  for (const b of bars) {
    if (b.h > hi) hi = b.h;
    if (b.l < lo) lo = b.l;
  }
  const up = (hi / entryPrice - 1) * 100;
  const down = (1 - lo / entryPrice) * 100;
  return direction > 0
    ? { mfePct: Math.max(0, up), maePct: Math.max(0, down) }
    : { mfePct: Math.max(0, down), maePct: Math.max(0, up) };
}

/**
 * Rendement brut de la référence sur les mêmes instants. Entrée : ouverture de
 * la bougie de référence qui commence à `entry.at`, à défaut clôture de celle
 * qui s'y termine (entrée à la clôture). Sortie : clôture de la même bougie
 * 5 min (`exit.barT`) ou de la même séance journalière (`exit.day`).
 */
function benchmarkReturn(
  benchmark: MeasureInput["benchmark"],
  entry: Entry,
  exit: { barT: number } | { day: string }
): number | null {
  if (!benchmark) return null;
  const byT = indexByT(benchmark.intraday);
  const opening = byT.get(entry.at);
  const closing = byT.get(entry.at - STEP_MS);
  const entryPrice = opening ? opening.o : closing ? closing.c : null;
  if (entryPrice === null || !(entryPrice > 0)) return null;
  const exitBar =
    "barT" in exit
      ? byT.get(exit.barT)
      : benchmark.daily.find((b) => utcDay(b.t) === exit.day);
  if (!exitBar || !(exitBar.c > 0)) return null;
  return (exitBar.c / entryPrice - 1) * 100;
}

function finish(
  horizon: OutcomeHorizon,
  signal: SignalInput,
  entry: Entry,
  exitAt: number,
  exitPrice: number,
  /** null = chemin incomplet → excursions inconnues, rendement mesuré quand même. */
  path: Bar[] | null,
  benchmarkReturnPct: number | null
): OutcomeMeasure {
  const gross = signal.direction * (exitPrice / entry.price - 1) * 100;
  const ex = path ? excursions(path, entry.price, signal.direction) : null;
  return {
    horizon,
    status: "RESOLVED",
    entryAt: entry.at,
    entryPrice: entry.price,
    exitAt,
    exitPrice,
    grossReturnPct: gross,
    netReturnPct: gross - signal.costBps / 100,
    mfePct: ex?.mfePct ?? null,
    maePct: ex?.maePct ?? null,
    benchmarkReturnPct,
    detail: path
      ? null
      : "excursions indisponibles : séance d'entrée incomplète en 5 min",
  };
}

export function measureOutcome(input: MeasureInput): OutcomeMeasure {
  const { signal, horizon, intraday, now, benchmark } = input;
  const resolved = resolveEntry(signal, intraday, now);
  if (!("entry" in resolved)) return empty(horizon, resolved.status, resolved.detail);
  const { entry } = resolved;
  const byT = indexByT(intraday);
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
    return finish(
      horizon, signal, entry, exitAt, exitBar.c, path,
      benchmarkReturn(benchmark, entry, { barT: exitBarT })
    );
  }

  // --- Clôture de la séance d'entrée
  if (horizon === "close") {
    if (nyDay(now) <= session) return empty(horizon, "PENDING", "séance en cours", entry);
    const remainder = sessionRemainder(intraday, entry.pathStart, session);
    if (remainder === null) {
      return now - entry.at > PENDING_GRACE_MS
        ? empty(horizon, "INSUFFICIENT_DATA", "séance d'entrée incomplète en 5 min", entry)
        : empty(horizon, "PENDING", "fin de séance pas encore disponible", entry);
    }
    if (!remainder.length) {
      return empty(horizon, "INSUFFICIENT_DATA", "entrée à la clôture : horizon nul", entry);
    }
    const last = remainder[remainder.length - 1];
    return finish(
      horizon, signal, entry, last.t + STEP_MS, last.c, remainder,
      benchmarkReturn(benchmark, entry, { barT: last.t })
    );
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
  if (idx === -1) return notYet("séance d'entrée absente des bougies journalières");
  const exitIdx = idx + n;
  if (exitIdx >= daily.length) return notYet("séance de sortie pas encore close");
  for (let i = idx + 1; i <= exitIdx; i++) {
    // Deux séances consécutives ne peuvent pas être espacées de plus de 4 jours
    // (week-end + férié) : au-delà, il manque une bougie.
    if (daily[i].t - daily[i - 1].t > 4 * DAY_MS) {
      return empty(horizon, "INSUFFICIENT_DATA", "trou dans les bougies journalières", entry);
    }
  }
  const exitBar = daily[exitIdx];
  const remainder = sessionRemainder(intraday, entry.pathStart, session);
  const path =
    remainder === null
      ? null
      : [...remainder, ...daily.slice(idx + 1, exitIdx + 1)];
  return finish(
    horizon, signal, entry, exitBar.t, exitBar.c, path,
    benchmarkReturn(benchmark, entry, { day: utcDay(exitBar.t) })
  );
}

export function sessionOpen(day: string) {
  return sessionClose(day) - (sessionCloseMinute(day) - SESSION_OPEN_MINUTE) * 60_000;
}

export type PlanState = "WAITING" | "OPEN" | "TARGET" | "STOPPED" | "TIME_STOP" | "EXPIRED" | "MISSING" | "GAP";
export interface PlanMeasure {
  targetProgress?: number;
  gapAt?: number;
  state: PlanState;
  entryAt?: number;
  entryPrice?: number;
  exitAt?: number;
  exitPrice?: number;
  netPct?: number;
}

/** Idées v1. Les franchissements emploient l'entrée commune, les sorties le
 * rejeu des niveaux. Aucun changement de la mesure à horizon fixe du labo.
 * Les instants désignent la fin de la bougie qui établit le constat. */
export function measureIdeaPlan(
  plan: { detectedAt: number; validUntil: string; direction: "CALL" | "PUT";
    level: number; stop: number; target: number },
  bars: Bar[], now: number
): PlanMeasure {
  const up = plan.direction === "CALL";
  const direction = up ? 1 : -1;
  const byTime = indexByT(bars);
  const path: Bar[] = [];
  let day = nyDay(plan.detectedAt);
  let holding = 0;
  let entered: { entryAt: number; entryPrice: number } | undefined;
  let gapAt: number | undefined;
  let missing = false;
  let finished = false;
  // Seul le préfixe continu est recevable. Une sortie déjà constatée
  // reste valable même si des données manquent après cette sortie.
  outer: while (!entered ? day <= plan.validUntil : holding < 5) {
    if (isTradingDay(day)) {
      const close = sessionClose(day);
      const start = Math.max(sessionOpen(day), Math.ceil(plan.detectedAt / STEP_MS) * STEP_MS);
      for (let t = start; t < close; t += STEP_MS) {
        if (t + STEP_MS > now) break outer;
        const b = byTime.get(t);
        if (!b) {
          gapAt = t;
          missing = now >= t + STEP_MS + PENDING_GRACE_MS;
          break outer;
        }
        if (!entered) {
          const result = resolveEntry({
            detectedAt: plan.detectedAt, direction,
            entry: { kind: "level_cross", level: plan.level, windowDays: 1, validUntil: plan.validUntil },
          }, [b], now);
          if (!("entry" in result)) continue;
          if (direction * (result.entry.price - plan.target) >= 0) return { state: "GAP" };
          entered = { entryAt: t + STEP_MS, entryPrice: result.entry.price };
        }
        path.push(b);
      }
      if (entered && ++holding === 5) finished = true;
    }
    day = utcDay(Date.parse(day) + DAY_MS);
  }
  if (!entered) return { gapAt, state: missing ? "MISSING" : day > plan.validUntil ? "EXPIRED" : "WAITING" };
  const entry = entered.entryPrice;
  const { resolution } = replaySetup({
    direction: plan.direction, entry, stop: plan.stop, target1: plan.target,
    timeStopDays: finished ? path.length : path.length + 1,
    entryMode: "level_cross", entryWindowDays: 1, cancelGapAtr: 0,
    exitRule: "levels", atrAtSignal: 0, signalDay: utcDay(path[0].t - DAY_MS),
  }, path);
  if (!resolution || resolution.outcomeR == null || resolution.state === "CANCELLED") {
    return { ...entered, gapAt, state: missing ? "MISSING" : "OPEN" };
  }
  // Exclure la bougie du stop, dont le meilleur prix peut être postérieur à la sortie.
  const pathBeforeExit = path.filter(b => b.t < resolution.resolvedAtMs ||
    (b.t === resolution.resolvedAtMs && resolution.state !== "STOPPED"));
  const distance = Math.abs(plan.target - entry);
  const targetProgress = distance && pathBeforeExit.length
    ? Math.min(1, Math.max(0, ...pathBeforeExit.map(b => direction * ((up ? b.h : b.l) - entry))) / distance)
    : undefined;
  const gain = resolution.outcomeR * Math.abs(entry - plan.stop);
  return {
    ...entered, targetProgress, state: resolution.state, exitAt: resolution.resolvedAtMs + STEP_MS,
    exitPrice: entry + direction * gain,
    netPct: gain / entry * 100 - DEFAULT_COST_BPS / 100,
  };
}
