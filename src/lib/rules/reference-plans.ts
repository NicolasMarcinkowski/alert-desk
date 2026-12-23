/**
 * Plans de référence du playbook — « le même plan d'exécution, SANS les filtres
 * de la règle ». Sert à l'étude (`study.ts`) : l'avantage d'une règle se mesure
 * contre ce plan appliqué un jour quelconque, pour isoler ce que valent ses
 * conditions d'entrée. Sans cela, on créditerait la règle de ce qui vient
 * seulement de sa façon d'entrer et de sortir (objection de Codex, 23 déc. 2026 :
 * une entrée par franchissement avec objectif à 1,5 R ne se compare pas à une
 * entrée à l'ouverture avec objectif à 2 R).
 *
 *  - « identique » : mêmes formules de niveaux que la règle. L'étude le vérifie
 *    à chaque signal réel (zéro écart exigé pour valider la règle) ;
 *  - « approchée » : la géométrie de la règle dépend d'un niveau qui n'existe
 *    que lorsque sa condition est remplie (cassure) ; on l'ancre sur la clôture
 *    et sur l'ouverture réelle (mode next_open_anchored, risque constant —
 *    sinon une ouverture proche du stop donne des R absurdes un jour
 *    quelconque). Une règle à référence approchée ne peut pas être validée.
 * PUR — aucune I/O. Les règles « détecteur » n'en ont pas besoin : leur plan
 * commun est déjà leur référence.
 */

import { atr, ema, highest, lowest, sma } from "@/lib/indicators";
import { closesWithLive, completedBars } from "@/lib/marketdata/bar-series";
import {
  lvl,
  type SetupSignal,
  type StrategyFn,
  type StrategyInput,
} from "@/lib/setups/strategies";

interface Series {
  closes: number[];
  cHighs: number[];
  cLows: number[];
  cCloses: number[];
  atr14: number;
}

function seriesOf(input: StrategyInput): Series | null {
  const completed = completedBars(input.bars, input.now);
  const cHighs = completed.map((b) => b.h);
  const cLows = completed.map((b) => b.l);
  const cCloses = completed.map((b) => b.c);
  const atr14 = atr(cHighs, cLows, cCloses, 14);
  if (atr14 === null || !(atr14 > 0)) return null;
  return {
    closes: closesWithLive(input.bars, input.live, input.now),
    cHighs,
    cLows,
    cCloses,
    atr14,
  };
}

type Levels = Pick<
  SetupSignal,
  | "strategy"
  | "direction"
  | "entry"
  | "stop"
  | "target1"
  | "timeStopDays"
  | "entryMode"
  | "entryWindowDays"
  | "cancelGapAtr"
  | "exitRule"
  | "atrAtSignal"
>;

function plan(levels: Levels): SetupSignal {
  return {
    ...levels,
    target2: null,
    riskPct: 1,
    deltaAssumed: 0.65,
    optionAdvice: "",
    context: {},
  };
}

/** S1 — franchissement de max(plus-haut de la veille, EMA20), stop sous le plus-bas 5 j. IDENTIQUE. */
export const pullbackReference: StrategyFn = (input) => {
  const s = seriesOf(input);
  if (s === null) return null;
  const ema20c = ema(s.cCloses, 20);
  const low5 = lowest(s.cLows.slice(-5), 5);
  if (ema20c === null || low5 === null) return null;
  const entry = Math.max(s.cHighs[s.cHighs.length - 1] * 1.0005, ema20c);
  const stop = low5 - 0.5 * s.atr14;
  const r = entry - stop;
  if (r <= 0) return null;
  return plan({
    strategy: "pullback_ema20",
    direction: "CALL",
    entry: lvl(entry),
    stop: lvl(stop),
    target1: lvl(entry + 1.5 * r),
    timeStopDays: 10,
    entryMode: "level_cross",
    entryWindowDays: 3,
    cancelGapAtr: 0,
    exitRule: "levels",
    atrAtSignal: s.atr14,
  });
};

/** S5 — achat à la clôture, stop à 1 ATR, sortie à la première clôture au-dessus de la SMA5. IDENTIQUE. */
export const rsi2Reference: StrategyFn = (input) => {
  if (!input.etf) return null;
  const s = seriesOf(input);
  if (s === null) return null;
  const sma5 = sma(s.closes, 5);
  if (sma5 === null) return null;
  const entry = input.live;
  return plan({
    strategy: "rsi2_rebond",
    direction: "CALL",
    entry: lvl(entry),
    stop: lvl(entry - s.atr14),
    target1: lvl(sma5),
    timeStopDays: 5,
    entryMode: "signal_close",
    entryWindowDays: 0,
    cancelGapAtr: 0.5,
    exitRule: "close_above_sma5",
    atrAtSignal: s.atr14,
  });
};

/** S2 — APPROCHÉE : le niveau de cassure n'existe qu'au signal ; ancré sur la clôture. */
export const donchianReference: StrategyFn = (input) => {
  const s = seriesOf(input);
  if (s === null) return null;
  const low10 = lowest(s.cLows.slice(-10), 10);
  if (low10 === null) return null;
  const entry = input.live;
  const stop = Math.max(low10, entry - 2 * s.atr14);
  const r = entry - stop;
  if (r <= 0) return null;
  return plan({
    strategy: "donchian_55",
    direction: "CALL",
    entry: lvl(entry),
    stop: lvl(stop),
    target1: lvl(entry + 2 * r),
    timeStopDays: 20,
    entryMode: "next_open_anchored",
    entryWindowDays: 0,
    cancelGapAtr: 1.5,
    exitRule: "levels",
    atrAtSignal: s.atr14,
  });
};

/** S3 — APPROCHÉE : même raison, côté baissier (ETF uniquement). */
export const putsReference: StrategyFn = (input) => {
  if (!input.etf) return null;
  const s = seriesOf(input);
  if (s === null) return null;
  const high5 = highest(s.cHighs.slice(-5), 5);
  if (high5 === null) return null;
  const entry = input.live;
  let stop = high5;
  if (stop - entry > 2 * s.atr14) stop = entry + 1.5 * s.atr14;
  const r = stop - entry;
  if (r <= 0) return null;
  return plan({
    strategy: "puts_defensifs",
    direction: "PUT",
    entry: lvl(entry),
    stop: lvl(stop),
    target1: lvl(entry - 1.5 * r),
    timeStopDays: 7,
    entryMode: "next_open_anchored",
    entryWindowDays: 0,
    cancelGapAtr: 1,
    exitRule: "levels",
    atrAtSignal: s.atr14,
  });
};
