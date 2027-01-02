/**
 * I/O des issues de signaux (table `signal_outcomes`) :
 *  - `registerSignal(s)` : un moteur (radar ou setups) déclare des signaux →
 *    une ligne PENDING par horizon, régime figé à la détection ; idempotent ;
 *    `origin` LIVE (observé) ou BACKFILL (rejoué sur l'historique persisté) ;
 *  - `resolvePendingOutcomes` : relit les PENDING, charge les bougies
 *    persistées + journalières + la référence SPY, applique la mesure pure.
 *    Appelé par le cron nightly (tout), par le worker radar (15m/1h) et par
 *    le rejeu historique.
 */

import { Prisma } from "@/generated/prisma";
import { prisma } from "@/lib/db/client";
import { barsStale, getBars, setBars } from "@/lib/marketdata/bar-cache";
import { fetchDailyBars, type Bar } from "@/lib/marketdata/bars";
import { loadIntradayBars } from "@/lib/marketdata/intraday-store";
import { classifyRegime } from "@/lib/marketdata/regime";
import { measureOutcome, STEP_MS } from "./measure";
import {
  EXECUTION_VERSION,
  HORIZONS,
  type EntryRule,
  type OutcomeOriginKey,
  type SignalInput,
} from "./types";

const DAY_MS = 86_400_000;
const DAILY_HORIZONS = new Set<string>(["1d", "5d", "20d"]);
const SPY_CACHE_MAX_AGE_MS = 6 * 60 * 60_000;
const INSERT_CHUNK = 1000;
const UPDATE_CHUNK = 200;
/**
 * Une bougie 5 min reste réécrite 15 min après sa fin (`intraday-store.ts` : Yahoo la
 * corrige). Les issues se mesurent donc « à l'heure » now − 15 min, sur les seules
 * bougies définitives : avant le 3 janv. 2027, une issue à 15 min ou 1 h résolue juste
 * après les scans du radar figeait la clôture provisoire de sa bougie de sortie. Même
 * mesure, même règle d'entrée (pas de nouvelle `EXECUTION_VERSION`) : l'issue attend
 * seulement que ses données soient définitives.
 */
const SETTLE_MS = 15 * 60_000;

/** Référence de marché des issues (rendement sur le même intervalle). */
export const BENCHMARK_SYMBOL = "SPY";

/**
 * Bougies journalières SPY pour le régime, via le bar-cache (un fetch Yahoo
 * au plus toutes les 6 h, partagé avec les alertes). `null` si indisponible →
 * le régime sera UNKNOWN, jamais deviné.
 */
export async function spyDailyBars(): Promise<Bar[] | null> {
  if (!barsStale("SPY", SPY_CACHE_MAX_AGE_MS)) return getBars("SPY");
  const bars = await fetchDailyBars("SPY", "2y");
  if (bars) setBars("SPY", bars);
  return bars ?? getBars("SPY");
}

export interface RegisterOptions {
  /** LIVE par défaut ; BACKFILL pour un rejeu historique. */
  origin?: OutcomeOriginKey;
  horizons?: readonly (typeof HORIZONS)[number][];
  tx?: Prisma.TransactionClient;
}

/**
 * Déclare des signaux : crée les lignes PENDING manquantes (une par horizon).
 * `spyDaily` = bougies journalières SPY (null → régime UNKNOWN, jamais deviné) ;
 * le régime de chaque signal n'utilise que les clôtures antérieures à SA
 * détection, donc la même série sert à tout un rejeu. Retourne le nombre de
 * lignes créées (0 si tout existait déjà).
 */
export async function registerSignals(
  inputs: readonly SignalInput[],
  spyDaily: Bar[] | null,
  options: RegisterOptions = {}
): Promise<number> {
  const origin = options.origin ?? "LIVE";
  const data = inputs.flatMap((input) => {
    const regime = spyDaily ? classifyRegime(spyDaily, input.detectedAt) : "UNKNOWN";
    const level = input.entry.kind === "level_cross" ? input.entry.level : null;
    const windowDays = input.entry.kind === "level_cross" ? input.entry.windowDays : 0;
    return (options.horizons ?? HORIZONS).map((horizon) => ({
      source: input.source,
      origin,
      signalId: input.signalId,
      symbol: input.symbol,
      strategyKey: input.strategyKey,
      strategyVersion: input.strategyVersion,
      executionVersion: EXECUTION_VERSION,
      horizon,
      direction: input.direction,
      regime,
      detectedAt: new Date(input.detectedAt),
      entryRule: input.entry.kind,
      entryLevel: level === null ? null : level.toFixed(6),
      entryWindowDays: windowDays,
      costBps: input.costBps.toFixed(4),
      context: (input.entry.kind === "level_cross" && input.entry.validUntil
        ? { ...input.context, entryValidUntil: input.entry.validUntil }
        : input.context) as Prisma.InputJsonValue,
    }));
  });
  let created = 0;
  for (let i = 0; i < data.length; i += INSERT_CHUNK) {
    const result = await (options.tx ?? prisma).signalOutcome.createMany({
      data: data.slice(i, i + INSERT_CHUNK),
      skipDuplicates: true,
    });
    created += result.count;
  }
  return created;
}

export function registerSignal(
  input: SignalInput,
  spyDaily: Bar[] | null,
  options: RegisterOptions = {}
): Promise<number> {
  return registerSignals([input], spyDaily, options);
}

export interface ResolveSummary {
  examined: number;
  resolved: number;
  insufficient: number;
  notTriggered: number;
  stillPending: number;
  errors: string[];
}

export interface ResolveOptions {
  source?: SignalInput["source"] | readonly SignalInput["source"][];
  origin?: OutcomeOriginKey;
  horizons?: readonly string[];
}

function entryRuleOf(row: {
  entryRule: string;
  entryLevel: Prisma.Decimal | null;
  entryWindowDays: number;
  context: Prisma.JsonValue;
}): EntryRule {
  if (row.entryRule === "level_cross") {
    return {
      kind: "level_cross",
      level: Number(row.entryLevel ?? 0),
      windowDays: row.entryWindowDays,
      validUntil: row.context && typeof row.context === "object" && !Array.isArray(row.context)
        && typeof row.context.entryValidUntil === "string" ? row.context.entryValidUntil : undefined,
    };
  }
  return {
    kind:
      row.entryRule === "next_open" || row.entryRule === "next_session_open"
        ? row.entryRule
        : "signal_close",
  };
}

const num = (v: number | null) => (v === null ? null : v.toFixed(6));
const date = (v: number | null) => (v === null ? null : new Date(v));

export async function resolvePendingOutcomes(
  now = Date.now(),
  options: ResolveOptions = {}
): Promise<ResolveSummary> {
  const summary: ResolveSummary = {
    examined: 0,
    resolved: 0,
    insufficient: 0,
    notTriggered: 0,
    stillPending: 0,
    errors: [],
  };
  const pending = await prisma.signalOutcome.findMany({
    where: {
      status: "PENDING",
      executionVersion: EXECUTION_VERSION,
      ...(options.source ? { source: typeof options.source === "string" ? options.source : { in: [...options.source] } } : {}),
      ...(options.origin ? { origin: options.origin } : {}),
      ...(options.horizons ? { horizon: { in: [...options.horizons] } } : {}),
    },
    orderBy: { detectedAt: "asc" },
  });
  summary.examined = pending.length;
  if (!pending.length) return summary;

  const settled = now - SETTLE_MS;
  const final = (bars: Bar[]) => bars.filter((b) => b.t + STEP_MS <= settled);
  const oldestAll = pending[0].detectedAt.getTime();
  const anyDaily = pending.some((r) => DAILY_HORIZONS.has(r.horizon));

  // Référence de marché : une lecture par passage. Les bougies journalières
  // (appel Yahoo) ne sont tirées que si un horizon en séances est en attente —
  // le cycle radar toutes les 5 min (15m/1h) n'en a pas besoin.
  let benchmark: { intraday: Bar[]; daily: Bar[] } | undefined;
  try {
    const [intraday, daily] = await Promise.all([
      loadIntradayBars(BENCHMARK_SYMBOL, "5m", oldestAll - DAY_MS, now),
      anyDaily ? spyDailyBars() : Promise.resolve([] as Bar[]),
    ]);
    benchmark = { intraday: final(intraday), daily: daily ?? [] };
  } catch (e) {
    summary.errors.push(
      `référence ${BENCHMARK_SYMBOL} indisponible (${e instanceof Error ? e.message : e})`
    );
  }

  const bySymbol = new Map<string, typeof pending>();
  for (const row of pending) {
    const list = bySymbol.get(row.symbol) ?? [];
    list.push(row);
    bySymbol.set(row.symbol, list);
  }

  for (const [symbol, rows] of bySymbol) {
    const oldest = Math.min(...rows.map((r) => r.detectedAt.getTime()));
    const needsDaily = rows.some((r) => DAILY_HORIZONS.has(r.horizon));
    let intraday: Bar[];
    let daily: Bar[] | null = [];
    try {
      [intraday, daily] = await Promise.all([
        loadIntradayBars(symbol, "5m", oldest - DAY_MS, now),
        !needsDaily
          ? Promise.resolve([] as Bar[])
          : symbol === BENCHMARK_SYMBOL
            ? spyDailyBars()
            : // 2 ans : couvre 20 séances après n'importe quel signal en attente.
              fetchDailyBars(symbol, "2y"),
      ]);
    } catch (e) {
      summary.errors.push(`${symbol}: chargement des bougies impossible (${e instanceof Error ? e.message : e})`);
      continue;
    }
    if (!daily) {
      summary.errors.push(`${symbol}: bougies journalières indisponibles`);
      daily = [];
    }

    const settledIntraday = final(intraday);
    const updates: Prisma.PrismaPromise<unknown>[] = [];
    const counted: ("resolved" | "notTriggered" | "insufficient")[] = [];
    for (const row of rows) {
      const signal: SignalInput = {
        source: row.source,
        signalId: row.signalId,
        symbol: row.symbol,
        strategyKey: row.strategyKey,
        strategyVersion: row.strategyVersion,
        direction: row.direction > 0 ? 1 : -1,
        detectedAt: row.detectedAt.getTime(),
        entry: entryRuleOf(row),
        costBps: Number(row.costBps),
        context: {},
      };
      const m = measureOutcome({
        signal,
        horizon: row.horizon as (typeof HORIZONS)[number],
        intraday: settledIntraday,
        daily,
        now: settled,
        benchmark,
      });
      if (m.status === "PENDING") {
        summary.stillPending++;
        continue;
      }
      updates.push(
        prisma.signalOutcome.update({
          where: { id: row.id },
          data: {
            status: m.status,
            entryAt: date(m.entryAt),
            entryPrice: num(m.entryPrice),
            exitAt: date(m.exitAt),
            exitPrice: num(m.exitPrice),
            grossReturnPct: num(m.grossReturnPct),
            netReturnPct: num(m.netReturnPct),
            mfePct: num(m.mfePct),
            maePct: num(m.maePct),
            benchmarkReturnPct: num(m.benchmarkReturnPct),
            detail: m.detail,
          },
        })
      );
      counted.push(
        m.status === "RESOLVED"
          ? "resolved"
          : m.status === "NOT_TRIGGERED"
            ? "notTriggered"
            : "insufficient"
      );
    }
    // Écritures par paquets : un rejeu historique résout des milliers de lignes.
    for (let i = 0; i < updates.length; i += UPDATE_CHUNK) {
      try {
        await prisma.$transaction(updates.slice(i, i + UPDATE_CHUNK));
        for (const key of counted.slice(i, i + UPDATE_CHUNK)) summary[key]++;
      } catch (e) {
        summary.errors.push(`${symbol}: écriture impossible (${e instanceof Error ? e.message : e})`);
      }
    }
  }
  return summary;
}

/** Arrondi à la bougie 5 min suivante — utilitaire pour les callers (radar). */
export function nextBarBoundary(ms: number): number {
  return Math.ceil(ms / STEP_MS) * STEP_MS;
}
