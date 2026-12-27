import { prisma } from "@/lib/db/client";
import { DEFAULT_COST_BPS, EXECUTION_VERSION } from "@/lib/outcomes/types";
import { VERSION } from "./detector";
import { compare, pairedStudy, studyEnd } from "./comparison";

// Les issues viennent exclusivement du moteur commun. Une issue absente ne doit
// pas faire disparaître une cassure du dénominateur de couverture.
export async function readComparison(since: Date, now: number) {
  const scope = { userId: null, strategyVersion: VERSION };
  const first = await prisma.opportunity.findFirst({
    where: { ...scope, filterPassed: true, detectedAt: { lte: new Date(now) }, analysis: { path: ["mode"], equals: "compare" } },
    orderBy: { detectedAt: "asc" }, select: { detectedAt: true },
  });
  const windows = [{ gte: since, lte: new Date(now) }];
  if (first) {
    const end = Date.parse(studyEnd(first.detectedAt) + "T00:00:00Z");
    // Inclure le décalage NY, puis appliquer le jour NY exact dans pairedStudy.
    windows.push({ gte: first.detectedAt, lte: new Date(Math.min(now, end + 86_400_000)) });
  }
  const OR = windows.map(detectedAt => ({ detectedAt }));
  const [signals, outcomes] = await Promise.all([
    prisma.opportunity.findMany({
      where: { ...scope, OR },
      select: { id: true, filterPassed: true, symbol: true, detectedAt: true,
        analyzedAt: true, analysis: true, analysisState: true },
    }),
    prisma.signalOutcome.findMany({
      where: {
        source: "OPPORTUNITY", origin: "LIVE", horizon: "1h",
        strategyKey: "cassure_ouverture_30m", strategyVersion: VERSION, executionVersion: EXECUTION_VERSION,
        costBps: DEFAULT_COST_BPS, OR,
      },
      select: { signalId: true, entryAt: true, status: true, netReturnPct: true },
    }),
  ]);
  const byId = new Map(outcomes.map(row => [row.signalId, row]));
  const rows = signals.map(signal => {
    const outcome = byId.get(signal.id);
    return {
      ...signal, entryAt: outcome?.entryAt ?? null, status: outcome?.status ?? "MISSING",
      net: outcome?.netReturnPct == null ? null : Number(outcome.netReturnPct),
    };
  });
  const samples = rows.flatMap(r =>
    r.detectedAt >= since && r.status === "RESOLVED" && r.entryAt && r.net !== null
      ? [{ ...r, entryAt: r.entryAt, net: r.net }] : []);
  return {
    groups: compare(samples),
    study: first ? pairedStudy(rows, first.detectedAt, now) : null,
  };
}
