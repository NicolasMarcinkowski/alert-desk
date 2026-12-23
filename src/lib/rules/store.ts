/**
 * Exécution et stockage de l'étude des règles (table `rule_studies`).
 * Tire dix ans de bougies journalières pour l'univers, lance l'étude pure
 * (`study.ts`) en rendant la main régulièrement, puis remplace les résultats
 * d'un bloc. Appelée par le cron nightly et par `POST /api/admin/rules-study`.
 */

import { Prisma } from "@/generated/prisma";
import { prisma } from "@/lib/db/client";
import { completedBars } from "@/lib/marketdata/bar-series";
import { fetchDailyBars } from "@/lib/marketdata/bars";
import { ALL_RULES, RULES_UNIVERSE } from "./all";
import { runStudy, type SymbolSeries } from "./study";
import type { Evidence, RuleStudy } from "./types";

export const STUDY_RANGE = "10y";

export interface StudyRunSummary {
  rules: number;
  symbols: number;
  bars: number;
  validated: string[];
  observation: string[];
  durationMs: number;
  errors: string[];
}

export async function runRuleStudies(): Promise<StudyRunSummary> {
  const started = Date.now();
  const errors: string[] = [];
  const series: SymbolSeries[] = [];
  for (const u of RULES_UNIVERSE) {
    const bars = await fetchDailyBars(u.symbol, STUDY_RANGE);
    if (!bars) {
      errors.push(`${u.symbol}: historique indisponible`);
      continue;
    }
    series.push({ ...u, bars: completedBars(bars) });
  }
  const summary: StudyRunSummary = {
    rules: 0,
    symbols: series.length,
    bars: series.reduce((n, s) => n + s.bars.length, 0),
    validated: [],
    observation: [],
    durationMs: 0,
    errors,
  };
  const spy = series.find((s) => s.symbol === "SPY");
  // Une étude sur un univers amputé changerait les verdicts : on garde l'ancienne.
  if (!spy || series.length < RULES_UNIVERSE.length - 2) {
    errors.push("étude annulée : historique incomplet, verdicts précédents conservés");
    summary.durationMs = Date.now() - started;
    return summary;
  }

  const studies = await runStudy(ALL_RULES, series, spy.bars, {
    // Le calcul est synchrone : sans ces pauses il gèlerait le moteur
    // d'alertes et le flux SSE pendant plusieurs secondes.
    pause: () => new Promise((resolve) => setImmediate(resolve)),
  });
  const computedAt = new Date();
  // Ancienneté du verdict : conservée tant qu'il ne change pas. Le recalcul
  // nocturne consulte l'échantillon final chaque jour ; la date depuis laquelle
  // une règle est validée, et les résultats réels des recommandations émises
  // depuis, sont la seule validation réellement prospective.
  const previous = await loadStudyMap();
  for (const study of studies) {
    const before = previous.get(study.key);
    study.verdictSince =
      before && before.verdict === study.verdict && before.verdictSince
        ? before.verdictSince
        : computedAt.toISOString();
  }
  await prisma.$transaction([
    prisma.ruleStudyRecord.deleteMany({
      where: { key: { notIn: studies.map((s) => s.key) } },
    }),
    ...studies.map((s) => {
      const payload = s as unknown as Prisma.InputJsonValue;
      return prisma.ruleStudyRecord.upsert({
        where: { key: s.key },
        create: { key: s.key, computedAt, payload },
        update: { computedAt, payload },
      });
    }),
  ]);
  summary.rules = studies.length;
  summary.validated = studies.filter((s) => s.verdict === "VALIDEE").map((s) => s.key);
  summary.observation = studies.filter((s) => s.verdict === "EN_OBSERVATION").map((s) => s.key);
  summary.durationMs = Date.now() - started;
  return summary;
}

export async function loadStudyMap(): Promise<Map<string, RuleStudy>> {
  const rows = await prisma.ruleStudyRecord.findMany();
  return new Map(rows.map((r) => [r.key, r.payload as unknown as RuleStudy]));
}

/** Preuve figée sur un signal au moment où il est émis. */
export function evidenceOf(study: RuleStudy): Evidence {
  return {
    ruleKey: study.key,
    label: study.label,
    verdict: study.verdict,
    rank: study.rank,
    n: study.overall.n,
    expectancyR: study.overall.expectancyR,
    winRate: study.overall.winRate,
    edgeR: study.overall.edgeR,
    studiedTo: study.to,
  };
}
