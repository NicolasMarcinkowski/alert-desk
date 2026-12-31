import { EXECUTION_VERSION } from "@/lib/outcomes/types";
import { prisma } from "@/lib/db/client";
import { scoreIdeas } from "./score";

export async function ideaScores() {
  const [results, regimes] = await Promise.all([
    prisma.ideaTracking.findMany({
      include: { idea: { select: {
        provider: true, symbol: true, runDay: true, direction: true,
        run: { select: { promptVersion: true } },
      } } },
      orderBy: { idea: { createdAt: "desc" } },
    }),
    prisma.signalOutcome.findMany({
      where: { source: "IDEAS", origin: "LIVE", horizon: "1h", executionVersion: EXECUTION_VERSION },
      select: { signalId: true, regime: true, grossReturnPct:true, direction:true, benchmarkReturnPct:true },
    }),
  ]);
  const byId = new Map(regimes.map(r => [r.signalId, r]));
  const rows = results.map(r => {
    const lab = byId.get(r.ideaId);
    return {
    targetProgress: r.targetProgress == null ? null : Number(r.targetProgress),
    excessHour: lab?.grossReturnPct != null && lab.benchmarkReturnPct != null
      ? Number(lab.grossReturnPct) - lab.direction * Number(lab.benchmarkReturnPct) : null,
    provider: r.idea.provider, symbol: r.idea.symbol, regime: lab?.regime ?? "UNKNOWN",
    prompt: r.idea.run.promptVersion, version: r.version, origin: r.origin,
    state: r.state, optionState: r.optionState,
    entered: r.entryAt !== null, exitAt: r.exitAt?.getTime() ?? null,
    netPct: r.netPct === null ? null : Number(r.netPct),
    sellAt: r.sellAt?.getTime() ?? null, optionNet: r.optionNet === null ? null : Number(r.optionNet),
    };
  });
  return {
    summary: scoreIdeas(rows), bySymbol: scoreIdeas(rows, "symbol"),
    byRegime: scoreIdeas(rows, "regime"), recent: results.slice(0, 60),
  };
}
