/** Les flux incluent déjà le spread et les deux commissions. */
export function realized(fills: readonly {
  id: string;
  outcome: string;
  closesFillId: string | null;
  deltaCents: number;
}[]) {
  const opening = new Map<string, number>();
  for (const f of fills) {
    if (f.outcome === "EXECUTED" && !f.closesFillId) opening.set(f.id, f.deltaCents);
  }
  let netCents = 0, closed = 0, wins = 0, losses = 0;
  for (const f of fills) {
    if (f.outcome !== "EXECUTED" || !f.closesFillId) continue;
    const cost = opening.get(f.closesFillId);
    if (cost === undefined) continue;
    const pnl = cost + f.deltaCents;
    netCents += pnl;
    closed++;
    if (pnl > 0) wins++;
    if (pnl < 0) losses++;
  }
  return { closed, wins, losses, netCents };
}

/** Relevés chronologiques de la vie en cours, capital initial inclus. */
export function drawdownPct(initial: number, marks: readonly { equity: number }[]) {
  if (!marks.length || initial <= 0) return null;
  let peak = initial, worst = 0;
  for (const { equity } of marks) {
    peak = Math.max(peak, equity);
    worst = Math.max(worst, (peak - equity) / peak);
  }
  return worst * 100;
}
