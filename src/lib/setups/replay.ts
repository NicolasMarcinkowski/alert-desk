/**
 * Rejeu d'un setup sur les bougies clôturées postérieures au signal —
 * logique PURE (aucune I/O, aucun prisma) : le scanner convertit les Decimal
 * en nombres avant l'appel, et applique la transition retournée en base.
 *
 * Conventions de mesure (v1, volontairement simples et documentées) :
 *  - position unique, pas de sortie partielle : issue = premier événement
 *    parmi stop / target1 / time-stop ;
 *  - stop AVANT target quand la même bougie touche les deux (conservateur —
 *    l'ordre intrajournalier est inconnu sur des bougies daily) ;
 *  - une bougie qui OUVRE au-delà du stop d'une position déjà en vie est
 *    tarifée à l'ouverture (perte > 1 R possible — pas de plancher optimiste) ;
 *  - modes d'entrée : signal_close = clôture du jour de signal ; next_open =
 *    ouverture du lendemain, inconditionnelle hors anti-gap (le R est alors
 *    recalculé sur le prix d'ouverture réel — les cassures qui échouent par
 *    gap de retour RESTENT dans les stats) ; level_cross = franchissement du
 *    niveau sous entryWindowDays séances, entrée modélisée au niveau ;
 *    next_open_anchored = ouverture du lendemain, mais le plan est défini en
 *    ÉCARTS depuis l'entrée (règles « détecteur » : stop à k ATR de l'entrée)
 *    — stop et objectif sont donc décalés de (ouverture − entrée théorique).
 *    Le risque reste constant : pas d'annulation sur gap adverse, et jamais de
 *    R artificiellement gonflé par une ouverture tombée près du stop.
 */

import { sma } from "@/lib/indicators";
import type { Bar } from "@/lib/marketdata/bars";

export interface ReplayableSetup {
  direction: "CALL" | "PUT";
  /** Niveau d'entrée théorique. */
  entry: number;
  stop: number;
  target1: number;
  timeStopDays: number;
  /** "signal_close" | "next_open" | "next_open_anchored" | "level_cross" */
  entryMode: string;
  /** Fenêtre de franchissement (séances) — level_cross seulement. */
  entryWindowDays: number;
  /** Annulation si gap d'ouverture au-delà de ± k × ATR (0 = pas de règle). */
  cancelGapAtr: number;
  /** "levels" ou "close_above_sma5" (sortie Connors S5). */
  exitRule: string;
  atrAtSignal: number;
  /** Jour de bourse du signal (yyyy-mm-dd). */
  signalDay: string;
}

export interface ReplayResolution {
  state: "CANCELLED" | "STOPPED" | "TARGET" | "TIME_STOP";
  resolution: string;
  outcomeR: number | null;
  resolvedAtMs: number;
}

export interface ReplayActivation {
  activatedAtMs: number;
  /** Index (dans `completed`) de la bougie d'activation. */
  barIndex: number;
  /** Prix d'entrée modélisé (niveau, clôture du signal ou ouverture réelle). */
  fill: number;
}

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function replaySetup(
  setup: ReplayableSetup,
  completed: Bar[]
): { activation: ReplayActivation | null; resolution: ReplayResolution | null } {
  const { entry, stop, target1, cancelGapAtr, atrAtSignal } = setup;
  const sign = setup.direction === "CALL" ? 1 : -1;
  if (Math.abs(entry - stop) <= 0) return { activation: null, resolution: null };

  const startIdx = completed.findIndex((b) => dayOf(b.t) > setup.signalDay);
  if (startIdx === -1) return { activation: null, resolution: null };

  const cancelled = (reason: string, atMs: number) => ({
    activation: null,
    resolution: {
      state: "CANCELLED" as const,
      resolution: reason,
      outcomeR: null,
      resolvedAtMs: atMs,
    },
  });

  // --- Annulation anti-gap FAVORABLE (mouvement déjà consommé à l'ouverture)
  const first = completed[startIdx];
  if (cancelGapAtr > 0) {
    const gapBeyond =
      sign > 0
        ? first.o > entry + cancelGapAtr * atrAtSignal
        : first.o < entry - cancelGapAtr * atrAtSignal;
    if (gapBeyond) return cancelled("gap_cancel", first.t);
  }

  // --- Entrée selon le mode
  let activation: ReplayActivation | null = null;
  if (setup.entryMode === "next_open_anchored") {
    activation = { activatedAtMs: first.t, barIndex: startIdx, fill: first.o };
  } else if (setup.entryMode === "next_open") {
    // Gap ADVERSE au-delà du stop : personne n'entre un trade déjà invalidé
    // (et R deviendrait ≤ 0) — annulation documentée, pas un trade fantôme.
    const adverse = sign > 0 ? first.o <= stop : first.o >= stop;
    if (adverse) return cancelled("gap_cancel_adverse", first.t);
    activation = { activatedAtMs: first.t, barIndex: startIdx, fill: first.o };
  } else if (setup.entryMode === "level_cross") {
    const windowEnd = Math.min(
      startIdx + setup.entryWindowDays,
      completed.length
    );
    for (let i = startIdx; i < windowEnd; i++) {
      const b = completed[i];
      const crossed = sign > 0 ? b.h >= entry : b.l <= entry;
      if (crossed) {
        activation = { activatedAtMs: b.t, barIndex: i, fill: entry };
        break;
      }
    }
    if (
      activation === null &&
      completed.length - startIdx >= setup.entryWindowDays
    ) {
      return cancelled("entry_window", completed[windowEnd - 1].t);
    }
    if (activation === null) return { activation: null, resolution: null };
  } else {
    // signal_close : entrée à la clôture du jour de signal — le suivi démarre
    // au lendemain (les extrêmes du jour de signal précèdent l'entrée).
    activation = { activatedAtMs: first.t, barIndex: startIdx, fill: entry };
  }

  const fill = activation.fill;
  // Plan ancré à l'entrée réelle : stop et objectif suivent le prix d'ouverture.
  const shift = setup.entryMode === "next_open_anchored" ? fill - entry : 0;
  const stopLevel = stop + shift;
  const targetLevel = target1 + shift;
  const rEff = Math.abs(fill - stopLevel);
  if (rEff <= 0) return cancelled("gap_cancel_adverse", first.t);

  // --- Suivi stop / target / time-stop à partir de la bougie d'activation
  let days = 0;
  for (let i = activation.barIndex; i < completed.length; i++) {
    const b = completed[i];
    days++;

    // Stop d'abord (conservateur : ordre intrajournalier inconnu)
    const stopHit = sign > 0 ? b.l <= stopLevel : b.h >= stopLevel;
    if (stopHit) {
      // La position existait-elle déjà à l'ouverture de cette bougie ?
      // level_cross sur sa bougie d'activation : non (l'entrée est intraday).
      const positionAtOpen = !(
        setup.entryMode === "level_cross" && i === activation.barIndex
      );
      const gapThrough =
        positionAtOpen && (sign > 0 ? b.o <= stopLevel : b.o >= stopLevel);
      return {
        activation,
        resolution: {
          state: "STOPPED",
          resolution: gapThrough ? "stop_gap" : "stop",
          // Gap traversant : sortie tarifée à l'ouverture réelle (≤ −1 R) —
          // jamais de plancher optimiste à −1.
          outcomeR: gapThrough ? (sign * (b.o - fill)) / rEff : -1,
          resolvedAtMs: b.t,
        },
      };
    }

    if (setup.exitRule === "close_above_sma5") {
      // Sortie Connors : première clôture au-dessus de la SMA5 du jour
      const sma5 = sma(completed.slice(0, i + 1).map((x) => x.c), 5);
      if (sma5 !== null && b.c > sma5) {
        return {
          activation,
          resolution: {
            state: "TARGET",
            resolution: "target1",
            outcomeR: (sign * (b.c - fill)) / rEff,
            resolvedAtMs: b.t,
          },
        };
      }
    } else {
      const targetHit = sign > 0 ? b.h >= targetLevel : b.l <= targetLevel;
      if (targetHit) {
        return {
          activation,
          resolution: {
            state: "TARGET",
            resolution: "target1",
            outcomeR: (sign * (targetLevel - fill)) / rEff,
            resolvedAtMs: b.t,
          },
        };
      }
    }

    if (days >= setup.timeStopDays) {
      return {
        activation,
        resolution: {
          state: "TIME_STOP",
          resolution: "time_stop",
          outcomeR: (sign * (b.c - fill)) / rEff,
          resolvedAtMs: b.t,
        },
      };
    }
  }
  return { activation, resolution: null };
}
