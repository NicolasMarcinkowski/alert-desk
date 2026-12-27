/** Envoi Discord via webhook (URL par utilisateur, chiffrée en base). */

import { fromError, fromResponse, type SendResult } from "./outcome";

export async function sendDiscord(webhookUrl: string, text: string): Promise<SendResult> {
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // allowed_mentions vide : aucun @everyone, @here, rôle ou membre n'est notifié par un texte
      body: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }),
      // Sans timeout, un endpoint muet suspend tout le dispatch d'alertes.
      signal: AbortSignal.timeout(10_000),
    });
    return fromResponse(res.status, res.ok ? "" : await res.text(), res.headers.get("retry-after"));
  } catch (e) {
    return fromError(e);
  }
}
