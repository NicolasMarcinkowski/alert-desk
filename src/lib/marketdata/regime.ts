/**
 * Régime de marché — étiquette figée sur chaque issue de signal pour segmenter
 * les statistiques du labo. Calcul PUR, avec les SEULES données disponibles à
 * l'instant du signal : clôtures journalières SPY strictement antérieures au
 * jour NY de `asOf` (la séance en cours n'est jamais utilisée).
 *
 *  - tendance : dernière clôture ≥ SMA 200 → BULL, sinon BEAR ;
 *  - volatilité : vol réalisée 20 séances annualisée > 20 % → HIGH_VOL.
 *  - < 200 clôtures → UNKNOWN (jamais deviné).
 * Seuils volontairement simples et FIGÉS : les changer invalide la
 * comparabilité des issues déjà étiquetées.
 */

import { realizedVol, sma } from "@/lib/indicators";
import type { Bar } from "./bars";
import { nyDay } from "./ny-time";

export type Regime =
  | "BULL_LOW_VOL"
  | "BULL_HIGH_VOL"
  | "BEAR_LOW_VOL"
  | "BEAR_HIGH_VOL"
  | "UNKNOWN";

export const REGIME_TREND_PERIOD = 200;
export const REGIME_VOL_PERIOD = 20;
export const REGIME_HIGH_VOL = 0.2;

export function classifyRegime(spyDaily: Bar[], asOf: number): Regime {
  const day = nyDay(asOf);
  const closes = spyDaily
    .filter((b) => new Date(b.t).toISOString().slice(0, 10) < day)
    .map((b) => b.c);
  if (closes.length < REGIME_TREND_PERIOD) return "UNKNOWN";
  const ma = sma(closes, REGIME_TREND_PERIOD);
  const rv = realizedVol(closes, REGIME_VOL_PERIOD);
  if (ma === null || rv === null) return "UNKNOWN";
  const trend = closes[closes.length - 1] >= ma ? "BULL" : "BEAR";
  const vol = rv > REGIME_HIGH_VOL ? "HIGH_VOL" : "LOW_VOL";
  return `${trend}_${vol}`;
}
