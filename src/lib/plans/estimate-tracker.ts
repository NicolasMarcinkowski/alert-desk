/**
 * Mesure de l'écart entre la prime ESTIMÉE et la cotation réelle du contrat.
 *
 * La cotation d'option arrive différée (Yahoo, ~15 min) et seulement pour les
 * contrats détenus en position — ou en direct par la passerelle IBKR, pour les
 * plans de son titulaire. À chaque cotation, on recalcule l'estimation
 * avec le cours du sous-jacent AU MÊME INSTANT (historique court en mémoire)
 * et on garde l'écart. La médiane de ces écarts dit si l'estimation du plan
 * est fiable. État en mémoire du process : il repart de zéro au redémarrage.
 */

import type { Quote } from "@/lib/marketdata/types";
import {
  estimatePremium,
  medianAbs,
  MIN_ERROR_SAMPLES,
  spotAt,
  type Contract,
} from "./estimate";

export interface TrackedPlan {
  planId: string;
  userId: string;
  /** Sous-jacent */
  symbol: string;
  occSymbol: string;
  contract: Contract;
  iv: number;
}

const HISTORY_MS = 45 * 60_000;
const SPACING_MS = 20_000;
const TOLERANCE_MS = 90_000;
const MAX_SAMPLES = 60;

interface TrackerState {
  plans: TrackedPlan[];
  spots: Map<string, { ts: number; last: number }[]>;
  errors: Map<string, { ts: number; pct: number }[]>;
}

const globalRef = globalThis as unknown as { __alertDeskEstimateTracker?: TrackerState };

function state(): TrackerState {
  return (globalRef.__alertDeskEstimateTracker ??= {
    plans: [],
    spots: new Map(),
    errors: new Map(),
  });
}

/** Plans ouverts dont la prime est estimée (rechargés à chaque rafraîchissement du moteur). */
export function setTrackedPlans(plans: TrackedPlan[]): void {
  const s = state();
  // Une volatilité recalée périme les écarts mesurés avec l'ancienne
  const before = new Map(s.plans.map((p) => [p.planId, p.iv]));
  for (const p of plans) {
    if (before.has(p.planId) && before.get(p.planId) !== p.iv) s.errors.delete(p.planId);
  }
  s.plans = plans;
  const ids = new Set(plans.map((p) => p.planId));
  const symbols = new Set(plans.map((p) => p.symbol));
  for (const id of s.errors.keys()) if (!ids.has(id)) s.errors.delete(id);
  for (const symbol of s.spots.keys()) if (!symbols.has(symbol)) s.spots.delete(symbol);
}

/** À brancher sur chaque cotation : sous-jacent → historique ; contrat → mesure d'écart. */
export function trackQuote(quote: Quote): void {
  const s = state();
  if (s.plans.length === 0 || !(quote.last > 0)) return;

  if (s.plans.some((p) => p.symbol === quote.symbol)) {
    const history = s.spots.get(quote.symbol) ?? [];
    const lastPoint = history[history.length - 1];
    if (!lastPoint || quote.ts - lastPoint.ts >= SPACING_MS) {
      history.push({ ts: quote.ts, last: quote.last });
      const from = quote.ts - HISTORY_MS;
      while (history.length > 0 && history[0].ts < from) history.shift();
      s.spots.set(quote.symbol, history);
    }
  }

  for (const plan of s.plans) {
    if (plan.occSymbol === quote.symbol) measure(s, plan, quote.last, quote.ts);
  }
}

/**
 * Cotation réelle d'un contrat par la passerelle IBKR : elle ne mesure que
 * les plans de son titulaire (les autres n'ont pas droit à cette donnée).
 */
export function trackRealQuote(userId: string, occSymbol: string, premium: number, ts: number): void {
  const s = state();
  for (const plan of s.plans) {
    if (plan.userId === userId && plan.occSymbol === occSymbol) measure(s, plan, premium, ts);
  }
}

function measure(s: TrackerState, plan: TrackedPlan, premium: number, ts: number): void {
  const samples = s.errors.get(plan.planId) ?? [];
  // Une cotation inchangée (même instant de marché) ou trop rapprochée de la
  // précédente n'est pas une nouvelle mesure
  const lastSample = samples[samples.length - 1];
  if (lastSample && ts - lastSample.ts < SPACING_MS) return;
  const spot = spotAt(s.spots.get(plan.symbol) ?? [], ts, TOLERANCE_MS);
  if (spot === null) return;
  const estimate = estimatePremium(plan.contract, plan.iv, spot, ts);
  if (estimate === null) return;
  samples.push({ ts, pct: (estimate / premium - 1) * 100 });
  if (samples.length > MAX_SAMPLES) samples.shift();
  s.errors.set(plan.planId, samples);
}

/** Écart médian mesuré (en % de la prime réelle), null tant qu'il y a trop peu de mesures. */
export function estimateError(planId: string): { medianPct: number; samples: number } | null {
  const samples = state().errors.get(planId) ?? [];
  if (samples.length < MIN_ERROR_SAMPLES) return null;
  return { medianPct: medianAbs(samples.map((x) => x.pct))!, samples: samples.length };
}
