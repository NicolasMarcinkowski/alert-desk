/**
 * Fan-out des notifications d'alerte vers les canaux de l'utilisateur.
 * Chaque canal est tenté avec 2 retries (backoff court), les canaux en
 * parallèle ; le résultat par canal est retourné pour être journalisé dans
 * AlertEvent.deliveries.
 */

import { prisma } from "@/lib/db/client";
import { open } from "@/lib/crypto";
import { sendTelegram } from "./telegram";
import { sendDiscord } from "./discord";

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

/** Destination déchiffrée d'un canal (chat Telegram, URL de webhook Discord), ou raison de son illisibilité. */
export type ChannelTarget = { target: string } | { error: string };

/** Canaux configurés ET actifs de l'utilisateur. Une configuration illisible est signalée, jamais ignorée en silence. */
export async function userChannels(userId: string): Promise<Partial<Record<ChannelKey, ChannelTarget>>> {
  const channels = await prisma.notificationChannel.findMany({
    where: { userId, enabled: true },
  });
  const out: Partial<Record<ChannelKey, ChannelTarget>> = {};
  for (const channel of channels) {
    const key: ChannelKey = channel.type === "TELEGRAM" ? "telegram" : "discord";
    try {
      const config = JSON.parse(open(channel.configEncrypted)) as Record<string, string>;
      const target = key === "telegram" ? config.chatId : config.webhookUrl;
      if (target) out[key] = { target };
    } catch (e) {
      out[key] = { error: `config illisible: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  return out;
}

/**
 * Envoie `text` sur les canaux demandés par la règle (flags notifyTelegram /
 * notifyDiscord) parmi les canaux configurés ET actifs de l'utilisateur.
 * Les canaux partent en parallèle : un canal lent ou muet ne retarde pas l'autre.
 */
export async function dispatchToUser(
  userId: string,
  flags: { telegram: boolean; discord: boolean },
  text: string
): Promise<Deliveries> {
  const channels = await userChannels(userId);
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
        key === "telegram" ? sendTelegram(channel.target, text) : sendDiscord(channel.target, text)
      );
    })
  );
  return deliveries;
}
