/**
 * Contrat de la règle intraday, lu dans la chaîne Yahoo (serveur) — partagé
 * par le radar et l'escalier. Primes différées de 15 minutes.
 */

import { nyDay } from "@/lib/marketdata/ny-time";
import { fetchOptionsChain } from "@/lib/marketdata/options-chain";
import type { Leg } from "@/lib/paper/execution";
import { contractIdea, ideaExpiry, type ContractIdea } from "./contract-idea";

export interface RuleChain {
  spot: number;
  /** yyyy-mm-dd */
  expiry: string;
  legs: Leg[];
}

/**
 * Calls ou puts de l'échéance de la règle — ou de `expiry` quand le contrat
 * est déjà choisi : un seul appel dans ce cas. null si la chaîne manque.
 */
export async function ruleChain(
  symbol: string,
  direction: number,
  now: number,
  expiry?: string
): Promise<RuleChain | null> {
  let chain;
  if (expiry) {
    chain = await fetchOptionsChain(symbol, Date.parse(`${expiry}T00:00:00Z`) / 1000);
  } else {
    const nearest = await fetchOptionsChain(symbol);
    if (!nearest) return null;
    const epoch = ideaExpiry(nearest.expirations ?? [], nyDay(now));
    if (epoch === null) return null;
    const wanted = new Date(epoch * 1000).toISOString().slice(0, 10);
    chain = nearest.expiry === wanted ? nearest : await fetchOptionsChain(symbol, epoch);
  }
  if (!chain) return null;
  return {
    spot: chain.spot,
    expiry: chain.expiry,
    legs: (direction > 0 ? chain.calls : chain.puts).map((l) => ({
      contract: l.standardContract || undefined,
      strike: l.strike,
      bid: l.bid,
      ask: l.ask,
    })),
  };
}

/** Contrat proposé pour un signal dans ce sens, ou null si la chaîne ne permet pas de le coter. */
export async function quoteIdea(
  symbol: string,
  direction: number,
  now: number
): Promise<ContractIdea | null> {
  try {
    const chain = await ruleChain(symbol, direction, now);
    return chain ? contractIdea({ direction, spot: chain.spot, expiry: chain.expiry, legs: chain.legs, now }) : null;
  } catch {
    return null;
  }
}
