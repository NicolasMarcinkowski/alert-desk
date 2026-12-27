/**
 * Envoi Telegram via Bot API. Le bot token est global (env TELEGRAM_BOT_TOKEN),
 * le chat id est par utilisateur (chiffré en base).
 */

import { fromError, fromResponse, type SendResult } from "./outcome";

export async function sendTelegram(chatId: string, text: string): Promise<SendResult> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    return { ok: false, error: "TELEGRAM_BOT_TOKEN non configuré" };
  }
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text }),
        // Sans timeout, un endpoint muet suspend tout le dispatch d'alertes.
        signal: AbortSignal.timeout(10_000),
      }
    );
    return fromResponse(res.status, res.ok ? "" : await res.text(), res.headers.get("retry-after"));
  } catch (e) {
    return fromError(e);
  }
}
