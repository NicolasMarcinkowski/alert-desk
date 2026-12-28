/**
 * Contrat d'option proposé avec un signal intraday (PUR).
 *
 * Un signal dit « hausse » ou « baisse » sur un titre. Pour qui trade des
 * options, il faut le contrat : échéance, prix d'exercice, prime — et surtout
 * le mouvement du titre qu'il faudrait pour doubler ou tripler cette prime,
 * qui dit si un gros multiple est plausible.
 *
 * Le contrat ne se choisit pas au cas par cas : règle fixe ci-dessous. Les
 * multiples sont un calcul théorique (Black-Scholes, volatilité déduite de la
 * prime elle-même, taux nul), pas une promesse.
 */

import { pickExpiry, pickLeg, type Leg } from "@/lib/paper/execution";
import { impliedVol, price } from "./black-scholes";

export const INTRADAY_CONTRACT = {
  /** Première échéance à au moins un jour : pas d'échéance du jour tant que les primes lues ont 15 minutes de retard */
  minDays: 1,
  /** Un rang hors de la monnaie, dans le sens du signal */
  moneyness: "OTM1",
  /** Le mouvement est supposé se faire dans l'heure */
  horizonHours: 1,
  multiples: [2, 3],
} as const;

const YEAR_MS = 365 * 86_400_000;
const HOUR_MS = 3_600_000;

export interface ContractIdea {
  right: "CALL" | "PUT";
  /** yyyy-mm-dd */
  expiry: string;
  strike: number;
  /** Prime à payer (prix vendeur) */
  ask: number;
  /** Variation du titre, en %, qui amène la prime à ×2, ×3… dans l'heure ; null si hors d'atteinte */
  moves: { multiple: number; pct: number | null }[];
}

/**
 * Variation du sous-jacent (en %, négative pour un put) qui porte la prime à
 * `multiple` fois sa valeur après `afterYears`. Dichotomie sur le cours,
 * bornée à 50 % de mouvement ; null au-delà.
 */
export function moveForMultiple(input: {
  right: "CALL" | "PUT";
  spot: number;
  strike: number;
  /** Années jusqu'à l'échéance, aujourd'hui */
  years: number;
  iv: number;
  premium: number;
  multiple: number;
  afterYears: number;
}): number | null {
  const { right, spot, strike, iv, premium, multiple } = input;
  if (!(spot > 0 && strike > 0 && iv > 0 && premium > 0 && multiple > 1)) return null;
  const isCall = right === "CALL";
  const left = Math.max(input.years - input.afterYears, 0);
  const value = (s: number) => price(s, strike, left, 0, iv, isCall);
  const target = premium * multiple;
  const far = isCall ? spot * 1.5 : spot * 0.5;
  if (value(far) < target) return null;
  let near = spot;
  let bound = far;
  for (let i = 0; i < 60; i++) {
    const mid = (near + bound) / 2;
    if (value(mid) < target) near = mid;
    else bound = mid;
  }
  return (bound / spot - 1) * 100;
}

/**
 * Le contrat de la règle pour ce signal, ou null si la chaîne ne permet pas
 * de le coter (pas de prix vendeur, échéance ou rang absent).
 * `legs` : les calls (signal haussier) ou les puts (baissier) de l'échéance retenue.
 */
export function contractIdea(input: {
  direction: number;
  spot: number;
  /** yyyy-mm-dd de l'échéance dont viennent `legs` */
  expiry: string;
  legs: readonly Leg[];
  now: number;
}): ContractIdea | null {
  const right = input.direction > 0 ? "CALL" : "PUT";
  const leg = pickLeg(input.legs, input.spot, right, INTRADAY_CONTRACT.moneyness);
  if (!leg || leg.ask === null || leg.ask <= 0) return null;
  // Clôture du jour d'échéance, 16 h à New York (21 h UTC à une heure près : sans effet ici)
  const years = Math.max(Date.parse(`${input.expiry}T21:00:00Z`) - input.now, HOUR_MS) / YEAR_MS;
  const iv = impliedVol(leg.ask, input.spot, leg.strike, years, 0, right === "CALL");
  return {
    right,
    expiry: input.expiry,
    strike: leg.strike,
    ask: leg.ask,
    moves: INTRADAY_CONTRACT.multiples.map((multiple) => ({
      multiple,
      pct:
        iv === null
          ? null
          : moveForMultiple({
              right,
              spot: input.spot,
              strike: leg.strike,
              years,
              iv,
              premium: leg.ask!,
              multiple,
              afterYears: (INTRADAY_CONTRACT.horizonHours * HOUR_MS) / YEAR_MS,
            }),
    })),
  };
}

/**
 * Le même contrat, à une prime et un cours plus récents : les mouvements
 * nécessaires pour un multiple sont recalculés (l'escalier garde le contrat
 * annoncé à la formation, mais l'entrée se fait au prix du franchissement).
 */
export function repricedIdea(
  idea: ContractIdea,
  quote: { spot: number; ask: number; now: number }
): ContractIdea {
  const years = Math.max(Date.parse(`${idea.expiry}T21:00:00Z`) - quote.now, HOUR_MS) / YEAR_MS;
  const iv = impliedVol(quote.ask, quote.spot, idea.strike, years, 0, idea.right === "CALL");
  return {
    ...idea,
    ask: quote.ask,
    moves: INTRADAY_CONTRACT.multiples.map((multiple) => ({
      multiple,
      pct:
        iv === null
          ? null
          : moveForMultiple({
              right: idea.right,
              spot: quote.spot,
              strike: idea.strike,
              years,
              iv,
              premium: quote.ask,
              multiple,
              afterYears: (INTRADAY_CONTRACT.horizonHours * HOUR_MS) / YEAR_MS,
            }),
    })),
  };
}

/** Échéance de la règle parmi celles que la chaîne annonce (secondes UTC), ou null. */
export function ideaExpiry(expirations: readonly number[], today: string): number | null {
  return pickExpiry(expirations, today, INTRADAY_CONTRACT.minDays);
}

const fr1 = (n: number) =>
  n.toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** « QQQ 12/29 678C @ 1.85 » : le format d'un appel d'option (mois/jour à l'américaine). */
export function contractLabel(symbol: string, idea: Pick<ContractIdea, "right" | "expiry" | "strike" | "ask">): string {
  const expiry = `${idea.expiry.slice(5, 7)}/${idea.expiry.slice(8, 10)}`;
  return `${symbol} ${expiry} ${idea.strike}${idea.right === "CALL" ? "C" : "P"} @ ${idea.ask.toFixed(2)}`;
}

/** « ×2 si QQQ +0,6 %, ×3 si +1,1 % dans l'heure » — le titre n'est nommé qu'une fois ; vide si rien n'est atteignable. */
export function movesLabel(symbol: string, moves: ContractIdea["moves"]): string {
  const reachable = moves.filter((m) => m.pct !== null);
  if (reachable.length === 0) return "";
  return (
    reachable
      .map(
        (m, i) =>
          `×${m.multiple} si ${i === 0 ? `${symbol} ` : ""}${m.pct! > 0 ? "+" : "−"}${fr1(Math.abs(m.pct!))} %`
      )
      .join(", ") + " dans l'heure"
  );
}
