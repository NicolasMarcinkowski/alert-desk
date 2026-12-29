import { realizedUsd } from "./realized";
import { prisma } from "@/lib/db/client";
import { isIdeaProvider, PROVIDER_LABELS } from "./providers";

export async function followedResults(userId: string) {
  const events = await prisma.alertEvent.findMany({
    where: { rule: { userId, params: { path: ["managedBy"], equals: "ideas" } } },
    select: { id: true, rule: { select: { params: true } } },
  });
  const links = new Map<string, string>();
  for (const event of events) {
    const id = (event.rule.params as { ideaId?: unknown })?.ideaId;
    if (typeof id === "string") links.set(event.id, id);
  }
  if (!links.size) return [];
  const plans = await prisma.tradePlan.findMany({
    where: { userId, origin: "ALERT", originId: { in: [...links.keys()] } },
    select: {
      originId: true, symbol: true, putCall: true,
      roundTrip: { select: {
        status: true, realizedPnl: true, commissions: true, pnlConfirmed: true,
        account: { select: { userId: true, broker: true } },
        instrument: { select: { currency: true } },
        executions: { select: { commissionCurrency: true, commission: true, ibkrCodes: true } },
      } },
    },
  });
  const ideas = await prisma.idea.findMany({
    where: { id: { in: [...links.values()] } },
    select: { id: true, symbol: true, direction: true, provider: true, run: { select: { promptVersion: true } } },
  });
  const byId = new Map(ideas.map(i => [i.id, i]));
  const groups = new Map<string, { label: string; total: number; closed: number; net: number; wins: number }>();
  for (const plan of plans) {
    const idea = byId.get(links.get(plan.originId!)!);
    if (!idea || !isIdeaProvider(idea.provider) || idea.symbol !== plan.symbol || idea.direction !== plan.putCall) continue;
    const label = PROVIDER_LABELS[idea.provider] + " v" + idea.run.promptVersion;
    const group = groups.get(label) ?? { label, total: 0, closed: 0, net: 0, wins: 0 };
    groups.set(label, group);
    group.total++;
    const net = realizedUsd(userId, plan.roundTrip);
    if (net === null) continue;
    group.closed++;
    group.net += net;
    if (net > 0) group.wins++;
  }
  return [...groups.values()].sort((a,b) => a.label.localeCompare(b.label));
}
