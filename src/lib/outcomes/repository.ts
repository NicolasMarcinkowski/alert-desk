/**
 * I/O des issues de signaux (table `signal_outcomes`) :
 *  - `registerSignal` : un moteur (radar ou setups) déclare un signal → une
 *    ligne PENDING par horizon, régime figé à la détection ; idempotent ;
 *  - `resolvePendingOutcomes` : relit les PENDING, charge les bougies
 *    persistées + journalières et applique la mesure pure. Appelé par le cron
 *    nightly (et librement par le worker radar pour les horizons intraday).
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
  type SignalInput,
} from "./types";

const DAY_MS = 86_400_000;
const DAILY_HORIZONS = new Set<string>(["1d", "5d", "20d"]);
const SPY_CACHE_MAX_AGE_MS = 6 * 60 * 60_000;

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

/**
 * Déclare un signal : crée les lignes PENDING manquantes (une par horizon).
 * `spyDaily` = bougies journalières SPY disponibles au moment du signal (null →
 * régime UNKNOWN, jamais deviné). Retourne le nombre de lignes créées.
 */
export async function registerSignal(
  input: SignalInput,
  spyDaily: Bar[] | null
): Promise<number> {
  const regime = spyDaily ? classifyRegime(spyDaily, input.detectedAt) : "UNKNOWN";
  const level = input.entry.kind === "level_cross" ? input.entry.level : null;
  const windowDays = input.entry.kind === "level_cross" ? input.entry.windowDays : 0;
  const result = await prisma.signalOutcome.createMany({
    data: HORIZONS.map((horizon) => ({
      source: input.source,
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
      context: input.context as Prisma.InputJsonValue,
    })),
    skipDuplicates: true,
  });
  return result.count;
}

export interface ResolveSummary {
  examined: number;
  resolved: number;
  insufficient: number;
  notTriggered: number;
  stillPending: number;
  errors: string[];
}

function entryRuleOf(row: {
  entryRule: string;
  entryLevel: Prisma.Decimal | null;
  entryWindowDays: number;
}): EntryRule {
  if (row.entryRule === "level_cross") {
    return {
      kind: "level_cross",
      level: Number(row.entryLevel ?? 0),
      windowDays: row.entryWindowDays,
    };
  }
  return { kind: row.entryRule === "next_open" ? "next_open" : "signal_close" };
}

const num = (v: number | null) => (v === null ? null : v.toFixed(6));
const date = (v: number | null) => (v === null ? null : new Date(v));

export async function resolvePendingOutcomes(
  now = Date.now(),
  options: { source?: "RADAR" | "SETUPS"; horizons?: readonly string[] } = {}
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
      ...(options.source ? { source: options.source } : {}),
      ...(options.horizons ? { horizon: { in: [...options.horizons] } } : {}),
    },
    orderBy: { detectedAt: "asc" },
  });
  summary.examined = pending.length;
  if (!pending.length) return summary;

  const bySymbol = new Map<string, typeof pending>();
  for (const row of pending) {
    const list = bySymbol.get(row.symbol) ?? [];
    list.push(row);
    bySymbol.set(row.symbol, list);
  }

  for (const [symbol, rows] of bySymbol) {
    const oldest = Math.min(...rows.map((r) => r.detectedAt.getTime()));
    // Les bougies journalières (un appel Yahoo) ne servent qu'aux horizons en
    // séances : le cycle radar toutes les 5 min (15m/1h) ne doit pas les tirer.
    const needsDaily = rows.some((r) => DAILY_HORIZONS.has(r.horizon));
    let intraday: Bar[];
    let daily: Bar[] | null = [];
    try {
      [intraday, daily] = await Promise.all([
        loadIntradayBars(symbol, "5m", oldest - DAY_MS, now),
        // 2 ans : couvre 20 séances après n'importe quel signal en attente.
        needsDaily ? fetchDailyBars(symbol, "2y") : Promise.resolve([] as Bar[]),
      ]);
    } catch (e) {
      summary.errors.push(`${symbol}: chargement des bougies impossible (${e instanceof Error ? e.message : e})`);
      continue;
    }
    if (!daily) {
      summary.errors.push(`${symbol}: bougies journalières indisponibles`);
      daily = [];
    }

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
        intraday,
        daily,
        now,
      });
      if (m.status === "PENDING") {
        summary.stillPending++;
        continue;
      }
      try {
        await prisma.signalOutcome.update({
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
            detail: m.detail,
          },
        });
        if (m.status === "RESOLVED") summary.resolved++;
        else if (m.status === "NOT_TRIGGERED") summary.notTriggered++;
        else summary.insufficient++;
      } catch (e) {
        summary.errors.push(`${symbol} ${row.horizon}: écriture impossible (${e instanceof Error ? e.message : e})`);
      }
    }
  }
  return summary;
}

/** Arrondi à la bougie 5 min suivante — utilitaire pour les callers (radar). */
export function nextBarBoundary(ms: number): number {
  return Math.ceil(ms / STEP_MS) * STEP_MS;
}
