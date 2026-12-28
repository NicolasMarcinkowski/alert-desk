/**
 * Portefeuille simulé — exécution des ordres et comptes (PUR).
 *
 * Un ordre s'exécute sur une cotation RÉELLE postérieure à la décision : achat
 * au prix vendeur, revente au prix acheteur, frais déduits. Le contrat n'est
 * pas choisi après coup : il découle mécaniquement de la demande (échéance la
 * plus proche à au moins N jours, rang du prix d'exercice autour de la monnaie).
 *
 * Tous les montants sont des entiers en cents : aucune dérive d'arrondi.
 */

import { PAPER_RULES as R, type Moneyness, type Right } from "./rules";

export interface Leg {
  /** Symbole OCC du contrat standard (absent : contrat ajusté, écarté) */
  contract?: string;
  strike: number;
  bid: number | null;
  ask: number | null;
}

const DAY_MS = 86_400_000;
const cents = (dollars: number) => Math.round(dollars * 100);

/** Frais d'un ordre de `contracts` contrats, en cents. */
export function feeCents(contracts: number): number {
  return Math.max(R.minFeeCents, R.feePerContractCents * contracts);
}

/**
 * Échéance à retenir : la première à au moins `minDays` jours du jour NY de
 * la décision. `expirations` : dates Yahoo en secondes UTC (minuit du jour d'échéance).
 */
export function pickExpiry(
  expirations: readonly number[],
  today: string,
  minDays: number
): number | null {
  const from = Date.parse(`${today}T00:00:00Z`) + minDays * DAY_MS;
  const eligible = expirations.filter((e) => e * 1000 >= from).sort((a, b) => a - b);
  return eligible[0] ?? null;
}

/**
 * Contrat à retenir dans une échéance. « À la monnaie » = prix d'exercice le
 * plus proche du cours (le plus bas en cas d'égalité) ; OTM1/OTM2 = un ou deux
 * rangs hors de la monnaie (au-dessus pour un call, en dessous pour un put) ;
 * ITM1 = un rang dans la monnaie.
 */
export function pickLeg(
  legs: readonly Leg[],
  spot: number,
  right: Right,
  moneyness: Moneyness
): Leg | null {
  const sorted = legs.filter((l) => l.contract).sort((a, b) => a.strike - b.strike);
  if (sorted.length === 0) return null;
  let atm = 0;
  for (let i = 1; i < sorted.length; i++) {
    if (Math.abs(sorted[i].strike - spot) < Math.abs(sorted[atm].strike - spot)) atm = i;
  }
  const steps = { ITM1: -1, ATM: 0, OTM1: 1, OTM2: 2 }[moneyness];
  return sorted[atm + (right === "CALL" ? steps : -steps)] ?? null;
}

export type OpenFill =
  | { ok: true; contracts: number; priceCents: number; feesCents: number; cashDeltaCents: number }
  | { ok: false; reason: string; retry: boolean };

/**
 * Achat au prix vendeur. Si la trésorerie ne couvre pas tous les contrats
 * demandés, le nombre est réduit ; s'il n'en couvre aucun, l'ordre échoue.
 * `retry` : la cotation n'est pas exploitable maintenant, elle peut le devenir.
 */
export function openFill(input: {
  bid: number | null;
  ask: number | null;
  contracts: number;
  cashCents: number;
}): OpenFill {
  const { bid, ask } = input;
  if (bid === null || ask === null || bid <= 0 || ask <= bid) {
    return { ok: false, reason: "pas de cotation à deux prix", retry: true };
  }
  if ((ask - bid) / ((ask + bid) / 2) > R.maxSpreadOfMid) {
    return { ok: false, reason: "fourchette trop large pour un achat réaliste", retry: true };
  }
  const priceCents = cents(ask);
  let contracts = input.contracts;
  while (contracts > 0 && contracts * priceCents * R.multiplier + feeCents(contracts) > input.cashCents) {
    contracts--;
  }
  if (contracts === 0) {
    return { ok: false, reason: "trésorerie insuffisante pour un seul contrat", retry: false };
  }
  const feesCents = feeCents(contracts);
  return {
    ok: true,
    contracts,
    priceCents,
    feesCents,
    cashDeltaCents: -(contracts * priceCents * R.multiplier + feesCents),
  };
}

export type CloseFill =
  | { ok: true; priceCents: number; feesCents: number; cashDeltaCents: number }
  | { ok: false; reason: string };

/** Revente au prix acheteur. Sans acheteur, pas de revente : on réessaiera. */
export function closeFill(input: { bid: number | null; contracts: number }): CloseFill {
  if (input.bid === null || input.bid <= 0) return { ok: false, reason: "aucun acheteur coté" };
  const priceCents = cents(input.bid);
  const feesCents = feeCents(input.contracts);
  return {
    ok: true,
    priceCents,
    feesCents,
    cashDeltaCents: input.contracts * priceCents * R.multiplier - feesCents,
  };
}

/** À l'échéance, sans revente possible : valeur intrinsèque, sans frais. */
export function expirySettlement(input: {
  right: Right;
  strike: number;
  spot: number;
  contracts: number;
}): { priceCents: number; cashDeltaCents: number } {
  const intrinsic =
    input.right === "CALL" ? input.spot - input.strike : input.strike - input.spot;
  const priceCents = Math.max(0, cents(intrinsic));
  return { priceCents, cashDeltaCents: input.contracts * priceCents * R.multiplier };
}

/**
 * Un ordre peut-il s'exécuter maintenant ? Séance ouverte, et vingt minutes
 * passées depuis la décision ET depuis l'ouverture : la cotation différée lue
 * à cet instant est alors postérieure à la décision.
 * Minutes de la journée à New York ; `decidedMinute` = null si la décision
 * date d'un jour précédent.
 */
export function canFill(input: {
  weekday: boolean;
  nowMinute: number;
  openMinute: number;
  closeMinute: number;
  decidedMinute: number | null;
}): boolean {
  if (!input.weekday) return false;
  const earliest =
    Math.max(input.openMinute, input.decidedMinute ?? input.openMinute) + R.quoteDelayMinutes;
  return input.nowMinute >= earliest && input.nowMinute < input.closeMinute;
}

export type ExitOrigin = "STOP" | "TARGET" | "DATE" | "EXPIRY";

/**
 * Sortie automatique d'une position, ou null. Stop et objectif se lisent sur
 * le cours du SOUS-JACENT, en séance seulement ; date limite et échéance
 * jouent dans la dernière demi-heure (une échéance dépassée joue à tout moment).
 */
export function exitReason(
  position: { right: Right; stopSpot: number; targetSpot: number; exitBy: string; expiry: string },
  market: { spot: number | null; today: string; nowMinute: number; closeMinute: number }
): ExitOrigin | null {
  const { right, stopSpot, targetSpot } = position;
  const { spot } = market;
  if (spot !== null) {
    if (right === "CALL" ? spot <= stopSpot : spot >= stopSpot) return "STOP";
    if (right === "CALL" ? spot >= targetSpot : spot <= targetSpot) return "TARGET";
  }
  const late = market.nowMinute >= market.closeMinute - R.lastMinutes;
  if (market.today > position.expiry || (late && market.today === position.expiry)) return "EXPIRY";
  if (market.today > position.exitBy || (late && market.today === position.exitBy)) return "DATE";
  return null;
}

/** Valeur de liquidation : trésorerie plus positions au prix acheteur (0 sans acheteur). */
export function equityCents(
  cashCents: number,
  positions: readonly { contracts: number; bid: number | null }[]
): { positionsCents: number; equityCents: number } {
  const positionsCents = positions.reduce(
    (sum, p) => sum + (p.bid !== null && p.bid > 0 ? p.contracts * cents(p.bid) * R.multiplier : 0),
    0
  );
  return { positionsCents, equityCents: cashCents + positionsCents };
}

/** Faillite : plus de position, plus d'ordre, et plus de quoi acheter quoi que ce soit. */
export function isBankrupt(input: {
  equityCents: number;
  openPositions: number;
  pendingOrders: number;
}): boolean {
  return (
    input.openPositions === 0 &&
    input.pendingOrders === 0 &&
    input.equityCents < R.bankruptBelowCents
  );
}
