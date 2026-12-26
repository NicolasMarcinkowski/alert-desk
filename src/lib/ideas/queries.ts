/** Idées IA — lecture pour les pages (server components). */

import { prisma } from "@/lib/db/client";
import { nyDay } from "@/lib/marketdata/ny-time";
import { MATCH_WINDOW_MS } from "@/lib/plans/plan";
import { IDEA_PROVIDERS, isIdeaProvider, PROVIDER_LABELS } from "./providers";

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
  /** L'entrée est encore surveillée */
  open: boolean;
  /** L'alerte d'entrée de l'utilisateur a tiré (null s'il n'était pas inscrit) */
  triggered: boolean | null;
  /** Déclenchement assez récent pour être déclaré suivi : id de l'événement d'alerte */
  followEventId: string | null;
}

export interface IdeasOverview {
  /** La clé d'API du modèle est configurée sur le serveur */
  available: boolean;
  /** L'utilisateur reçoit les alertes d'entrée */
  subscribed: boolean;
  /** Dernier passage de chaque auteur qui en a fait un */
  lastRuns: {
    author: string;
    model: string;
    day: string;
    status: "PENDING" | "DONE" | "REFUSED" | "ERROR";
    summary: string | null;
    proposed: number;
    kept: number;
    rejected: { symbol: string; reason: string }[];
    error: string | null;
  }[];
  ideas: IdeaView[];
}

const author = (provider: string) => (isIdeaProvider(provider) ? PROVIDER_LABELS[provider] : provider);

export async function getIdeas(userId: string): Promise<IdeasOverview> {
  const since = new Date(Date.now() - HISTORY_DAYS * 86_400_000);
  const [user, runs, ideas, rules] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { aiIdeas: true } }),
    Promise.all(
      IDEA_PROVIDERS.map((provider) =>
        prisma.ideaRun.findFirst({
          where: { provider },
          orderBy: { day: "desc" },
          include: { _count: { select: { ideas: true } } },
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

  const ruleOfIdea = new Map(
    rules.map((r) => [String((r.params as { ideaId?: unknown }).ideaId), r] as const)
  );
  const today = nyDay(Date.now());
  const followSince = Date.now() - MATCH_WINDOW_MS;

  return {
    available: Boolean(process.env.ANTHROPIC_API_KEY) || runs.some((r) => r !== null),
    subscribed: user?.aiIdeas ?? false,
    lastRuns: runs.flatMap((run) =>
      run
        ? [
            {
              author: author(run.provider),
              model: run.model,
              day: run.day,
              status: run.status,
              summary: run.summary,
              proposed: run.proposed,
              kept: run._count.ideas,
              rejected: Array.isArray(run.rejected)
                ? (run.rejected as { symbol: string; reason: string }[])
                : [],
              error: run.error,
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
        open: validUntil >= today && triggered !== true,
        triggered,
        followEventId:
          event && event.triggeredAt.getTime() >= followSince ? event.id : null,
      };
    }),
  };
}
