/**
 * Opportunités — protocole d'évaluation de l'avis IA et des actualités (PUR).
 *
 * Écrit et GELÉ avant toute lecture de résultat : docs/protocole-ia-opportunites.md.
 * Deux questions séparées : Q1, l'avis IA apporte-t-il quelque chose au filtre
 * local ? Q2, à modèle et consigne identiques, les actualités changent-elles les
 * décisions et leur résultat ? Mesure principale : rendement net directionnel
 * moyen du sous-jacent à une heure (`outcomes/measure.ts`), abstention = 0 ;
 * une donnée manquante n'est ni une perte ni une abstention, elle est rapportée.
 *
 * Lecture seule : ce module ne fait qu'afficher. Aucun résultat ne modifie un
 * score, une règle ou un statut de recommandation.
 *
 * Contrôlé dans test/checks/check-opportunity-protocol.ts.
 */

import { nyDay } from "../marketdata/ny-time";
import { EXECUTION_VERSION } from "../outcomes/types";
import { parseReview, type Review } from "./analysis";

export const PROTOCOL = {
  key: "opportunites-ia-v1",
  frozenAt: "2026-12-27",
  /** `VERSION` de detector.ts au gel ; un contrôle échoue s'ils divergent */
  strategyVersion: 3,
  executionVersion: EXECUTION_VERSION,
  horizon: "1h",
  origin: "LIVE",
  /** Premier jour de l'échantillon prospectif, inscrit le jour de l'activation. Vide : non commencé */
  startDay: null as string | null,
  minSessions: 40,
  minEvents: 60,
  minPairs: 40,
  minCoverage: 0.8,
  maxSymbolShare: 0.4,
  /** Seuil d'intérêt (en % par événement) : en deçà, pas d'apport utile */
  minUsefulPct: 0.05,
  /** Coût maximal d'un appel, en dollars (5 000 jetons à 0,10 $/M, 300 à 0,50 $/M) */
  maxCallCostUsd: 0.00065,
} as const;

export type Protocol = Omit<typeof PROTOCOL, "startDay"> & { startDay: string | null };

/** Une fiche commune et son issue à une heure, telles que lues en base. */
export interface EvaluationRow {
  symbol: string;
  detectedAt: number;
  /** null = cassure commune ; sinon fiche privée, exclue de toute vue commune */
  userId: string | null;
  strategyVersion: number;
  filterPassed: boolean | null;
  analysisState: string;
  analysis: unknown;
  analyzedAt: number | null;
  outcome: {
    origin: string;
    horizon: string;
    executionVersion: number;
    status: string;
    entryAt: number | null;
    netReturnPct: number | null;
  } | null;
}

// ── Incertitude par séance ───────────────────────────────────

/** Quantile 0,975 de Student : table exacte jusqu'à 30 degrés, développement de Cornish-Fisher au-delà (écart < 0,001). */
const T975 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131,
  2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042];
export function t975(df: number): number {
  if (df < 1) return NaN;
  if (df <= 30) return T975[df - 1];
  const z = 1.959963985;
  return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2);
}

export interface ClusteredMean {
  n: number;
  sessions: number;
  mean: number;
  se: number | null;
  low: number | null;
  high: number | null;
}

/**
 * Moyenne et intervalle à 95 % avec un écart-type robuste regroupé par séance :
 * √( G/(G−1) · Σ_séances (Σ_i (d_i − d̄))² ) / N, Student à G−1 degrés.
 */
export function clusteredMean(values: readonly { day: string; value: number }[]): ClusteredMean | null {
  const n = values.length;
  if (!n) return null;
  const mean = values.reduce((a, v) => a + v.value, 0) / n;
  const bySession = new Map<string, number>();
  for (const v of values) bySession.set(v.day, (bySession.get(v.day) ?? 0) + (v.value - mean));
  const g = bySession.size;
  if (g < 2) return { n, sessions: g, mean, se: null, low: null, high: null };
  const ss = [...bySession.values()].reduce((a, s) => a + s * s, 0);
  const se = Math.sqrt((g / (g - 1)) * ss) / n;
  const half = t975(g - 1) * se;
  return { n, sessions: g, mean, se, low: mean - half, high: mean + half };
}

// ── Classement des événements ────────────────────────────────

export type Exclusion =
  | "absent"       // donnée de prix absente : issue non résolue
  | "late"         // avis reçu après l'entrée
  | "timeout"      // pas de réponse dans le délai
  | "failure"      // panne du fournisseur ou réponse illisible
  | "limit"        // plafond atteint
  | "notAsked";    // avis non demandé (suivi local, détection tardive…)

export const EXCLUSION_LABELS: Record<Exclusion, string> = {
  absent: "donnée de prix absente",
  late: "avis reçu après l'entrée",
  timeout: "délai dépassé",
  failure: "panne",
  limit: "plafond atteint",
  notAsked: "avis non demandé",
};

type Scope = "protocol" | "exploratory" | "out";

/** Dans le protocole, exploratoire (antérieur ou non commencé), ou hors champ (privé, autre version, autre mesure). */
export function scopeOf(row: EvaluationRow, protocol: Protocol): Scope {
  if (row.userId !== null) return "out";
  if (row.filterPassed !== true) return "out";
  const o = row.outcome;
  if (o && (o.origin !== protocol.origin || o.horizon !== protocol.horizon)) return "out";
  if (row.strategyVersion !== protocol.strategyVersion || (o && o.executionVersion !== protocol.executionVersion)) return "exploratory";
  if (protocol.startDay === null || nyDay(row.detectedAt) < protocol.startDay) return "exploratory";
  return "protocol";
}

const resolved = (row: EvaluationRow) =>
  row.outcome && row.outcome.status === "RESOLVED" && row.outcome.netReturnPct !== null && row.outcome.entryAt !== null
    ? { r: row.outcome.netReturnPct, entryAt: row.outcome.entryAt }
    : null;

/** Avis principal valide et reçu avant l'entrée, ou la raison de son exclusion. */
function primary(row: EvaluationRow, entryAt: number): { review: Review } | { excluded: Exclusion } {
  const state = row.analysisState;
  if (state === "DONE") {
    const review = parseReview(row.analysis);
    if (!review) return { excluded: "failure" };
    return row.analyzedAt !== null && row.analyzedAt < entryAt ? { review } : { excluded: "late" };
  }
  if (state === "TIMEOUT") return { excluded: "timeout" };
  if (state === "ERROR") return { excluded: "failure" };
  if (state === "LIMIT" || state === "LIMIT_DAY" || state === "LIMIT_MONTH") return { excluded: "limit" };
  return { excluded: "notAsked" };
}

export type Verdict = "NOT_STARTED" | "UNKNOWN" | "GAIN" | "NO_GAIN";

export const VERDICT_LABELS: Record<Verdict, string> = {
  NOT_STARTED: "Protocole non commencé",
  UNKNOWN: "On ne sait pas encore",
  GAIN: "Apport",
  NO_GAIN: "Pas d'apport utile",
};

export interface Decision {
  verdict: Verdict;
  /** Ce qui manque ou ce qui a tranché */
  reasons: string[];
}

function decide(
  stats: ClusteredMean | null,
  checks: { sessions: number; count: number; minCount: number; noun: string; coverage: number | null; symbolShare: number | null },
  protocol: Protocol
): Decision {
  if (protocol.startDay === null) return { verdict: "NOT_STARTED", reasons: ["échantillon prospectif non ouvert"] };
  const reasons: string[] = [];
  if (checks.sessions < protocol.minSessions) reasons.push(`${checks.sessions} séance(s) sur ${protocol.minSessions} requises`);
  if (checks.count < checks.minCount) reasons.push(`${checks.count} ${checks.noun} sur ${checks.minCount} requis`);
  if (checks.coverage === null || checks.coverage < protocol.minCoverage) {
    reasons.push(`couverture ${checks.coverage === null ? "inconnue" : `${Math.round(checks.coverage * 100)} %`} < ${protocol.minCoverage * 100} %`);
  }
  if (checks.symbolShare !== null && checks.symbolShare > protocol.maxSymbolShare) {
    reasons.push(`un titre pèse ${Math.round(checks.symbolShare * 100)} % > ${protocol.maxSymbolShare * 100} %`);
  }
  if (reasons.length || !stats || stats.low === null || stats.high === null) {
    return { verdict: "UNKNOWN", reasons: reasons.length ? reasons : ["intervalle indisponible"] };
  }
  if (stats.low > 0) return { verdict: "GAIN", reasons: ["borne basse de l'intervalle > 0"] };
  if (stats.high < protocol.minUsefulPct) {
    return { verdict: "NO_GAIN", reasons: [`borne haute de l'intervalle < ${protocol.minUsefulPct} %`] };
  }
  return { verdict: "UNKNOWN", reasons: ["l'intervalle contient 0 et le seuil d'intérêt"] };
}

export interface HitRate {
  positive: number;
  retained: number;
}

const hit = (values: number[]): HitRate => ({ positive: values.filter((v) => v > 0).length, retained: values.length });

function concentration(symbols: string[]): { symbol: string; share: number } | null {
  if (!symbols.length) return null;
  const counts = new Map<string, number>();
  for (const s of symbols) counts.set(s, (counts.get(s) ?? 0) + 1);
  const [symbol, n] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return { symbol, share: n / symbols.length };
}

// ── Q1 : l'avis IA et le filtre local ────────────────────────

export interface Q1Report {
  included: number;
  exploratory: number;
  withOutcome: number;
  valid: number;
  coverage: number | null;
  excluded: Record<Exclusion, number>;
  /** Réponses arrivées hors délai (parmi les délais dépassés) */
  lateAnswers: number;
  sessions: number;
  topSymbol: { symbol: string; share: number } | null;
  /** Moyennes par événement valide : filtre seul, sélection par l'IA (abstention = 0) */
  localMean: number | null;
  aiMean: number | null;
  /** Écart IA − filtre, avec son intervalle par séance */
  difference: ClusteredMean | null;
  abstentions: number;
  localHit: HitRate;
  aiHit: HitRate;
  decision: Decision;
}

const zero = (): Record<Exclusion, number> => ({ absent: 0, late: 0, timeout: 0, failure: 0, limit: 0, notAsked: 0 });
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function evaluateQ1(rows: readonly EvaluationRow[], protocol: Protocol = PROTOCOL): Q1Report {
  const inScope = rows.filter((r) => scopeOf(r, protocol) === "protocol");
  const excluded = zero();
  let lateAnswers = 0;
  const valid: { day: string; symbol: string; r: number; watch: boolean }[] = [];
  for (const row of inScope) {
    const outcome = resolved(row);
    if (!outcome) {
      excluded.absent++;
      continue;
    }
    const p = primary(row, outcome.entryAt);
    if ("excluded" in p) {
      excluded[p.excluded]++;
      if (p.excluded === "timeout" && typeof (row.analysis as { lateMs?: unknown } | null)?.lateMs === "number") lateAnswers++;
      continue;
    }
    valid.push({ day: nyDay(row.detectedAt), symbol: row.symbol, r: outcome.r, watch: p.review.verdict === "WATCH" });
  }
  const withOutcome = inScope.length - excluded.absent;
  const difference = clusteredMean(valid.map((v) => ({ day: v.day, value: (v.watch ? v.r : 0) - v.r })));
  const sessions = new Set(valid.map((v) => v.day)).size;
  const topSymbol = concentration(valid.map((v) => v.symbol));
  const coverage = withOutcome ? valid.length / withOutcome : null;
  return {
    included: inScope.length,
    exploratory: rows.filter((r) => scopeOf(r, protocol) === "exploratory").length,
    withOutcome,
    valid: valid.length,
    coverage,
    excluded,
    lateAnswers,
    sessions,
    topSymbol,
    localMean: mean(valid.map((v) => v.r)),
    aiMean: mean(valid.map((v) => (v.watch ? v.r : 0))),
    difference,
    abstentions: valid.filter((v) => !v.watch).length,
    localHit: hit(valid.map((v) => v.r)),
    aiHit: hit(valid.filter((v) => v.watch).map((v) => v.r)),
    decision: decide(difference, {
      sessions, count: valid.length, minCount: protocol.minEvents, noun: "événements valides",
      coverage, symbolShare: topSymbol?.share ?? null,
    }, protocol),
  };
}

// ── Q2 : l'effet des actualités ──────────────────────────────

export type PairExclusion = Exclusion | "witnessMissing" | "witnessLate";

export interface Q2Report {
  /** Événements de l'expérience qui avaient des actualités à la détection */
  eligible: number;
  withOutcome: number;
  validPairs: number;
  coverage: number | null;
  excluded: Record<PairExclusion, number>;
  disagreements: number;
  sessions: number;
  topSymbol: { symbol: string; share: number } | null;
  withNewsMean: number | null;
  withoutNewsMean: number | null;
  difference: ClusteredMean | null;
  withNewsHit: HitRate;
  withoutNewsHit: HitRate;
  /** Appels des paires valides (deux chacune) et leur coût maximal */
  calls: number;
  costUsd: number;
  decision: Decision;
}

export function evaluateQ2(rows: readonly EvaluationRow[], protocol: Protocol = PROTOCOL): Q2Report {
  const eligible = rows.filter((r) => {
    const a = r.analysis as { mode?: unknown; newsStatus?: unknown } | null;
    return scopeOf(r, protocol) === "protocol" && a?.mode === "experience" && a?.newsStatus === "ok";
  });
  const excluded: Record<PairExclusion, number> = { ...zero(), witnessMissing: 0, witnessLate: 0 };
  const pairs: { day: string; symbol: string; r: number; withNews: boolean; withoutNews: boolean }[] = [];
  for (const row of eligible) {
    const outcome = resolved(row);
    if (!outcome) {
      excluded.absent++;
      continue;
    }
    const p = primary(row, outcome.entryAt);
    if ("excluded" in p) {
      excluded[p.excluded]++;
      continue;
    }
    const data = row.analysis as { withoutNews?: unknown; controlAt?: unknown };
    const witness = parseReview(data.withoutNews);
    const controlAt = typeof data.controlAt === "string" ? Date.parse(data.controlAt) : NaN;
    if (!witness || !Number.isFinite(controlAt)) {
      excluded.witnessMissing++;
      continue;
    }
    if (!(controlAt < outcome.entryAt)) {
      excluded.witnessLate++;
      continue;
    }
    pairs.push({
      day: nyDay(row.detectedAt), symbol: row.symbol, r: outcome.r,
      withNews: p.review.verdict === "WATCH", withoutNews: witness.verdict === "WATCH",
    });
  }
  const withOutcome = eligible.length - excluded.absent;
  const difference = clusteredMean(pairs.map((p) => ({ day: p.day, value: (p.withNews ? p.r : 0) - (p.withoutNews ? p.r : 0) })));
  const sessions = new Set(pairs.map((p) => p.day)).size;
  const topSymbol = concentration(pairs.map((p) => p.symbol));
  const coverage = withOutcome ? pairs.length / withOutcome : null;
  return {
    eligible: eligible.length,
    withOutcome,
    validPairs: pairs.length,
    coverage,
    excluded,
    disagreements: pairs.filter((p) => p.withNews !== p.withoutNews).length,
    sessions,
    topSymbol,
    withNewsMean: mean(pairs.map((p) => (p.withNews ? p.r : 0))),
    withoutNewsMean: mean(pairs.map((p) => (p.withoutNews ? p.r : 0))),
    difference,
    withNewsHit: hit(pairs.filter((p) => p.withNews).map((p) => p.r)),
    withoutNewsHit: hit(pairs.filter((p) => p.withoutNews).map((p) => p.r)),
    calls: pairs.length * 2,
    costUsd: pairs.length * 2 * protocol.maxCallCostUsd,
    decision: decide(difference, {
      sessions, count: pairs.length, minCount: protocol.minPairs, noun: "paires valides",
      coverage, symbolShare: topSymbol?.share ?? null,
    }, protocol),
  };
}
