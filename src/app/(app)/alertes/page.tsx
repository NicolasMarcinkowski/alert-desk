import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { getHeaderStats } from "@/lib/db/queries";
import { PageTitle } from "@/components/ui/PagePlaceholder";
import {
  AlertsPanel,
  type AlertEventView,
  type AlertRuleView,
  type PositionOption,
} from "@/components/alerts/AlertsPanel";
import { formatOptionName } from "@/lib/utils/format";
import { MATCH_WINDOW_MS } from "@/lib/plans/plan";

export const dynamic = "force-dynamic";

export default async function AlertesPage() {
  const session = await auth();
  const userId = session!.user.id;

  const [rules, events, positions, channelCount, { baseCurrency }] = await Promise.all([
    prisma.alertRule.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      include: { instrument: true },
    }),
    prisma.alertEvent.findMany({
      where: { rule: { userId } },
      orderBy: { triggeredAt: "desc" },
      take: 20,
      include: { rule: { select: { symbol: true, params: true } } },
    }),
    prisma.position.findMany({
      where: { account: { userId } },
      include: { instrument: true },
    }),
    prisma.notificationChannel.count({ where: { userId, enabled: true } }),
    getHeaderStats(userId),
  ]);

  // Les alertes de sortie d'un plan suivi et les alertes d'entrée des idées IA
  // se gèrent depuis leur écran (accueil, Signaux › Idées IA)
  const managedBy = (params: unknown) =>
    (params as { managedBy?: unknown } | null)?.managedBy;
  const ownRules = rules.filter(
    (r) => managedBy(r.params) !== "plans" && managedBy(r.params) !== "ideas"
  );
  const ideaIds = events.flatMap((e) =>
    managedBy(e.rule.params) === "ideas"
      ? [String((e.rule.params as { ideaId?: unknown }).ideaId)]
      : []
  );
  const ideas = ideaIds.length
    ? await prisma.idea.findMany({ where: { id: { in: ideaIds } } })
    : [];
  const ideaOf = new Map(ideas.map((i) => [i.id, i]));
  const followSince = new Date().getTime() - MATCH_WINDOW_MS;

  const ruleViews: AlertRuleView[] = ownRules.map((r) => ({
    id: r.id,
    type: r.type,
    label: r.instrument
      ? r.instrument.secType === "OPT"
        ? formatOptionName(r.instrument)
        : r.instrument.symbol
      : (r.symbol ?? "?"),
    threshold: Number(r.threshold),
    state: r.state,
    rearmMode: r.rearmMode,
    cooldownSeconds: r.cooldownSeconds,
    lastTriggeredAt: r.lastTriggeredAt?.toISOString() ?? null,
    notifyTelegram: r.notifyTelegram,
    notifyDiscord: r.notifyDiscord,
    params:
      r.params && typeof r.params === "object" && !Array.isArray(r.params)
        ? (r.params as { period?: number; fast?: number; slow?: number })
        : null,
  }));

  // Suivable : déclenchement récent d'une règle sur un titre, hors sorties de
  // plan ; pour une idée IA, la fenêtre est pré-remplie avec son plan.
  const followOf = (e: (typeof events)[number]): AlertEventView["follow"] => {
    if (
      !e.rule.symbol ||
      e.triggeredAt.getTime() < followSince ||
      managedBy(e.rule.params) === "plans"
    ) {
      return null;
    }
    const idea = ideaOf.get(String((e.rule.params as { ideaId?: unknown } | null)?.ideaId));
    return {
      origin: "ALERT",
      originId: e.id,
      symbol: e.rule.symbol,
      ...(idea && {
        putCall: idea.direction,
        targetSpot: Number(idea.targetSpot),
        stopSpot: Number(idea.stopSpot),
      }),
    };
  };

  const eventViews: AlertEventView[] = events.map((e) => ({
    id: e.id,
    triggeredAt: e.triggeredAt.toISOString(),
    message: e.message,
    deliveries: e.deliveries as AlertEventView["deliveries"],
    follow: followOf(e),
  }));

  const positionOptions: PositionOption[] = positions.map((p) => ({
    instrumentId: p.instrumentId,
    label:
      p.instrument.secType === "OPT"
        ? formatOptionName(p.instrument)
        : p.instrument.symbol,
  }));

  const activeCount = ownRules.filter((r) => r.state !== "DISABLED").length;
  const pausedCount = ownRules.length - activeCount;

  return (
    <div>
      <PageTitle
        title="Alertes"
        subtitle={`${activeCount} active${activeCount > 1 ? "s" : ""} · ${pausedCount} en pause · ${events.length} déclenchement${events.length > 1 ? "s" : ""} récents — évaluées côté serveur, notifie même navigateur fermé`}
      />
      <AlertsPanel
        rules={ruleViews}
        events={eventViews}
        positions={positionOptions}
        hasChannel={channelCount > 0}
        baseCurrency={baseCurrency}
      />
    </div>
  );
}
