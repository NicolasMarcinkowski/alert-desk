/**
 * Lectures pour les pages : classement des règles et recommandations.
 * (Server components — importe prisma.)
 */

import { prisma } from "@/lib/db/client";
import type { Evidence, RuleStudy } from "./types";

/** Études triées : validées par rang, puis en observation par rang, puis le reste. */
export async function getRuleStudies(): Promise<RuleStudy[]> {
  const rows = await prisma.ruleStudyRecord.findMany();
  const order = { VALIDEE: 0, EN_OBSERVATION: 1, NON_CONCLUANTE: 2 } as const;
  return rows
    .map((r) => r.payload as unknown as RuleStudy)
    .sort(
      (a, b) =>
        order[a.verdict] - order[b.verdict] ||
        (a.rank ?? 1e9) - (b.rank ?? 1e9) ||
        (b.overall.edgeR ?? -1e9) - (a.overall.edgeR ?? -1e9)
    );
}

export interface Recommendation {
  id: string;
  symbol: string;
  ruleKey: string;
  direction: "CALL" | "PUT";
  /** SIGNALED = à prendre à la prochaine ouverture ; ACTIVE = position suivie. */
  state: string;
  signalDay: string;
  entry: number;
  stop: number;
  target1: number;
  timeStopDays: number;
  riskPct: number;
  optionAdvice: string;
  evidence: Evidence | null;
}

/**
 * Recommandations en cours : signaux émis par une règle VALIDÉE au moment du
 * signal, pas encore résolus. Les plus récents d'abord, puis par rang.
 */
export async function getRecommendations(limit = 12): Promise<Recommendation[]> {
  const rows = await prisma.setup.findMany({
    where: { recommended: true, state: { in: ["SIGNALED", "ACTIVE"] } },
    orderBy: [{ signalDay: "desc" }, { signaledAt: "desc" }],
    take: limit,
  });
  return rows
    .map((s) => ({
      id: s.id,
      symbol: s.symbol,
      ruleKey: s.strategy,
      direction: s.direction,
      state: s.state,
      signalDay: s.signalDay,
      entry: Number(s.entry),
      stop: Number(s.stop),
      target1: Number(s.target1),
      timeStopDays: s.timeStopDays,
      riskPct: Number(s.riskPct),
      optionAdvice: s.optionAdvice,
      evidence: (s.evidence as unknown as Evidence | null) ?? null,
    }))
    .sort(
      (a, b) =>
        b.signalDay.localeCompare(a.signalDay) ||
        (a.evidence?.rank ?? 1e9) - (b.evidence?.rank ?? 1e9)
    );
}
