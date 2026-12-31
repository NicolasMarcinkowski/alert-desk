import { atr } from "@/lib/indicators";
import type { Bar } from "@/lib/marketdata/bars";
import { price } from "@/lib/options/black-scholes";
import { DEFAULT_COST_BPS } from "@/lib/outcomes/types";
import { replaySetup } from "@/lib/setups/replay";
import type { ProposedIdea } from "./validate";

type Plan = Pick<ProposedIdea, "entryLevel" | "targetSpot" | "stopSpot" | "direction">;
const windows = [1, 3, 5, 10];
const day = (b: Bar) => new Date(b.t).toISOString().slice(0, 10);
const round = (x: number) => Math.round(x * 100) / 100;
const boundary = (bars: readonly Bar[], i: number, up: boolean) => {
  const prior = bars.slice(i - 20, i);
  return up ? Math.max(...prior.map(b => b.h)) : Math.min(...prior.map(b => b.l));
};

// Comparaison descriptive seulement. Aucun prix de la séance testée.
function context(bars: Bar[], i: number, entry: number, target: number, up: boolean) {
  const prior = bars.slice(i-20,i);
  const amplitude = atr(prior.map(b=>b.h),prior.map(b=>b.l),prior.map(b=>b.c));
  const edge = boundary(bars,i,up);
  return {
    volatility: (amplitude ?? 0) / prior[19].c,
    obstacle: up ? entry < edge && edge <= target : target <= edge && edge < entry,
    edge,
  };
}

function* crossings(bars: Bar[], start: number, end: number, horizon: number,
                    up: boolean, breakout: boolean, ratio: number) {
  for (let i = Math.max(start, 20); i + horizon <= end; i++) {
    const entry = ratio * (breakout ? boundary(bars, i, up) : bars[i - 1].c);
    const b = bars[i];
    if (up ? b.o >= entry || b.h < entry : b.o <= entry || b.l > entry) continue;
    const path = bars.slice(i, i + horizon);
    if (!path.every((x, j) => x.l > 0 && x.l <= Math.min(x.c, x.o) &&
      x.h >= Math.max(x.c, x.o) && x.t - bars[i + j - 1].t <= 5 * 86400000)) continue;
    const best = up ? Math.max(...path.map(x => x.h)) : Math.min(...path.map(x => x.l));
    yield { i, entry, path, best, signalDay: day(bars[i - 1]) };
    i += horizon - 1;
  }
}

function quartiles(moves: number[], up: boolean, entry: number) {
  moves.sort((a, b) => up ? a - b : b - a);
  const n = moves.length;
  return n < 30 ? [] : [0.25, 0.5, 0.75].map(q =>
    round(entry * moves[Math.ceil(n * q) - 1]));
}

/** Rejoue des franchissements du même titre à distance relative identique.
 * Les fenêtres de chaque horizon sont disjointes. Aucune entrée sur gap.
 * Le premier jour compte, et le rejeu standard tranche les ambiguïtés au stop. */
function sample(bars: Bar[], start: number, end: number, horizon: number,
                plan: Plan, breakout: boolean, ratio: number) {
  const up = plan.direction === "CALL";
  const moves: number[] = [];
  const current = end >= 20 ? context(bars, end, plan.entryLevel, plan.targetSpot, up) : null;
  let comparable = 0, successes = 0;
  let touched = 0, first = 0, stopped = 0, net = 0;
  for (const { i, entry, path, best, signalDay } of crossings(bars, start, end, horizon, up, breakout, ratio)) {
    const scale = entry / plan.entryLevel;
    const stop = plan.stopSpot * scale;
    const target1 = plan.targetSpot * scale;
    const { resolution } = replaySetup({
      direction: plan.direction, entry, stop, target1, timeStopDays: horizon,
      entryMode: "level_cross", entryWindowDays: 1, signalDay,
      exitRule: "levels", atrAtSignal: 0, cancelGapAtr: 0,
    }, path);
    if (resolution?.outcomeR == null) continue;
    const prior = context(bars,i,entry,target1,up);
    if (current && current.volatility > 0 && prior.obstacle === current.obstacle &&
        Math.abs(prior.volatility / current.volatility - 1) <= 0.25) {
      comparable++;
      if (resolution.state === "TARGET") successes++;
    }
    moves.push(best / entry);
    if (up ? best >= target1 : best <= target1) touched++;
    if (resolution.state === "TARGET") first++;
    if (resolution.state === "STOPPED") stopped++;
    net += resolution.outcomeR * Math.abs(entry - stop) / entry * 100 - DEFAULT_COST_BPS / 100;
  }
  const n = moves.length;
  const levels = quartiles(moves, up, plan.entryLevel);
  return { horizon, comparable, successes, n, touched, first, stopped, mean: n ? round(net / n) : null, levels };
}

function history(bars: Bar[], today: string) {
  const cutoff = String(Number(today.slice(0, 4)) - 2) + today.slice(4);
  const past = bars.filter(b => day(b) < today);
  const split = past.findIndex(b => day(b) >= cutoff);
  return { past, cutoff, split: split < 0 ? past.length : split };
}

/** Repères fournis aux deux modèles AVANT leur choix, sans la période récente. */
export function breakoutGuide(bars: Bar[], today: string) {
  const { past, split } = history(bars, today);
  if (split < 30) return "n.d.";
  return ([true, false] as const).map(up => {
    const entryLevel = boundary(past, past.length, up);
    const moves = Array.from(crossings(past, 20, split, 5, up, true, 1),
      ({ best, entry }) => best / entry);
    const n = moves.length;
    const levels = quartiles(moves, up, entryLevel);
    return (up ? "hausse " : "baisse ") + (levels.length ? levels.join("/") : "n.d.") + " (" + n + ")";
  }).join(" · ");
}

export function studyPotential(plan: Plan, bars: Bar[], today: string, ivPct: number | null) {
  const { past, cutoff, split } = history(bars, today);
  if (past.length < 30) return null;
  const up = plan.direction === "CALL";
  const extreme = boundary(past, past.length, up);
  const breakout = up ? plan.entryLevel >= extreme : plan.entryLevel <= extreme;
  const ratio = plan.entryLevel / (breakout ? extreme : past[past.length - 1].c);
  const rows = windows.map(h => ({
    early: sample(past, 20, split, h, plan, breakout, ratio),
    recent: sample(past, split, past.length, h, plan, breakout, ratio),
  }));
  const main = rows[2].early;
  const ambitious = main.levels.length > 0 &&
    (up ? plan.targetSpot > main.levels[2] : plan.targetSpot < main.levels[2]);
  return {
    version: 1, from: day(past[0]), to: day(past[past.length - 1]), cutoff, breakout, rows,
    obstacle: context(past,past.length,plan.entryLevel,plan.targetSpot,up).obstacle ? extreme : null,
    ambitious,
    flag: main.n < 30 ? "Historique insuffisant" : ambitious ? "Objectif ambitieux" :
      main.mean !== null && main.mean <= 0 ? "Moyenne historique non positive" : "À l’essai",
    option: optionScenario(plan, ivPct),
  };
}
export type Potential = NonNullable<ReturnType<typeof studyPotential>>;

/** Sensibilité d'une option fictive à la monnaie, jamais une cotation. */
function optionScenario(plan: Plan, ivPct: number | null) {
  if (ivPct == null || !(ivPct > 0 && ivPct <= 500)) return null;
  const value = (spot: number, days: number) =>
    price(spot, plan.entryLevel, days / 365, 0, ivPct / 100, plan.direction === "CALL");
  const premium = value(plan.entryLevel, 30);
  if (!(premium >= 0.01)) return null;
  const change = (spot: number) => round(100 * (value(spot, 23) / premium - 1));
  return { ivPct, target: change(plan.targetSpot), stop: change(plan.stopSpot), flat: change(plan.entryLevel) };
}

/** Garde descriptive v4. La période récente ne participe jamais à la décision. */
export function targetRefusal(plan: Plan, report: Potential | null): string | null {
  if (!report?.ambitious) return null;
  const { n, levels } = report.rows[2].early;
  const usd = (x: number) => x.toFixed(2).replace(".", ",") + " $";
  return `Objectif de ${usd(plan.targetSpot)} trop éloigné. Repère ambitieux à 5 séances de ${usd(levels[2])} sur ${n} cas historiques.`;
}
