/**
 * Opportunités — envoi des cassures publiques confirmées aux abonnés (serveur).
 *
 * Chaque envoi (cassure, abonné, canal) est RÉSERVÉ dans `opportunity_deliveries`
 * avant la tentative : la clé primaire fait qu'une reprise ou un second
 * passage ne renvoie jamais le même message. Les canaux partent en parallèle,
 * un canal lent ou en panne ne retarde pas l'autre. Aucune attente d'un avis
 * IA : l'envoi ne dépend que du filtre local et de la confirmation à +1 min.
 *
 * Issue inconnue, jamais renvoyée : délai dépassé, coupure ou erreur 5xx du
 * service, et processus interrompu entre la réservation et la réponse (la
 * ligne reste PENDING). L'abonnement au Radar n'inscrit personne ici.
 */

import { prisma } from "@/lib/db/client";
import { sendDiscord } from "@/lib/notify/discord";
import { userChannels } from "@/lib/notify/dispatch";
import { sendTelegram } from "@/lib/notify/telegram";
import {
  afterAttempt,
  channelDelays,
  type Channel,
  type ChannelDelays,
  type DeliveryStatus,
} from "./delivery";

const SEND = { telegram: sendTelegram, discord: sendDiscord };

export interface Subscriber {
  id: string;
  opportunityTelegram: boolean;
  opportunityDiscord: boolean;
  /** Veut aussi l'avis IA en second message Discord (suppose la case Discord) */
  opportunityAdviceDiscord?: boolean;
}

/** Abonnés aux cassures publiques, sur l'un ou l'autre canal, parmi les comptes encore autorisés. */
export function breakoutSubscribers(allowedEmails: string[]): Promise<Subscriber[]> {
  return prisma.user.findMany({
    where: {
      OR: [{ opportunityTelegram: true }, { opportunityDiscord: true }],
      email: { in: allowedEmails, mode: "insensitive" },
    },
    select: { id: true, opportunityTelegram: true, opportunityDiscord: true, opportunityAdviceDiscord: true },
  });
}

async function discordOff(userId: string): Promise<boolean> {
  const route = await prisma.notificationRoute.findUnique({
    where: { userId_category: { userId, category: "opportunities" } },
    select: { mode: true },
  });
  return route?.mode === "OFF";
}

async function deliver(
  opportunityId: string,
  userId: string,
  channel: Channel | "discord-advice",
  target: string | null,
  text: string,
  confirmedAt: number
): Promise<DeliveryStatus | null> {
  const key = { opportunityId_userId_channel: { opportunityId, userId, channel } };
  const attemptedAt = new Date(Date.now());
  const { count } = await prisma.opportunityDelivery.createMany({
    skipDuplicates: true,
    data: [{
      opportunityId, userId, channel,
      status: target ? "PENDING" : "UNCONFIGURED",
      confirmedAt: new Date(confirmedAt),
      attemptedAt: target ? attemptedAt : null,
    }],
  });
  // Déjà réservé par un autre passage : ne rien renvoyer
  if (!count) return null;
  if (!target) return "UNCONFIGURED";

  let attempts = 0;
  for (;;) {
    attempts++;
    const result = await SEND[channel === "telegram" ? "telegram" : "discord"](target, text);
    const next = afterAttempt(result, attempts);
    if ("retryInMs" in next) {
      await new Promise((r) => setTimeout(r, next.retryInMs));
      continue;
    }
    await prisma.opportunityDelivery.update({
      where: key,
      data: {
        status: next.status,
        attempts,
        httpStatus: result.status ?? null,
        acceptedAt: next.status === "ACCEPTED" ? new Date(Date.now()) : null,
      },
    });
    return next.status;
  }
}

/**
 * Envoie le message d'une cassure PUBLIQUE à ses abonnés. Une fiche privée
 * (alerte personnelle) est refusée ici : elle a ses propres canaux et son
 * seuil ne doit jamais sortir dans un message commun.
 */
export async function sendBreakout(
  opportunityId: string,
  subscribers: readonly Subscriber[],
  text: string,
  confirmedAt: number
): Promise<void> {
  const row = await prisma.opportunity.findUnique({
    where: { id: opportunityId },
    select: { userId: true },
  });
  if (!row || row.userId !== null) return;
  const results = await Promise.allSettled(
    subscribers.map(async (sub) => {
      const wanted: Channel[] = [];
      if (sub.opportunityTelegram) wanted.push("telegram");
      if (sub.opportunityDiscord) wanted.push("discord");
      const channels = await userChannels(sub.id, "opportunities");
      const off = await discordOff(sub.id);
      return Promise.allSettled(
        // Catégorie désactivée dans Réglages : silence, aucun envoi n'est même réservé
        wanted.filter((channel) => !(channel === "discord" && off)).map((channel) => {
          const config = channels[channel];
          const target = config && "target" in config ? config.target : null;
          return deliver(opportunityId, sub.id, channel, target, text, confirmedAt);
        })
      );
    })
  );
  const statuses = results.flatMap((r) =>
    r.status === "fulfilled" ? r.value.map((v) => (v.status === "fulfilled" ? v.value : "UNKNOWN")) : ["UNKNOWN"]
  );
  // Un canal non configuré est un choix visible à l'écran, pas un incident à journaliser
  const missed = statuses.filter((s) => s !== null && s !== "ACCEPTED" && s !== "UNCONFIGURED").length;
  if (missed) console.warn(`[opportunités] ${missed} envoi(s) non accepté(s)`);
}

/**
 * Second message Discord : l'avis IA d'une cassure publique qui vient d'être
 * notifiée, aux seuls abonnés Discord qui ont AUSSI coché cette préférence.
 * Même réservation que le premier message (canal « discord-advice ») : jamais
 * deux fois, jamais pour une fiche privée, jamais ailleurs que le salon choisi.
 */
export async function sendAdvice(
  opportunityId: string,
  subscribers: readonly Subscriber[],
  text: string,
  confirmedAt: number
): Promise<void> {
  const row = await prisma.opportunity.findUnique({
    where: { id: opportunityId },
    select: { userId: true },
  });
  if (!row || row.userId !== null) return;
  await Promise.allSettled(
    subscribers
      .filter((sub) => sub.opportunityDiscord && sub.opportunityAdviceDiscord)
      .map(async (sub) => {
        if (await discordOff(sub.id)) return;
        const config = (await userChannels(sub.id, "opportunities")).discord;
        // Sans salon utilisable, aucun second message n'est réservé : le premier dit déjà pourquoi
        if (!config || !("target" in config)) return;
        await deliver(opportunityId, sub.id, "discord-advice", config.target, text, confirmedAt);
      })
  );
}

/** Délais de MES envois sur la période : chacun ne lit que les siens. */
export async function myDeliveryDelays(userId: string, since: Date): Promise<ChannelDelays[]> {
  const rows = await prisma.opportunityDelivery.findMany({
    where: { userId, confirmedAt: { gte: since } },
    select: {
      channel: true, status: true, confirmedAt: true, attemptedAt: true, acceptedAt: true,
      opportunity: { select: { tickAt: true, detectedAt: true } },
    },
  });
  return channelDelays(
    rows.flatMap((r) =>
      r.channel === "telegram" || r.channel === "discord"
        ? [{
            channel: r.channel,
            status: r.status as DeliveryStatus,
            tickAt: r.opportunity.tickAt.getTime(),
            detectedAt: r.opportunity.detectedAt.getTime(),
            confirmedAt: r.confirmedAt.getTime(),
            attemptedAt: r.attemptedAt?.getTime() ?? null,
            acceptedAt: r.acceptedAt?.getTime() ?? null,
          }]
        : []
    )
  );
}
