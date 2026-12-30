import type { Potential } from "./potential";
/** Idées IA — lecture pour les pages (server components). */

import { prisma } from "@/lib/db/client";
import { sessionClose } from "./calendar";
import { MATCH_WINDOW_MS } from "@/lib/plans/plan";
import { getIdeasProviders } from "./provider-status";
import { IDEA_PROVIDERS, isIdeaProvider, PROVIDER_LABELS, type IdeaProvider } from "./providers";
import type { IdeasWindow, ProviderState } from "./status";

/** Les idées passées restent affichées ce nombre de jours. */
const HISTORY_DAYS = 30;

export interface IdeaView {
  id: string;
  /** Modèle auteur (« Claude », « Codex ») */
  author: string;
  /** Jour du passage qui l'a produite (yyyy-mm-dd) */
  day: string;
  symbol: string;
  direction: "CALL" | "PUT";
  entryLevel: number;
  targetSpot: number;
  stopSpot: number;
  /** yyyy-mm-dd */
  validUntil: string;
  thesis: string;
  potential: Potential | null;
  /** L'entrée est encore surveillée */
  open: boolean;
  /** L'alerte d'entrée de l'utilisateur a tiré (null s'il n'était pas inscrit) */
  triggered: boolean | null;
  /** Déclenchement assez récent pour être déclaré suivi : id de l'événement d'alerte */
  followEventId: string | null;
}

export interface IdeasOverview {
  /** Instant de la lecture (epoch ms) */
  at: number;
  /** L'utilisateur reçoit les alertes d'entrée — distinct de l'état des fournisseurs */
  subscribed: boolean;
  /** État de chaque fournisseur, connu dès avant le tout premier passage */
  providers: ProviderState[];
  /** Créneau en cours ou prochain créneau du passage */
  window: IdeasWindow;
  /** Lecture du marché et propositions écartées du dernier passage abouti de chaque auteur */
  lastAnalyses: {
    provider: IdeaProvider;
    day: string;
    summary: string | null;
    rejected: { symbol: string; reason: string }[];
  }[];
  ideas: IdeaView[];
}

const author = (provider: string) => (isIdeaProvider(provider) ? PROVIDER_LABELS[provider] : provider);

export async function getIdeas(userId: string): Promise<IdeasOverview> {
  const at = Date.now();
  const since = new Date(at - HISTORY_DAYS * 86_400_000);
  const [user, status, runs, ideas, rules] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { aiIdeas: true } }),
    getIdeasProviders(at),
    Promise.all(
      IDEA_PROVIDERS.map((provider) =>
        prisma.ideaRun.findFirst({
          where: { provider, status: "DONE" },
          orderBy: { day: "desc" },
          select: { provider: true, day: true, summary: true, rejected: true },
        })
      )
    ),
    prisma.idea.findMany({
      where: { createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.alertRule.findMany({
      where: { userId, params: { path: ["managedBy"], equals: "ideas" } },
      select: {
        params: true,
        lastTriggeredAt: true,
        events: { orderBy: { triggeredAt: "desc" }, take: 1, select: { id: true, triggeredAt: true } },
      },
    }),
  ]);

  const reports = await prisma.signalOutcome.findMany({
    where: { source: "IDEAS", origin: "LIVE", horizon: "1h",
      signalId: { in: ideas.map(i => i.id) } },
    select: { signalId: true, context: true },
  });
  const studies = new Map(reports.map(row => {
    const data = (row.context as { potential?: Potential } | null)?.potential;
    return [row.signalId, data?.version === 1 ? data : null] as const;
  }));
  const ruleOfIdea = new Map(
    rules.map((r) => [String((r.params as { ideaId?: unknown }).ideaId), r] as const)
  );
  const followSince = at - MATCH_WINDOW_MS;

  return {
    at,
    subscribed: user?.aiIdeas ?? false,
    providers: status.providers,
    window: status.window,
    lastAnalyses: runs.flatMap((run) =>
      run && isIdeaProvider(run.provider)
        ? [
            {
              provider: run.provider,
              day: run.day,
              summary: run.summary,
              rejected: Array.isArray(run.rejected)
                ? (run.rejected as { symbol: string; reason: string }[])
                : [],
            },
          ]
        : []
    ),
    ideas: ideas.map((i) => {
      const rule = ruleOfIdea.get(i.id);
      const event = rule?.events[0];
      const validUntil = i.validUntil.toISOString().slice(0, 10);
      const triggered = rule ? rule.lastTriggeredAt !== null : null;
      return {
        id: i.id,
        author: author(i.provider),
        day: i.runDay,
        symbol: i.symbol,
        direction: i.direction,
        entryLevel: Number(i.entryLevel),
        targetSpot: Number(i.targetSpot),
        stopSpot: Number(i.stopSpot),
        validUntil,
        thesis: i.thesis,
        potential: studies.get(i.id) ?? null,
        open: at < sessionClose(validUntil) && triggered !== true,
        triggered,
        followEventId:
          event && event.triggeredAt.getTime() >= followSince ? event.id : null,
      };
    }),
  };
}
