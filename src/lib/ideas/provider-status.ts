/**
 * Idées IA — faits lus en base pour l'état des fournisseurs (serveur).
 * Les décisions et les libellés sont dans `status.ts`, pur.
 *
 * Le lanceur sur abonnement consulte l'app toutes les cinq minutes, une fois
 * par fournisseur : chaque consultation faite avec SON jeton laisse un
 * battement `ideas-runner:<fournisseur>` dans `job_heartbeats`.
 */

import { Prisma } from "@/generated/prisma";
import { prisma } from "@/lib/db/client";
import { recordContact } from "@/lib/ops/heartbeat";
import { IDEA_PROVIDERS, isIdeaProvider, type IdeaProvider } from "./providers";
import {
  nextWindow,
  parseRunnerDeclaration,
  providerStates,
  type IdeasFacts,
  type IdeasWindow,
  type ProviderState,
  type RunFacts,
  type RunnerContact,
} from "./status";

const runnerJob = (provider: IdeaProvider) => `ideas-runner:${provider}`;

/** Trace une consultation du lanceur pour ce fournisseur. Ne fait jamais échouer la consultation. */
export function recordRunnerContact(
  provider: IdeaProvider,
  declared: unknown,
  now = Date.now()
): Promise<void> {
  const { login, loginCheckedAt, serves } = parseRunnerDeclaration(declared, now);
  return recordContact(runnerJob(provider), new Date(now), {
    login,
    loginCheckedAt: loginCheckedAt === null ? null : new Date(loginCheckedAt).toISOString(),
    providers: serves,
  });
}

type RunRow = Prisma.IdeaRunGetPayload<{ include: { _count: { select: { ideas: true } } } }>;

const runFacts = (run: RunRow): RunFacts => ({
  day: run.day,
  status: run.status,
  startedAt: run.startedAt.getTime(),
  attempts: run.attempts,
  error: run.error,
  proposed: run.proposed,
  kept: run._count.ideas,
  model: run.model,
});

export async function getIdeasFacts(): Promise<IdeasFacts> {
  const count = { _count: { select: { ideas: true } } } as const;
  const [subscribers, beats, lastRuns, lastSuccess] = await Promise.all([
    prisma.user.count({ where: { aiIdeas: true } }),
    prisma.jobHeartbeat.findMany({ where: { job: { in: IDEA_PROVIDERS.map(runnerJob) } } }),
    Promise.all(
      IDEA_PROVIDERS.map((provider) =>
        prisma.ideaRun.findFirst({ where: { provider }, orderBy: { day: "desc" }, include: count })
      )
    ),
    Promise.all(
      IDEA_PROVIDERS.map((provider) =>
        prisma.ideaRun.findFirst({
          where: { provider, status: "DONE" },
          orderBy: { day: "desc" },
          include: count,
        })
      )
    ),
  ]);

  const facts: IdeasFacts = {
    apiKey: Boolean(process.env.ANTHROPIC_API_KEY),
    subscribers,
    contacts: {},
    lastRuns: {},
    lastSuccess: {},
  };
  for (const beat of beats) {
    const provider = beat.job.split(":")[1];
    if (!isIdeaProvider(provider) || !beat.lastCallAt) continue;
    const lastSeenAt = beat.lastCallAt.getTime();
    const contact: RunnerContact = { lastSeenAt, ...parseRunnerDeclaration(beat.details, lastSeenAt) };
    facts.contacts[provider] = contact;
  }
  IDEA_PROVIDERS.forEach((provider, i) => {
    const last = lastRuns[i];
    const success = lastSuccess[i];
    if (last) facts.lastRuns[provider] = runFacts(last);
    if (success) facts.lastSuccess[provider] = runFacts(success);
  });
  return facts;
}

export interface IdeasProvidersView {
  providers: ProviderState[];
  window: IdeasWindow;
  subscribers: number;
}

/** État de chaque fournisseur et prochain créneau, pour Signaux › Idées IA, Réglages et Santé. */
export async function getIdeasProviders(now = Date.now()): Promise<IdeasProvidersView> {
  const facts = await getIdeasFacts();
  return {
    providers: providerStates(facts, now),
    window: nextWindow(now),
    subscribers: facts.subscribers,
  };
}
