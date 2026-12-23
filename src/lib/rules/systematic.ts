/**
 * Règles systématiques connues, hors chandeliers — définies le 23 déc. 2026
 * AVANT toute étude, pour que le classement compare aussi les figures à des
 * méthodes simples de cassure et de tendance. Détecteurs purs et causaux :
 * ils ne lisent que `bars`, dont le dernier élément est la séance du signal.
 * Seuils FIGÉS.
 */

import { sma } from "@/lib/indicators";
import type { Bar } from "@/lib/marketdata/bars";
import type { CandleRule } from "./types";

function highestHigh(bars: Bar[]): number {
  let max = -Infinity;
  for (const b of bars) if (b.h > max) max = b.h;
  return max;
}

/** Clôture au-dessus du plus haut des 252 séances précédentes, pour la première fois. */
function newYearHigh(bars: Bar[]): boolean {
  const n = bars.length;
  if (n < 254) return false;
  const today = bars[n - 1];
  const yesterday = bars[n - 2];
  const priorToday = highestHigh(bars.slice(n - 253, n - 1));
  const priorYesterday = highestHigh(bars.slice(n - 254, n - 2));
  return today.c > priorToday && !(yesterday.c > priorYesterday);
}

/** Gap d'ouverture ≥ 3 %, volume ≥ 2 × la moyenne des 20 séances précédentes, clôture dans la moitié haute. */
function gapOnVolume(bars: Bar[]): boolean {
  const n = bars.length;
  if (n < 22) return false;
  const today = bars[n - 1];
  const prev = bars[n - 2];
  if (!(prev.c > 0) || !(today.o >= prev.c * 1.03)) return false;
  let vol = 0;
  for (let i = n - 21; i < n - 1; i++) vol += bars[i].v;
  const avg = vol / 20;
  if (!(avg > 0) || !(today.v >= 2 * avg)) return false;
  return today.c >= (today.h + today.l) / 2;
}

/** La moyenne 50 séances passe au-dessus (ou en dessous) de la moyenne 200 séances aujourd'hui. */
function maCross(bars: Bar[], up: boolean): boolean {
  if (bars.length < 201) return false;
  const closes = bars.map((b) => b.c);
  const prev = closes.slice(0, -1);
  const f = sma(closes, 50);
  const s = sma(closes, 200);
  const fPrev = sma(prev, 50);
  const sPrev = sma(prev, 200);
  if (f === null || s === null || fPrev === null || sPrev === null) return false;
  return up ? f > s && fPrev <= sPrev : f < s && fPrev >= sPrev;
}

export const SYSTEMATIC_RULES: readonly CandleRule[] = [
  {
    key: "plus_haut_52s",
    label: "Nouveau plus haut de 52 semaines",
    theorem:
      "Un titre qui clôture au-dessus de son plus haut d'un an a tendance à continuer de monter.",
    family: "cassure",
    direction: "CALL",
    minBars: 254,
    detect: newYearHigh,
  },
  {
    key: "gap_volume",
    label: "Bond à l'ouverture sur gros volume",
    theorem:
      "Un bond d'au moins 3 % à l'ouverture, sur un volume double de l'habitude et tenu jusqu'à la clôture, annonce une hausse qui se prolonge plusieurs semaines.",
    family: "tendance",
    direction: "CALL",
    minBars: 22,
    detect: gapOnVolume,
  },
  {
    key: "croix_doree",
    label: "Croix dorée",
    theorem:
      "Quand la moyenne des 50 dernières séances passe au-dessus de celle des 200 dernières, une tendance haussière durable commence.",
    family: "tendance",
    direction: "CALL",
    minBars: 201,
    detect: (bars) => maCross(bars, true),
  },
  {
    key: "croix_de_la_mort",
    label: "Croix de la mort",
    theorem:
      "Quand la moyenne des 50 dernières séances passe sous celle des 200 dernières, une tendance baissière durable commence.",
    family: "tendance",
    direction: "PUT",
    minBars: 201,
    detect: (bars) => maCross(bars, false),
  },
];
