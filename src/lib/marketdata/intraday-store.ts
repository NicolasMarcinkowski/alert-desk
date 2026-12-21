/**
 * Persistance des bougies 5 min (table `intraday_bars`) — la seule mémoire
 * longue des backtests intraday : Yahoo ne sert que 60 jours, le radar n'en
 * garde qu'un mois en mémoire et un redémarrage repart de zéro.
 *
 * Règles : bougies TERMINÉES uniquement (le caller filtre `t + step <= now`),
 * Decimal en base (invariant 1), idempotent (`skipDuplicates`), rétention
 * 2 ans purgée par le cron nightly.
 */

import { prisma } from "@/lib/db/client";
import type { Bar } from "./bars";

export const INTRADAY_RETENTION_DAYS = 730;

export async function saveIntradayBars(
  symbol: string,
  interval: string,
  bars: Bar[],
  provider = "yahoo",
  fetchedAt = Date.now()
): Promise<number> {
  if (!bars.length) return 0;
  const stamp = new Date(fetchedAt);
  const result = await prisma.intradayBar.createMany({
    data: bars.map((b) => ({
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
  return result.count;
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
