/**
 * Conventions de série intraday sur bougies journalières — LA référence
 * partagée entre l'évaluateur d'alertes et tout futur consommateur (scanner
 * de setups). Deux implémentations divergentes de la comparaison jour-UTC
 * donneraient des signaux différents sur la même donnée : ne pas dupliquer.
 *
 * Limite connue : la « bougie du jour » est identifiée en jour calendaire UTC
 * — correct pour les marchés US (séance entièrement dans un même jour UTC),
 * fragile pour des places dont la séance chevauche minuit UTC.
 *
 * `now` est injectable (défaut : l'instant présent) pour rejouer les règles
 * sur l'historique : le rejeu place « maintenant » au jour de la dernière
 * bougie fournie, comme le scanner en fin de séance.
 */

import type { Bar } from "./bars";

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Séries de clôtures avec la bougie du jour remplacée par le dernier cours. */
export function closesWithLive(
  bars: Bar[],
  last: number,
  now: number = Date.now()
): number[] {
  const closes = bars.map((b) => b.c);
  if (closes.length === 0) return [last];
  if (dayOf(bars[bars.length - 1].t) === dayOf(now)) {
    closes[closes.length - 1] = last; // bougie du jour en formation
  } else {
    closes.push(last); // nouvelle séance pas encore dans le relevé
  }
  return closes;
}

/** Bougies déjà clôturées (exclut la bougie du jour en formation). */
export function completedBars(bars: Bar[], now: number = Date.now()): Bar[] {
  if (bars.length === 0) return bars;
  return dayOf(bars[bars.length - 1].t) === dayOf(now)
    ? bars.slice(0, -1)
    : bars;
}

/**
 * Séries d'un cours en direct, datées par l'heure DU COURS et non par
 * l'horloge : la nuit, le week-end ou un jour férié, le dernier cours connu est
 * la clôture de la dernière séance — daté par l'horloge (un autre jour UTC), il
 * était ajouté comme une bougie de plus, et les moyennes glissaient d'un cran
 * sans aucun mouvement de prix (faux croisements, RSI qui dérive). `null` si le
 * cours est plus ancien que la dernière bougie : il ne dit rien de la séance.
 */
export function liveSeries(
  bars: Bar[],
  last: number,
  priceAt: number
): { closes: number[]; completed: Bar[] } | null {
  if (bars.length && dayOf(priceAt) < dayOf(bars[bars.length - 1].t)) return null;
  return { closes: closesWithLive(bars, last, priceAt), completed: completedBars(bars, priceAt) };
}
