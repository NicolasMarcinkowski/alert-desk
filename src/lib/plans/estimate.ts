/**
 * Prime estimée d'un plan suivi — fonctions PURES.
 *
 * L'app n'a pas de cotation d'option en direct : elle estime la prime depuis
 * le cours du sous-jacent (Black-Scholes, taux nul), avec la volatilité
 * implicite fixée à la déclaration (celle qui redonne la prime payée au cours
 * de ce moment-là), puis recalée après chaque clôture sur la cotation du
 * contrat quand elle est exploitable (`recalibratedIv`). C'est une
 * estimation, affichée comme telle, et refusée quand elle serait trompeuse.
 * Garde-fous fixés d'avance, à ne pas retoucher au vu des résultats :
 *  - pas d'estimation à moins de `ESTIMATE_MIN_DTE` jours de l'échéance
 *    (la prime y dépend trop de l'heure et du gamma) ;
 *  - pas de contrat loin de la monnaie (|delta| < `ESTIMATE_MIN_DELTA` : une
 *    erreur de volatilité de 10 % y déplace la prime d'environ 20 %) ;
 *  - pas de publication de résultats avant l'échéance (la volatilité
 *    s'effondre après l'annonce), date inconnue = refus.
 */

import { nyDay } from "@/lib/marketdata/ny-time";
import { delta, impliedVol, price } from "@/lib/options/black-scholes";
import {
  BROKER_ORDERS_BELOW_DTE,
  daysBetween,
  planLabel,
  type ExitAlert,
  type PlanDraft,
  type PutCall,
} from "./plan";
import type { RiskContext } from "./risk";

export const ESTIMATE_MIN_DTE = BROKER_ORDERS_BELOW_DTE;
export const ESTIMATE_MIN_DELTA = 0.35;
/** Écart médian mesuré au-delà duquel l'estimation est dite peu fiable (%). */
export const UNRELIABLE_ABOVE_PCT = 15;
/** Mesures nécessaires avant d'annoncer un écart. */
export const MIN_ERROR_SAMPLES = 5;
/**
 * Fourchette acheteur-vendeur maximale d'une cotation qui recale la
 * volatilité, en % de son milieu : au-delà, le milieu est incertain de plus
 * de la moitié du seuil « peu fiable ».
 */
export const RECAL_MAX_SPREAD_PCT = 15;
/** Une volatilité qui double ou se divise par deux d'un jour à l'autre est tenue pour une donnée aberrante. */
export const RECAL_MAX_RATIO = 2;
const RATE = 0;
const YEAR_MS = 365 * 86_400_000;

export interface Contract {
  putCall: PutCall;
  strike: number;
  /** yyyy-mm-dd */
  expiry: string;
}

/** Années jusqu'à la clôture de la séance d'échéance (21:00 UTC), jamais négatif. */
export function yearsToExpiry(expiry: string, nowMs: number): number {
  return Math.max(0, (Date.parse(`${expiry}T21:00:00Z`) - nowMs) / YEAR_MS);
}

/**
 * Volatilité figée à la déclaration, ou la raison pour laquelle la prime de
 * ce contrat ne sera pas estimée.
 */
export function entryIv(
  contract: Contract & { entryPremium: number },
  ctx: Pick<RiskContext, "spot" | "today" | "earnings"> & { nowMs: number }
): { iv: number } | { reason: string } {
  const dte = daysBetween(ctx.today, contract.expiry);
  if (dte < ESTIMATE_MIN_DTE) {
    return { reason: `échéance à moins de ${ESTIMATE_MIN_DTE} jours` };
  }
  const e = ctx.earnings;
  if (e !== null) {
    if (!e.known) return { reason: "date de résultats inconnue" };
    if (e.date !== null && e.date <= contract.expiry) {
      return { reason: "résultats publiés avant l'échéance" };
    }
    if (e.date === null && dte > e.horizonDays) {
      return { reason: `calendrier de résultats connu sur ${e.horizonDays} jours seulement` };
    }
  }
  if (ctx.spot === null || ctx.spot <= 0) {
    return { reason: "cours du sous-jacent indisponible" };
  }
  const isCall = contract.putCall === "CALL";
  const years = yearsToExpiry(contract.expiry, ctx.nowMs);
  const iv = impliedVol(contract.entryPremium, ctx.spot, contract.strike, years, RATE, isCall);
  if (iv === null) return { reason: "prime incohérente avec le cours du sous-jacent" };
  const d = Math.abs(delta(ctx.spot, contract.strike, years, RATE, iv, isCall));
  if (d < ESTIMATE_MIN_DELTA) {
    return { reason: "contrat trop loin de la monnaie pour une estimation fiable" };
  }
  return { iv };
}

/**
 * Prime estimée au cours `spot`, à l'instant `nowMs`. `null` quand il reste
 * moins de `ESTIMATE_MIN_DTE` jours : l'estimation s'arrête, elle ne se
 * dégrade pas en silence.
 */
export function estimatePremium(
  contract: Contract,
  iv: number,
  spot: number,
  nowMs: number
): number | null {
  if (!(spot > 0) || !(iv > 0)) return null;
  if (daysBetween(nyDay(nowMs), contract.expiry) < ESTIMATE_MIN_DTE) return null;
  const years = yearsToExpiry(contract.expiry, nowMs);
  return price(spot, contract.strike, years, RATE, iv, contract.putCall === "CALL");
}

export interface ContractQuote {
  bid: number | null;
  ask: number | null;
  /** Cours du sous-jacent au même instant */
  spot: number;
  /** Instant de la cotation, epoch ms */
  atMs: number;
}

/**
 * Volatilité recalée sur une cotation du contrat (milieu de fourchette), ou
 * la raison de ne pas recaler — la volatilité en place reste alors en usage.
 */
export function recalibratedIv(
  contract: Contract,
  quote: ContractQuote,
  currentIv: number
): { iv: number } | { reason: string } {
  if (daysBetween(nyDay(quote.atMs), contract.expiry) < ESTIMATE_MIN_DTE) {
    return { reason: `échéance à moins de ${ESTIMATE_MIN_DTE} jours` };
  }
  const { bid, ask } = quote;
  if (bid === null || ask === null || !(bid > 0) || !(ask >= bid)) {
    return { reason: "fourchette absente" };
  }
  const mid = (bid + ask) / 2;
  const spreadPct = ((ask - bid) / mid) * 100;
  if (spreadPct > RECAL_MAX_SPREAD_PCT) {
    return { reason: `fourchette trop large (${spreadPct.toFixed(0)} % du milieu)` };
  }
  if (!(quote.spot > 0)) return { reason: "cours du sous-jacent indisponible" };
  const iv = impliedVol(
    mid,
    quote.spot,
    contract.strike,
    yearsToExpiry(contract.expiry, quote.atMs),
    RATE,
    contract.putCall === "CALL"
  );
  if (iv === null) return { reason: "cotation incohérente avec le cours du sous-jacent" };
  const ratio = iv / currentIv;
  if (!(ratio <= RECAL_MAX_RATIO && ratio >= 1 / RECAL_MAX_RATIO)) {
    return { reason: "volatilité hors bornes par rapport à la précédente" };
  }
  return { iv };
}

/** Dernier jour où une sortie sur prime est surveillée (yyyy-mm-dd). */
export function lastEstimateDay(expiry: string): string {
  return new Date(Date.parse(`${expiry}T00:00:00Z`) - ESTIMATE_MIN_DTE * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** Niveaux de prime des sorties : +gain % et −perte % autour de la prime payée. */
export function premiumLevels(
  entryPremium: number,
  targetPct: number | null,
  stopPct: number | null
): { target: number | null; stop: number | null } {
  return {
    target: targetPct === null ? null : entryPremium * (1 + targetPct / 100),
    stop: stopPct === null ? null : entryPremium * (1 - stopPct / 100),
  };
}

/**
 * Alertes de sortie sur la prime estimée : règles de prix dont la valeur
 * observée est l'estimation (paramètre `option` de la règle), pas le cours.
 */
export function premiumExitAlerts(plan: PlanDraft): ExitAlert[] {
  const { target, stop } = premiumLevels(
    plan.entryPremium,
    plan.premiumTargetPct,
    plan.premiumStopPct
  );
  const label = planLabel(plan);
  const alerts: ExitAlert[] = [];
  if (target !== null) {
    alerts.push({
      role: "premiumTarget",
      type: "PRICE_ABOVE",
      threshold: target,
      note: `Plan ${label} : gain visé sur la prime atteint, vendre`,
    });
  }
  if (stop !== null) {
    alerts.push({
      role: "premiumStop",
      type: "PRICE_BELOW",
      threshold: stop,
      note: `Plan ${label} : perte acceptée sur la prime atteinte, sortir`,
    });
  }
  return alerts;
}

/** Cours du sous-jacent le plus proche de `ts` dans l'historique, à `toleranceMs` près. */
export function spotAt(
  history: readonly { ts: number; last: number }[],
  ts: number,
  toleranceMs: number
): number | null {
  let best: { gap: number; last: number } | null = null;
  for (const point of history) {
    const gap = Math.abs(point.ts - ts);
    if (gap <= toleranceMs && (!best || gap < best.gap)) best = { gap, last: point.last };
  }
  return best?.last ?? null;
}

/** Médiane des valeurs absolues, null sans valeur. */
export function medianAbs(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.map(Math.abs).sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
