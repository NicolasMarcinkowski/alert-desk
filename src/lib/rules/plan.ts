/**
 * Plan de sortie commun aux règles « détecteur » — PUR. Transforme une
 * détection (la figure est complète ce soir) en signal complet, de la même
 * forme que les règles du playbook : entrée à l'ouverture suivante, stop et
 * objectif en multiples d'ATR, sortie au plus tard après N séances.
 *
 * ⚠️ Multiples FIGÉS (voir types.ts) : les modifier invalide l'étude
 * historique et le suivi accumulé.
 */

import { atr } from "@/lib/indicators";
import type { Bar } from "@/lib/marketdata/bars";
import {
  earningsBlock,
  lvl,
  structureAdvice,
  type StrategyFn,
  type StrategyInput,
} from "@/lib/setups/strategies";
import type { CandleRule, PlanName } from "./types";

export const PLANS: Record<
  Exclude<PlanName, "PLAYBOOK">,
  { stopAtr: number; targetAtr: number; timeStopDays: number; cancelGapAtr: number }
> = {
  COURT: { stopAtr: 1.5, targetAtr: 3, timeStopDays: 10, cancelGapAtr: 1 },
  SUIVI: { stopAtr: 2, targetAtr: 4, timeStopDays: 20, cancelGapAtr: 1 },
};

export const PLAN_DESCRIPTIONS: Record<PlanName, string> = {
  COURT: "Entrée à l'ouverture suivante · stop à 1,5 ATR · objectif à 3 ATR · sortie au plus tard après 10 séances",
  SUIVI: "Entrée à l'ouverture suivante · stop à 2 ATR · objectif à 4 ATR · sortie au plus tard après 20 séances",
  PLAYBOOK: "Niveaux propres à la règle (entrée, stop, objectif et durée du playbook)",
};

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Bougies jusqu'à la séance du jour INCLUSE, sa clôture remplacée par le
 * dernier cours (le scanner tourne juste avant la clôture). `null` si la
 * bougie du jour est absente : on n'évalue pas une figure sur une séance
 * qui n'existe pas.
 */
export function barsWithLive(input: StrategyInput): Bar[] | null {
  const last = input.bars[input.bars.length - 1];
  if (!last || dayOf(last.t) !== dayOf(input.now ?? Date.now())) return null;
  const today: Bar = {
    ...last,
    c: input.live,
    h: Math.max(last.h, input.live),
    l: Math.min(last.l, input.live),
  };
  return [...input.bars.slice(0, -1), today];
}

export type DetectorRule = Pick<CandleRule, "key" | "direction" | "minBars" | "detect"> & {
  plan: Exclude<PlanName, "PLAYBOOK">;
};

/** Enveloppe un détecteur dans le plan commun → même contrat que le playbook. */
export function detectorStrategy(rule: DetectorRule): StrategyFn {
  const plan = PLANS[rule.plan];
  return (input) => {
    const series = barsWithLive(input);
    if (!series) return { skipped: "bougie du jour absente" };
    if (series.length < Math.max(rule.minBars, 16)) {
      return { skipped: "historique de bougies insuffisant" };
    }
    if (!rule.detect(series)) return null;

    const blocked = earningsBlock(input);
    if (blocked) return { skipped: blocked };

    // ATR sur les séances CLOSES uniquement (la bougie du jour est provisoire).
    const done = series.slice(0, -1);
    const atr14 = atr(
      done.map((b) => b.h),
      done.map((b) => b.l),
      done.map((b) => b.c),
      14
    );
    if (atr14 === null || !(atr14 > 0)) {
      return { skipped: "historique de bougies insuffisant" };
    }
    const sign = rule.direction === "CALL" ? 1 : -1;
    const entry = input.live;
    const kind = rule.direction === "CALL" ? "Call" : "Put";
    return {
      strategy: rule.key,
      direction: rule.direction,
      entry: lvl(entry),
      stop: lvl(entry - sign * plan.stopAtr * atr14),
      target1: lvl(entry + sign * plan.targetAtr * atr14),
      target2: null,
      timeStopDays: plan.timeStopDays,
      // Plan défini en écarts depuis l'entrée : stop et objectif suivront le
      // prix d'ouverture réel (voir replay.ts).
      entryMode: "next_open_anchored",
      entryWindowDays: 0,
      cancelGapAtr: plan.cancelGapAtr,
      exitRule: "levels",
      atrAtSignal: atr14,
      riskPct: 1,
      deltaAssumed: 0.65,
      optionAdvice: `${kind} 30–45 DTE, Δ 0,60–0,70 · ${structureAdvice(input, false)} · sortie au plus tard après ${plan.timeStopDays} séances`,
      context: {
        plan: rule.plan,
        atr14: lvl(atr14),
        close: lvl(entry),
        earningsDate: input.earnings.date,
      },
    };
  };
}
