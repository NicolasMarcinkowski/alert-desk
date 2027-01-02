// Un seul moteur par déploiement. Une interruption libère la réservation en mémoire.
const state = globalThis as typeof globalThis & { __planReminders?: Set<string> };
const sending = state.__planReminders ??= new Set<string>();

export async function sendReminder(
  id: string,
  stillDue: () => Promise<boolean>,
  send: () => Promise<Partial<Record<"telegram" | "discord", { ok: boolean; uncertain?: boolean }>>>,
  mark: () => Promise<unknown>
) {
  if (sending.has(id)) return;
  sending.add(id);
  try {
    if (!await stillDue()) return;
    const delivery = await send();
    // Rappel retenté au passage suivant seulement s'il n'est parti nulle part. Une issue inconnue
    // (délai dépassé, 5xx) a pu arriver : le renvoyer chaque minute ferait des doublons.
    const gone = (d?: { ok: boolean; uncertain?: boolean }) => Boolean(d?.ok || d?.uncertain);
    if (gone(delivery.telegram) || gone(delivery.discord)) await mark();
  } finally {
    sending.delete(id);
  }
}
