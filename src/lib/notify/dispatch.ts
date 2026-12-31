/**
 * Fan-out des notifications d'alerte vers les canaux de l'utilisateur.
 * Chaque canal est tenté avec 2 retries (backoff court), les canaux en
 * parallèle ; le résultat par canal est retourné pour être journalisé dans
 * AlertEvent.deliveries.
 */

import { prisma } from "@/lib/db/client";
import { open } from "@/lib/crypto";
import { sendTelegram } from "./telegram";
import { sendDiscord, type DiscordCard } from "./discord";
import { discordTarget, type Category, type ChannelTarget, type RouteMode } from "./routing";

export interface DeliveryResult {
  ok: boolean;
  error?: string;
  at: string;
}

export type Deliveries = Partial<Record<"telegram" | "discord", DeliveryResult>>;

const RETRY_DELAYS_MS = [1_000, 3_000];

async function withRetries(
  send: () => Promise<{ ok: boolean; error?: string }>
): Promise<DeliveryResult> {
  let last: { ok: boolean; error?: string } = { ok: false, error: "non tenté" };
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    last = await send();
    if (last.ok) break;
    if (attempt < RETRY_DELAYS_MS.length) {
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
    }
  }
  return { ok: last.ok, ...(last.error ? { error: last.error } : {}), at: new Date().toISOString() };
}

export type ChannelKey = "telegram" | "discord";
export type { ChannelTarget } from "./routing";

const decode = (sealed: string, field: "chatId" | "webhookUrl"): ChannelTarget | undefined => {
  try {
    const target = (JSON.parse(open(sealed)) as Record<string, string>)[field];
    return target ? { target } : undefined;
  } catch (e) {
    return { error: `config illisible: ${e instanceof Error ? e.message : String(e)}` };
  }
};

/**
 * Où envoyer un message de cette catégorie à cet utilisateur : son chat
 * Telegram, et le salon Discord que SA configuration désigne pour la catégorie
 * (salon par défaut, salon dédié, ou rien si elle est désactivée). Une
 * destination illisible ou disparue est signalée, jamais remplacée par une autre.
 */
export async function userChannels(
  userId: string,
  category: Category
): Promise<Partial<Record<ChannelKey, ChannelTarget>>> {
  const [channels, route] = await Promise.all([
    prisma.notificationChannel.findMany({ where: { userId, enabled: true } }),
    prisma.notificationRoute.findUnique({
      where: { userId_category: { userId, category } },
      include: { destination: true },
    }),
  ]);
  const out: Partial<Record<ChannelKey, ChannelTarget>> = {};
  const telegram = channels.find((c) => c.type === "TELEGRAM");
  const telegramTarget = telegram && decode(telegram.configEncrypted, "chatId");
  if (telegramTarget) out.telegram = telegramTarget;

  const discord = channels.find((c) => c.type === "DISCORD");
  const destinations = new Map<string, ChannelTarget>();
  // Le salon dédié doit appartenir au même utilisateur : une ligne incohérente est un échec, pas un envoi
  if (route?.destination && route.destination.userId === userId) {
    const target = decode(route.destination.configEncrypted, "webhookUrl");
    if (target) destinations.set(route.destination.id, target);
  }
  const resolved = discordTarget(
    route ? { mode: route.mode as RouteMode, destinationId: route.destinationId } : undefined,
    discord && decode(discord.configEncrypted, "webhookUrl"),
    destinations
  );
  if (resolved.kind === "send") out.discord = { target: resolved.target };
  else if (resolved.kind === "error") out.discord = { error: resolved.error };
  return out;
}

/**
 * Envoie `text` sur les canaux demandés par la règle (flags notifyTelegram /
 * notifyDiscord) parmi les canaux configurés ET actifs de l'utilisateur.
 * `category` : nature du message, donnée par l'appelant — elle seule décide
 * du salon Discord (voir routing.ts), le texte n'est jamais analysé.
 * Les canaux partent en parallèle : un canal lent ou muet ne retarde pas l'autre.
 */
export async function dispatchToUser(
  userId: string,
  flags: { telegram: boolean; discord: boolean },
  text: string,
  category: Category,
  card?: DiscordCard
): Promise<Deliveries> {
  const channels = await userChannels(userId, category);
  const deliveries: Deliveries = {};
  await Promise.all(
    (["telegram", "discord"] as const).map(async (key) => {
      const channel = channels[key];
      if (!channel || !flags[key]) return;
      if ("error" in channel) {
        deliveries[key] = { ok: false, error: channel.error, at: new Date().toISOString() };
        return;
      }
      deliveries[key] = await withRetries(() =>
        key === "telegram" ? sendTelegram(channel.target, text) : sendDiscord(channel.target, text, card)
      );
    })
  );
  return deliveries;
}
