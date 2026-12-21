/**
 * Helpers PURS de l'historique options (aucune I/O) — testables isolément.
 */

/**
 * Rang percentile de `x` dans `values` (0–100) : part des valeurs ≤ x.
 * `null` si l'échantillon est vide.
 */
export function percentileRank(values: number[], x: number): number | null {
  if (values.length === 0) return null;
  let below = 0;
  for (const v of values) if (v <= x) below++;
  return (below / values.length) * 100;
}

/**
 * Jour de bourse US courant ou précédent (yyyy-mm-dd, UTC) : la date même en
 * semaine, reculée au vendredi le week-end. Sert de repli quand Yahoo ne
 * fournit pas de regularMarketTime (la date de la donnée fait foi sinon).
 */
export function lastUsTradingDay(nowMs: number): string {
  const d = new Date(nowMs);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return d.toISOString().slice(0, 10);
}
