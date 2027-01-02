/**
 * Persistance des bougies 5 min (table `intraday_bars`) — la seule mémoire
 * longue des backtests intraday : Yahoo ne sert que 60 jours, le radar n'en
 * garde qu'un mois en mémoire et un redémarrage repart de zéro.
 *
 * Règles : bougies TERMINÉES uniquement (le caller filtre `t + step <= now`),
 * VALIDÉES à l'écriture (`isStorableBar` : la mesure des issues relit cette
 * table sans autre filtre), Decimal en base (invariant 1), idempotent
 * (`skipDuplicates`), rétention 2 ans purgée par le cron nightly.
 */

import { prisma } from "@/lib/db/client";
import type { Bar } from "./bars";
import { fetchIntradayBars, isStorableBar } from "./intraday-bars";
import { COMPLETE_SESSION_BAR_COUNTS, nyDay } from "./ny-time";

export const INTRADAY_RETENTION_DAYS = 730;
const STEP_MS = 5 * 60_000;
const INSERT_CHUNK = 2000;
/** Bougies terminées depuis moins de 15 min : encore susceptibles d'être corrigées par Yahoo. */
const RECENT_MS = 15 * 60_000;

export async function saveIntradayBars(
  symbol: string,
  interval: string,
  bars: Bar[],
  provider = "yahoo",
  fetchedAt = Date.now()
): Promise<number> {
  const valid = bars.filter(isStorableBar);
  if (!valid.length) return 0;
  const stamp = new Date(fetchedAt);
  // Une bougie lue juste après sa fin peut encore changer chez Yahoo (volume, clôture) : celles
  // terminées depuis moins de RECENT_MS sont réécrites à chaque lecture, les autres jamais.
  const recent = valid.filter((b) => fetchedAt - (b.t + STEP_MS) < RECENT_MS);
  // Compteur inchangé : seules les bougies NOUVELLES comptent (un second remplissage rend 0)
  const known = recent.length
    ? await prisma.intradayBar.count({
        where: { symbol, interval, t: { in: recent.map((b) => new Date(b.t)) } },
      })
    : 0;
  for (const b of recent) {
    const values = {
      open: String(b.o),
      high: String(b.h),
      low: String(b.l),
      close: String(b.c),
      volume: BigInt(Math.round(b.v)),
      provider,
      fetchedAt: stamp,
    };
    await prisma.intradayBar.upsert({
      where: { symbol_interval_t: { symbol, interval, t: new Date(b.t) } },
      create: { symbol, interval, t: new Date(b.t), ...values },
      update: values,
    });
  }
  const settled = valid.filter((b) => !recent.includes(b));
  let stored = recent.length - known;
  for (let i = 0; i < settled.length; i += INSERT_CHUNK) {
    const result = await prisma.intradayBar.createMany({
      data: settled.slice(i, i + INSERT_CHUNK).map((b) => ({
        symbol,
        interval,
        t: new Date(b.t),
        open: String(b.o),
        high: String(b.h),
        low: String(b.l),
        close: String(b.c),
        volume: BigInt(Math.round(b.v)),
        provider,
        fetchedAt: stamp,
      })),
      skipDuplicates: true,
    });
    stored += result.count;
  }
  return stored;
}

/** Bougies [from, to] triées par t croissant, converties en nombres. */
export async function loadIntradayBars(
  symbol: string,
  interval: string,
  fromMs: number,
  toMs: number
): Promise<Bar[]> {
  const rows = await prisma.intradayBar.findMany({
    where: { symbol, interval, t: { gte: new Date(fromMs), lte: new Date(toMs) } },
    orderBy: { t: "asc" },
  });
  return rows.map((r) => ({
    t: r.t.getTime(),
    o: Number(r.open),
    h: Number(r.high),
    l: Number(r.low),
    c: Number(r.close),
    v: Number(r.volume),
  }));
}

export async function pruneIntradayBars(
  retentionDays = INTRADAY_RETENTION_DAYS,
  now = Date.now()
): Promise<number> {
  const cutoff = new Date(now - retentionDays * 86_400_000);
  const result = await prisma.intradayBar.deleteMany({ where: { t: { lt: cutoff } } });
  return result.count;
}

export type BackfillResult =
  | { fetched: number; stored: number }
  | { error: string };

/**
 * Remplissage historique : tire `range` de bougies 5 min par symbole (Yahoo
 * plafonne à 60 jours) et les persiste. Idempotent — relançable sans risque.
 * Passe par le transport partagé (limiteur + disjoncteur).
 */
export async function backfillIntradayBars(
  symbols: readonly string[],
  range = "60d",
  now = Date.now()
): Promise<Record<string, BackfillResult>> {
  const results: Record<string, BackfillResult> = {};
  for (const symbol of symbols) {
    try {
      const bars = await fetchIntradayBars(symbol, "5m", range);
      if (!bars) {
        results[symbol] = { error: "source indisponible" };
        continue;
      }
      const completed = bars.filter((b) => b.t + STEP_MS <= now);
      const stored = await saveIntradayBars(symbol, "5m", completed, "yahoo", now);
      results[symbol] = { fetched: completed.length, stored };
    } catch (e) {
      results[symbol] = { error: e instanceof Error ? e.message : String(e) };
    }
  }
  return results;
}

export interface IntradayCoverage {
  symbol: string;
  bars: number;
  sessions: number;
  /** Séances dont le nombre de bougies n'est ni 78 (complète) ni 42/43 (demi-séance). */
  incompleteSessions: number;
  latest: Date | null;
}

/**
 * Couverture par symbole sur `days` jours, séance en cours exclue — sert au
 * contrôle de qualité (un trou = issues en INSUFFICIENT_DATA plus tard).
 */
export async function intradayCoverage(
  days = 30,
  now = Date.now()
): Promise<IntradayCoverage[]> {
  const since = new Date(now - days * 86_400_000);
  const rows = await prisma.$queryRaw<
    { symbol: string; day: Date; n: bigint; latest: Date }[]
  >`
    SELECT symbol,
           date_trunc('day', t AT TIME ZONE 'UTC' AT TIME ZONE 'America/New_York') AS day,
           count(*) AS n,
           max(t) AS latest
    FROM app.intraday_bars
    WHERE interval = '5m' AND t >= ${since}
    GROUP BY 1, 2`;
  const today = nyDay(now);
  // La fenêtre commence au milieu d'une journée : cette première séance est
  // coupée par construction, elle ne doit pas passer pour incomplète.
  const boundaryDay = nyDay(since.getTime());
  const bySymbol = new Map<string, IntradayCoverage>();
  for (const row of rows) {
    const cov =
      bySymbol.get(row.symbol) ??
      { symbol: row.symbol, bars: 0, sessions: 0, incompleteSessions: 0, latest: null };
    if (!cov.latest || row.latest > cov.latest) cov.latest = row.latest;
    const day = row.day.toISOString().slice(0, 10);
    if (day !== boundaryDay) {
      const n = Number(row.n);
      cov.bars += n;
      if (day !== today) {
        cov.sessions++;
        if (!COMPLETE_SESSION_BAR_COUNTS.has(n)) cov.incompleteSessions++;
      }
    }
    bySymbol.set(row.symbol, cov);
  }
  return [...bySymbol.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}
