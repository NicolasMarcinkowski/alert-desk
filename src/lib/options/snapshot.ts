/**
 * Capture nightly des métriques options en base + lecture de l'IV rank.
 *
 * La capture lit getOptionsAnalysis (cache 30 min, null si Yahoo indispo) et
 * upsert par (symbol, dataDate) — idempotente, re-jouable. Fail-loud : chaque
 * symbole en échec est listé, jamais avalé (une stratégie muette sans trace
 * n'est pas pilotable — verdict de la revue).
 *
 * L'IV rank ne devient significatif qu'après ~60 séances d'accumulation :
 * en dessous, il est null et les seuils absolus des stratégies s'appliquent.
 */

import { prisma } from "@/lib/db/client";
import { getOptionsAnalysis } from "@/lib/marketdata/options-chain";
import { percentileRank } from "./iv-rank";

/** Historique max considéré (≈ 1 an de bourse). */
const RANK_WINDOW = 252;
/** Échantillon minimal avant de publier un rang. */
const MIN_SAMPLES = 60;

export interface SnapshotSummary {
  captured: string[];
  failed: string[];
}

function dec(v: number | null): string | null {
  return v === null || !Number.isFinite(v) ? null : v.toFixed(6);
}

/** Capture les métriques options du jour de bourse écoulé pour `symbols`. */
export async function captureOptionsSnapshots(
  symbols: string[]
): Promise<SnapshotSummary> {
  const summary: SnapshotSummary = { captured: [], failed: [] };

  for (const symbol of symbols) {
    const analysis = await getOptionsAnalysis(symbol);
    if (!analysis) {
      summary.failed.push(`${symbol}: analyse options indisponible (Yahoo)`);
      continue;
    }
    // Date de la DONNÉE (regularMarketTime Yahoo) — au cron de 08h Paris,
    // c'est la séance de la veille ; un re-run du week-end écrase la même
    // ligne au lieu d'en créer une fausse.
    const dataDate = analysis.dataDate;
    const data = {
      spot: analysis.spot.toFixed(6),
      expiry: analysis.expiry,
      atmIv: dec(analysis.atmIv),
      totalGex: analysis.totalGex.toFixed(4),
      gammaFlip: dec(analysis.gammaFlip),
      putCallOi: analysis.putCallRatioOi?.toFixed(4) ?? null,
      putCallVol: analysis.putCallRatioVol?.toFixed(4) ?? null,
      callWall: dec(analysis.callWall),
      putWall: dec(analysis.putWall),
      maxPain: dec(analysis.maxPain),
    };
    await prisma.optionsSnapshot.upsert({
      where: { symbol_dataDate: { symbol, dataDate } },
      create: { symbol, dataDate, ...data },
      update: data,
    });
    summary.captured.push(`${symbol} (${dataDate})`);
  }
  return summary;
}

export interface IvRankInfo {
  /** Rang percentile 0–100 de l'IV ATM la plus récente sur ~1 an. */
  rank: number;
  samples: number;
}

/**
 * IV rank du symbole — null tant que l'historique est insuffisant
 * (< 60 séances) ou que l'IV la plus récente est absente.
 */
export async function ivRankFor(symbol: string): Promise<IvRankInfo | null> {
  const rows = await prisma.optionsSnapshot.findMany({
    where: { symbol, atmIv: { not: null } },
    orderBy: { dataDate: "desc" },
    take: RANK_WINDOW,
    select: { atmIv: true },
  });
  if (rows.length < MIN_SAMPLES) return null;
  const values = rows.map((r) => Number(r.atmIv));
  const latest = values[0];
  const rank = percentileRank(values, latest);
  return rank === null ? null : { rank, samples: rows.length };
}
