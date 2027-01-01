/** Envoi Discord via webhook (URL par utilisateur, chiffrée en base). */

import { fromError, fromResponse, type SendResult } from "./outcome";

export interface DiscordCard {
  title: string;
  description: string;
  color: number;
  footer: { text: string };
  timestamp: string;
}

export function discordPayload(text: string, card?: DiscordCard) {
  return { ...(card ? { embeds: [card] } : { content: text }), allowed_mentions: { parse: [] } };
}

export async function sendDiscord(webhookUrl: string, text: string, card?: DiscordCard): Promise<SendResult> {
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // allowed_mentions vide : aucun @everyone, @here, rôle ou membre n'est notifié par un texte
      body: JSON.stringify(discordPayload(text, card)),
      // Sans timeout, un endpoint muet suspend tout le dispatch d'alertes.
      signal: AbortSignal.timeout(10_000),
    });
    return fromResponse(res.status, res.ok ? "" : await res.text(), res.headers.get("retry-after"));
  } catch (e) {
    return fromError(e);
  }
}

/**
 * Envoi dont on garde l'identifiant du message, pour le mettre à jour ensuite
 * (escalier intraday : un seul message, complété à chaque marche).
 */
export async function postDiscordMessage(
  webhookUrl: string,
  text: string,
  card?: DiscordCard,
  resolveLink = false
): Promise<SendResult & { messageId?: string; link?: string }> {
  try {
    const url = new URL(webhookUrl);
    url.searchParams.set("wait", "true");
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(discordPayload(text, card)),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.text();
    const result = fromResponse(res.status, res.ok ? "" : body, res.headers.get("retry-after"));
    if (!res.ok) return result;
    const msg = JSON.parse(body);
    if (typeof msg.id !== "string") return result;
    let guild = msg.guild_id;
    if (resolveLink && !guild && msg.channel_id) {
      try {
        const hook = await fetch(webhookUrl, { signal: AbortSignal.timeout(4000), redirect:"error" });
        if (hook.ok) guild = (await hook.json()).guild_id;
      } catch { /* L'envoi a réussi même si le lien est indisponible. */ }
    }
    const link = [guild,msg.channel_id,msg.id].every(x => typeof x === "string" && /^\d+$/.test(x))
      ? `https://discord.com/channels/${guild}/${msg.channel_id}/${msg.id}` : undefined;
    return { ...result, messageId: msg.id, link };
  } catch (e) {
    return fromError(e);
  }
}

/** Remplace le texte d'un message déjà envoyé par ce webhook. */
export async function editDiscordMessage(
  webhookUrl: string,
  messageId: string,
  text: string,
  card?: DiscordCard
): Promise<SendResult> {
  try {
    const url = new URL(webhookUrl);
    url.pathname = `${url.pathname.replace(/\/$/, "")}/messages/${encodeURIComponent(messageId)}`;
    const res = await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(discordPayload(text, card)),
      signal: AbortSignal.timeout(10_000),
    });
    return fromResponse(res.status, res.ok ? "" : await res.text(), res.headers.get("retry-after"));
  } catch (e) {
    return fromError(e);
  }
}
