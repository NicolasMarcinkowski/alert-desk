// Un seul moteur par déploiement. Une interruption libère la réservation en mémoire.
const state = globalThis as typeof globalThis & { __planReminders?: Set<string> };
const sending = state.__planReminders ??= new Set<string>();

export async function sendReminder(
  id: string,
  stillDue: () => Promise<boolean>,
  send: () => Promise<Partial<Record<"telegram" | "discord", { ok: boolean }>>>,
  mark: () => Promise<unknown>
) {
  if (sending.has(id)) return;
  sending.add(id);
  try {
    if (!await stillDue()) return;
    const delivery = await send();
    if (delivery.telegram?.ok || delivery.discord?.ok) await mark();
  } finally {
    sending.delete(id);
  }
}
