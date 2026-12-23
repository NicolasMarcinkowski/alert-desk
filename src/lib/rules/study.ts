/**
 * Étude historique des règles — PURE (aucune I/O, aucun prisma).
 *
 * Rejoue chaque règle jour par jour sur l'historique journalier, exactement
 * comme le scanner de clôture l'aurait vue ce jour-là (mêmes fonctions, même
 * fenêtre de 500 séances, horloge placée à la séance évaluée), simule l'issue
 * avec `replaySetup`, puis juge la règle selon un protocole FIGÉ avant de voir
 * les chiffres (`STUDY_PROTOCOL`).
 *
 * Garde-fous contre l'auto-illusion :
 *  - causalité : une règle ne reçoit que les bougies jusqu'à la séance du
 *    signal ; les bougies suivantes ne servent qu'à simuler l'issue ;
 *  - pas de chevauchement : un seul signal ouvert par règle et par titre, et
 *    trois jours de calme après une résolution (comme le scanner) ;
 *  - coûts déduits (10 points de base aller-retour, convertis en R) ;
 *  - référence appariée : pour chaque trade, l'espérance du MÊME plan
 *    d'exécution appliqué un jour QUELCONQUE sur le même titre, dans le même
 *    sens, le même régime et la même période. L'avantage d'une règle est
 *    l'écart à cette référence : il isole ce que valent ses conditions
 *    d'entrée, ni la dérive de titres gagnants ni la façon d'entrer et de
 *    sortir. Une règle dont le plan n'est pas reproduit à l'identique hors
 *    signal (`reference-plans.ts`) ne peut pas être validée ;
 *  - rendements à horizon fixe mesurés sur TOUS les signaux, y compris ceux
 *    qui n'ont pas déclenché d'entrée : conditionner sur le franchissement
 *    ultérieur d'un niveau serait lire l'avenir ;
 *  - test en grappes par séance (les signaux d'un même jour sont corrélés) ;
 *  - tests multiples corrigés par Benjamini-Hochberg ;
 *  - les deux dernières années forment un échantillon final intact : une
 *    règle n'est validée que si elle y confirme.
 */

import { atr } from "@/lib/indicators";
import type { Bar } from "@/lib/marketdata/bars";
import { classifyRegime } from "@/lib/marketdata/regime";
import { replaySetup, type ReplayableSetup } from "@/lib/setups/replay";
import { isSkip, type SetupSignal, type StrategyInput } from "@/lib/setups/strategies";
import { PLANS, PLAN_DESCRIPTIONS } from "./plan";
import type {
  HorizonStat,
  ReferenceKind,
  RuleDefinition,
  RuleStudy,
  RuleVerdict,
  SampleStat,
} from "./types";

/** Protocole FIGÉ le 23 déc. 2026 — le modifier après coup invalide les verdicts. */
export const STUDY_PROTOCOL = {
  /** Fenêtre de bougies passée à la règle, identique au scanner (2 ans). */
  windowBars: 500,
  costBps: 10,
  /** Échantillon final intact : les N derniers jours calendaires. */
  holdoutDays: 730,
  /** Jours calendaires de calme après une résolution (comme le scanner). */
  quietDays: 3,
  minDevTrades: 100,
  minDevSessions: 60,
  minEdgeR: 0.05,
  /** Taux de fausses découvertes toléré (Benjamini-Hochberg). */
  fdr: 0.05,
  minHoldoutTrades: 20,
  /** En dessous, une case de référence est jugée trop bruitée : on élargit. */
  minBaselineCell: 20,
} as const;

const DAY_MS = 86_400_000;
const HORIZONS = [1, 5, 20] as const;
const HORIZON_KEYS = ["1d", "5d", "20d"] as const;

export interface SymbolSeries {
  symbol: string;
  etf: boolean;
  /** Bougies journalières CLOSES, triées par date croissante. */
  bars: Bar[];
}

export interface StudyOptions {
  /** Rend la main entre deux lots de calcul (le serveur doit rester réactif). */
  pause?: () => Promise<void>;
  /** Horodatage inscrit dans le résultat (défaut : maintenant). */
  computedAt?: number;
}

type Sample = "dev" | "holdout";

interface Trade {
  symbol: string;
  day: string;
  dir: 1 | -1;
  sample: Sample;
  regime: string;
  netR: number;
  days: number;
  baseR: number | null;
}

/** Rendements à horizon fixe d'un SIGNAL (qu'il ait ou non déclenché une entrée). */
interface Observation {
  fwd: (number | null)[];
  baseFwd: (number | null)[];
  spyExcess: (number | null)[];
}

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function mean(values: number[]): number | null {
  if (!values.length) return null;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

/** Intervalle de Wilson à 95 % pour k succès sur n. */
export function wilson(k: number, n: number): [number, number] | null {
  if (n <= 0) return null;
  const z = 1.959963984540054;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const radius = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, center - radius), Math.min(1, center + radius)];
}

/** Fonction de répartition de la loi normale (Abramowitz-Stegun 7.1.26). */
export function normalCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const poly =
    t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/**
 * Benjamini-Hochberg : indices des hypothèses retenues au taux `fdr`.
 * `pValues[i] === null` = hypothèse non testée (exclue de la famille).
 */
export function benjaminiHochberg(pValues: (number | null)[], fdr: number): Set<number> {
  const tested = pValues
    .map((p, i) => ({ p, i }))
    .filter((x): x is { p: number; i: number } => x.p !== null)
    .sort((a, b) => a.p - b.p);
  const m = tested.length;
  let cutoff = -1;
  tested.forEach((x, rank) => {
    if (x.p <= ((rank + 1) / m) * fdr) cutoff = rank;
  });
  return new Set(tested.slice(0, cutoff + 1).map((x) => x.i));
}

/** Cases de moyenne avec repli vers une case plus large quand l'effectif est trop faible. */
class Cells {
  private readonly map = new Map<string, { sum: number; n: number }>();
  add(keys: string[], value: number): void {
    for (const key of keys) {
      const cell = this.map.get(key);
      if (cell) {
        cell.sum += value;
        cell.n++;
      } else {
        this.map.set(key, { sum: value, n: 1 });
      }
    }
  }
  /** Première case, de la plus fine à la plus large, d'effectif suffisant. */
  mean(keys: string[]): number | null {
    for (const key of keys) {
      const cell = this.map.get(key);
      if (cell && cell.n >= STUDY_PROTOCOL.minBaselineCell) return cell.sum / cell.n;
    }
    return null;
  }
}

function cellKeys(prefix: string, regime: string, sample: Sample): string[] {
  return [`${prefix}|${regime}|${sample}`, `${prefix}|*|${sample}`, `${prefix}|*|*`];
}

type Simulation =
  | { kind: "open" }
  | { kind: "cancelled"; resolvedAt: number }
  | { kind: "resolved"; netR: number; days: number; resolvedAt: number };

/** Simule un signal émis à l'indice `i` (bougies suivantes = l'avenir du signal). */
function simulate(setup: ReplayableSetup, bars: Bar[], i: number): Simulation {
  const from = Math.max(0, i - 6);
  const to = Math.min(bars.length, i + 1 + setup.entryWindowDays + setup.timeStopDays + 3);
  const slice = bars.slice(from, to);
  const { activation, resolution } = replaySetup(setup, slice);
  if (!resolution) return { kind: "open" };
  if (resolution.state === "CANCELLED" || resolution.outcomeR === null || !activation) {
    return { kind: "cancelled", resolvedAt: resolution.resolvedAtMs };
  }
  // Plan ancré : le stop suit l'ouverture réelle, le risque est donc |entrée − stop|.
  const shift = setup.entryMode === "next_open_anchored" ? activation.fill - setup.entry : 0;
  const risk = Math.abs(activation.fill - (setup.stop + shift));
  const costR = ((STUDY_PROTOCOL.costBps / 10_000) * activation.fill) / risk;
  const endIndex = slice.findIndex((b) => b.t === resolution.resolvedAtMs);
  return {
    kind: "resolved",
    netR: resolution.outcomeR - costR,
    days: endIndex - activation.barIndex + 1,
    resolvedAt: resolution.resolvedAtMs,
  };
}

function toReplayable(signal: SetupSignal, day: string): ReplayableSetup {
  return {
    direction: signal.direction,
    entry: signal.entry,
    stop: signal.stop,
    target1: signal.target1,
    timeStopDays: signal.timeStopDays,
    entryMode: signal.entryMode,
    entryWindowDays: signal.entryWindowDays,
    cancelGapAtr: signal.cancelGapAtr,
    exitRule: signal.exitRule,
    atrAtSignal: signal.atrAtSignal,
    signalDay: day,
  };
}

interface Prepared {
  symbol: string;
  etf: boolean;
  bars: Bar[];
  days: string[];
  regime: string[];
  sample: Sample[];
  /** Rendement net (%) d'un achat à l'ouverture de i+1 revendu à la clôture de i+N. */
  fwd: (number | null)[][];
  spyFwd: (number | null)[][];
}

function sampleStat(trades: Trade[]): SampleStat {
  const n = trades.length;
  const wins = trades.filter((t) => t.netR > 0).length;
  const interval = wilson(wins, n);
  const based = trades.filter((t) => t.baseR !== null);
  const edges = based.map((t) => t.netR - (t.baseR as number));
  const edgeR = mean(edges);
  let tStat: number | null = null;
  if (edgeR !== null) {
    // Variance robuste aux grappes : les trades d'une même séance ne sont pas indépendants.
    const bySession = new Map<string, number>();
    based.forEach((t, k) => {
      bySession.set(t.day, (bySession.get(t.day) ?? 0) + (edges[k] - edgeR));
    });
    const sessions = bySession.size;
    if (sessions >= 2) {
      let sumSquares = 0;
      for (const v of bySession.values()) sumSquares += v * v;
      const variance = (sessions / (sessions - 1)) * (sumSquares / (edges.length * edges.length));
      if (variance > 0) tStat = edgeR / Math.sqrt(variance);
    }
  }
  return {
    n,
    sessions: new Set(trades.map((t) => t.day)).size,
    expectancyR: mean(trades.map((t) => t.netR)),
    winRate: n ? wins / n : null,
    wilsonLow: interval?.[0] ?? null,
    wilsonHigh: interval?.[1] ?? null,
    baselineR: mean(based.map((t) => t.baseR as number)),
    edgeR,
    tStat,
    pValue: tStat === null ? null : 1 - normalCdf(tStat),
  };
}

function horizonStat(trades: Observation[], k: number): HorizonStat {
  const values = trades.map((t) => t.fwd[k]).filter((v): v is number => v !== null);
  const edges: number[] = [];
  const excess: number[] = [];
  for (const t of trades) {
    const f = t.fwd[k];
    const b = t.baseFwd[k];
    const s = t.spyExcess[k];
    if (f !== null && b !== null) edges.push(f - b);
    if (s !== null) excess.push(s);
  }
  return {
    n: values.length,
    meanNetPct: mean(values),
    winRate: values.length ? values.filter((v) => v > 0).length / values.length : null,
    edgePct: mean(edges),
    excessSpyPct: mean(excess),
  };
}

function judge(
  development: SampleStat,
  holdout: SampleStat,
  significant: boolean,
  reference: ReferenceKind,
  mismatches: number
): { verdict: RuleVerdict; reasons: string[] } {
  const P = STUDY_PROTOCOL;
  const devChecks: [boolean, string][] = [
    [development.n >= P.minDevTrades, `moins de ${P.minDevTrades} cas sur la période d'étude (${development.n})`],
    [development.sessions >= P.minDevSessions, `moins de ${P.minDevSessions} séances distinctes (${development.sessions})`],
    [(development.expectancyR ?? -1) > 0, "espérance nette négative ou nulle sur la période d'étude"],
    [(development.edgeR ?? -1) >= P.minEdgeR, "avantage inférieur à +0,05 R face à une entrée quelconque"],
    [significant, "avantage non distinguable du hasard une fois corrigé du nombre de règles testées"],
  ];
  const holdChecks: [boolean, string][] = [
    [holdout.n >= P.minHoldoutTrades, `moins de ${P.minHoldoutTrades} cas sur les deux dernières années (${holdout.n})`],
    [(holdout.expectancyR ?? -1) > 0, "espérance négative ou nulle sur les deux dernières années"],
    [(holdout.edgeR ?? -1) > 0, "aucun avantage sur les deux dernières années"],
  ];
  const reasons = [...devChecks, ...holdChecks].filter(([ok]) => !ok).map(([, why]) => why);
  // Sans référence à plan IDENTIQUE, l'avantage peut venir du plan et non de la règle.
  if (reference === "aucune") {
    reasons.push("plan non reproductible hors signal : avantage non mesurable");
  } else if (reference === "approchée") {
    reasons.push("référence seulement approchée : l'avantage peut venir du plan d'exécution, pas de la règle");
  } else if (mismatches > 0) {
    reasons.push(`référence différente du plan réel sur ${mismatches} signal(aux)`);
  }
  if (reasons.length === 0) return { verdict: "VALIDEE", reasons };
  const positiveInDev = (development.expectancyR ?? -1) > 0 && (development.edgeR ?? -1) > 0;
  const holdoutTooSmall = holdout.n < P.minHoldoutTrades;
  const holdoutAgrees = (holdout.expectancyR ?? -1) > 0 && (holdout.edgeR ?? -1) > 0;
  if (positiveInDev && (holdoutTooSmall || holdoutAgrees)) {
    return { verdict: "EN_OBSERVATION", reasons };
  }
  return { verdict: "NON_CONCLUANTE", reasons };
}

/**
 * Étudie toutes les règles sur toutes les séries. `spy` sert au régime de
 * marché et à la comparaison de rendement. Le résultat est complet et
 * autonome : verdicts, raisons et rangs compris.
 */
export async function runStudy(
  rules: readonly RuleDefinition[],
  series: readonly SymbolSeries[],
  spy: Bar[],
  options: StudyOptions = {}
): Promise<RuleStudy[]> {
  const P = STUDY_PROTOCOL;
  const pause = options.pause ?? (async () => {});
  if (!spy.length || !series.length) return [];

  const lastT = spy[spy.length - 1].t;
  const holdoutFrom = dayOf(lastT - P.holdoutDays * DAY_MS);
  const costPct = P.costBps / 100;

  // --- Régime de marché par séance (clôtures SPY strictement antérieures)
  const regimeByDay = new Map<string, string>();
  const spyByDay = new Map<string, Bar>();
  for (const b of spy) {
    const day = dayOf(b.t);
    spyByDay.set(day, b);
    regimeByDay.set(day, classifyRegime(spy, b.t + 6 * 3_600_000));
  }
  await pause();

  // --- Préparation par titre + références « entrée un jour quelconque »
  const planBase = new Cells();
  const fwdBase = new Cells();
  const prepared: Prepared[] = [];
  for (const s of series) {
    const bars = s.bars;
    const n = bars.length;
    const days = bars.map((b) => dayOf(b.t));
    const regime = days.map((d) => regimeByDay.get(d) ?? "UNKNOWN");
    const sample: Sample[] = days.map((d) => (d < holdoutFrom ? "dev" : "holdout"));
    const fwd: (number | null)[][] = [];
    const spyFwd: (number | null)[][] = [];
    for (let i = 0; i < n; i++) {
      const entry = bars[i + 1];
      const spyEntry = entry ? spyByDay.get(days[i + 1]) : undefined;
      fwd.push(
        HORIZONS.map((h) => {
          const exit = bars[i + h];
          return entry && exit && entry.o > 0 ? (exit.c / entry.o - 1) * 100 : null;
        })
      );
      spyFwd.push(
        HORIZONS.map((h) => {
          const exit = bars[i + h] ? spyByDay.get(days[i + h]) : undefined;
          return spyEntry && exit && spyEntry.o > 0 ? (exit.c / spyEntry.o - 1) * 100 : null;
        })
      );
    }
    prepared.push({ symbol: s.symbol, etf: s.etf, bars, days, regime, sample, fwd, spyFwd });

    for (let i = 20; i < n - 1; i++) {
      // Rendements à horizon fixe d'un jour quelconque, dans chaque sens
      for (const dir of [1, -1] as const) {
        HORIZONS.forEach((_, k) => {
          const gross = fwd[i][k];
          if (gross === null) return;
          fwdBase.add(cellKeys(`${s.symbol}|${dir}|h${k}`, regime[i], sample[i]), dir * gross - costPct);
        });
      }
      // Même plan appliqué un jour quelconque (ATR sur la fenêtre du scanner)
      const from = Math.max(0, i - (P.windowBars - 1));
      const atr14 = atr(
        bars.slice(from, i).map((b) => b.h),
        bars.slice(from, i).map((b) => b.l),
        bars.slice(from, i).map((b) => b.c),
        14
      );
      if (atr14 === null || !(atr14 > 0)) continue;
      for (const planName of ["COURT", "SUIVI"] as const) {
        const plan = PLANS[planName];
        for (const dir of [1, -1] as const) {
          const entry = bars[i].c;
          const sim = simulate(
            {
              direction: dir > 0 ? "CALL" : "PUT",
              entry,
              stop: entry - dir * plan.stopAtr * atr14,
              target1: entry + dir * plan.targetAtr * atr14,
              timeStopDays: plan.timeStopDays,
              entryMode: "next_open_anchored",
              entryWindowDays: 0,
              cancelGapAtr: plan.cancelGapAtr,
              exitRule: "levels",
              atrAtSignal: atr14,
              signalDay: days[i],
            },
            bars,
            i
          );
          if (sim.kind === "resolved") {
            planBase.add(cellKeys(`${s.symbol}|${dir}|${planName}`, regime[i], sample[i]), sim.netR);
          }
        }
      }
    }
    await pause();
  }

  /** La règle telle que le scanner l'aurait évaluée à la clôture de la séance i. */
  const inputAt = (p: Prepared, i: number): StrategyInput => ({
    symbol: p.symbol,
    etf: p.etf,
    bars: p.bars.slice(Math.max(0, i - (P.windowBars - 1)), i + 1),
    live: p.bars[i].c,
    options: null,
    ivRank: null,
    // Calendrier des résultats non rejouable sur dix ans : filtre neutre
    // (le scanner réel, lui, bloque les titres à 14 jours d'une publication).
    earnings: { known: true, date: null },
    now: p.bars[i].t + 6 * 3_600_000,
  });

  // --- Rejeu de chaque règle
  const drafts: (Omit<RuleStudy, "significant" | "verdict" | "reasons" | "rank">)[] = [];
  for (const rule of rules) {
    const trades: Trade[] = [];
    const observations: Observation[] = [];
    let signals = 0;
    let cancelled = 0;
    let open = 0;
    let mismatches = 0;

    // Référence propre à la règle : son plan, sans ses filtres, chaque jour possible.
    const reference = rule.reference;
    if (reference) {
      for (const p of prepared) {
        for (let i = 30; i < p.bars.length - 1; i++) {
          const ref = reference(inputAt(p, i));
          if (ref === null || isSkip(ref)) continue;
          const sim = simulate(toReplayable(ref, p.days[i]), p.bars, i);
          if (sim.kind !== "resolved") continue;
          const dir = ref.direction === "CALL" ? 1 : -1;
          planBase.add(
            cellKeys(`${p.symbol}|${dir}|ref:${rule.key}`, p.regime[i], p.sample[i]),
            sim.netR
          );
        }
        await pause();
      }
    }
    // Les règles « détecteur » partagent les cases de leur plan commun.
    const baseKey = reference ? `ref:${rule.key}` : rule.plan === "PLAYBOOK" ? null : rule.plan;

    for (const p of prepared) {
      let busyUntil = -Infinity;
      let lastSignalDay = "";
      for (let i = 30; i < p.bars.length; i++) {
        const bar = p.bars[i];
        if (bar.t <= busyUntil) continue;
        const input = inputAt(p, i);
        const result = rule.fn(input);
        if (result === null || isSkip(result)) continue;
        // « Fade de séquence » : un seul signal par série (comme le scanner)
        const streakStart = result.context.streakStartDay;
        if (typeof streakStart === "string" && lastSignalDay && lastSignalDay >= streakStart) continue;

        signals++;
        lastSignalDay = p.days[i];
        const dir = result.direction === "CALL" ? 1 : -1;
        // Rendements à horizon fixe : relevés pour TOUT signal, avant de savoir
        // s'il déclenchera une entrée.
        observations.push({
          fwd: p.fwd[i].map((g) => (g === null ? null : dir * g - costPct)),
          baseFwd: HORIZONS.map((_, k) =>
            fwdBase.mean(cellKeys(`${p.symbol}|${dir}|h${k}`, p.regime[i], p.sample[i]))
          ),
          spyExcess: p.fwd[i].map((g, k) => {
            const ref = p.spyFwd[i][k];
            return g === null || ref === null ? null : dir * (g - ref);
          }),
        });
        // Une référence dite identique doit produire exactement le plan de la règle.
        if (reference && rule.referenceKind === "identique") {
          const ref = reference(input);
          const same =
            ref !== null &&
            !isSkip(ref) &&
            ref.direction === result.direction &&
            ref.entry === result.entry &&
            ref.stop === result.stop &&
            ref.target1 === result.target1 &&
            ref.timeStopDays === result.timeStopDays &&
            ref.entryMode === result.entryMode &&
            ref.entryWindowDays === result.entryWindowDays &&
            ref.cancelGapAtr === result.cancelGapAtr &&
            ref.exitRule === result.exitRule;
          if (!same) mismatches++;
        }
        const sim = simulate(toReplayable(result, p.days[i]), p.bars, i);
        if (sim.kind === "open") {
          open++;
          break; // position encore ouverte à la fin des données : plus de signal possible
        }
        busyUntil = sim.resolvedAt + P.quietDays * DAY_MS;
        if (sim.kind === "cancelled") {
          cancelled++;
          continue;
        }
        trades.push({
          symbol: p.symbol,
          day: p.days[i],
          dir,
          sample: p.sample[i],
          regime: p.regime[i],
          netR: sim.netR,
          days: sim.days,
          baseR:
            baseKey === null
              ? null
              : planBase.mean(cellKeys(`${p.symbol}|${dir}|${baseKey}`, p.regime[i], p.sample[i])),
        });
      }
      await pause();
    }

    const dirs = new Set(trades.map((t) => t.dir));
    const regimes = [...new Set(trades.map((t) => t.regime))].sort();
    drafts.push({
      key: rule.key,
      label: rule.label,
      theorem: rule.theorem,
      family: rule.family,
      direction: dirs.size === 2 ? "MIXTE" : rule.direction,
      plan: { name: rule.plan, description: PLAN_DESCRIPTIONS[rule.plan] },
      from: prepared.reduce((min, p) => (p.days[0] && p.days[0] < min ? p.days[0] : min), dayOf(lastT)),
      to: dayOf(lastT),
      holdoutFrom,
      symbols: prepared.length,
      signals,
      cancelled,
      open,
      avgDays: mean(trades.map((t) => t.days)),
      development: sampleStat(trades.filter((t) => t.sample === "dev")),
      holdout: sampleStat(trades.filter((t) => t.sample === "holdout")),
      overall: sampleStat(trades),
      horizons: {
        "1d": horizonStat(observations, 0),
        "5d": horizonStat(observations, 1),
        "20d": horizonStat(observations, 2),
      },
      reference: rule.referenceKind,
      referenceMismatches: mismatches,
      byRegime: regimes.map((regime) => {
        const stat = sampleStat(trades.filter((t) => t.regime === regime));
        return { regime, n: stat.n, expectancyR: stat.expectancyR, edgeR: stat.edgeR };
      }),
      computedAt: new Date(options.computedAt ?? Date.now()).toISOString(),
    });
  }

  // --- Tests multiples, verdicts, rangs
  const significant = benjaminiHochberg(
    drafts.map((d) => (d.development.n >= P.minDevTrades ? d.development.pValue : null)),
    P.fdr
  );
  const studies: RuleStudy[] = drafts.map((d, i) => ({
    ...d,
    significant: significant.has(i),
    ...judge(d.development, d.holdout, significant.has(i), d.reference, d.referenceMismatches),
    rank: null,
  }));
  let rank = 0;
  for (const verdict of ["VALIDEE", "EN_OBSERVATION"] as const) {
    studies
      .filter((s) => s.verdict === verdict)
      .sort((a, b) => (b.overall.edgeR ?? -Infinity) - (a.overall.edgeR ?? -Infinity))
      .forEach((s) => {
        s.rank = ++rank;
      });
  }
  // HORIZON_KEYS documente l'ordre des colonnes fwd / baseFwd / spyExcess.
  void HORIZON_KEYS;
  return studies;
}
