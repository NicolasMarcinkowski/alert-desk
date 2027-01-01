/**
 * Contrat de la règle intraday, lu dans la chaîne Yahoo (serveur) — partagé
 * par le radar et l'escalier. Primes différées de 15 minutes.
 */

import { currentChain, matchesContract } from "./quote-validity";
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

/** Une chaîne lue est gardée une minute : elle a 15 minutes de retard, et hausse et baisse d'un titre la partagent */
const CHAIN_TTL_MS = 60_000;
/** Lectures l'une après l'autre, espacées : l'accès Yahoo des options est fragile et sert aussi les photos du soir */
const CHAIN_GAP_MS = 250;

type Chain = Awaited<ReturnType<typeof fetchOptionsChain>>;
interface Memory {
  cache: Map<string, { at: number; chain: Promise<Chain> }>;
  tail: Promise<unknown>;
}
const globalRef = globalThis as unknown as { __alertDeskRuleChains?: Memory };
const memory = (): Memory =>
  (globalRef.__alertDeskRuleChains ??= { cache: new Map(), tail: Promise.resolve() });

export function chainOnce(symbol: string, epoch?: number): Promise<Chain> {
  const m = memory();
  const key = `${symbol}:${epoch ?? "proche"}`;
  const now = Date.now();
  const hit = m.cache.get(key);
  if (hit && now - hit.at < CHAIN_TTL_MS) return hit.chain;
  const chain = m.tail.then(() => fetchOptionsChain(symbol, epoch)).catch(() => null);
  m.tail = chain.then(() => new Promise((r) => setTimeout(r, CHAIN_GAP_MS)));
  for (const [k, v] of m.cache) if (now - v.at >= CHAIN_TTL_MS) m.cache.delete(k);
  m.cache.set(key, { at: now, chain });
  // Une lecture manquée n'est pas gardée : la suivante réessaie
  void chain.then((c) => {
    if (!c && m.cache.get(key)?.chain === chain) m.cache.delete(key);
  });
  return chain;
}

/**
 * Calls ou puts de l'échéance de la règle — ou de `expiry` quand le contrat
 * est déjà choisi : une seule lecture dans ce cas. null si la chaîne manque.
 */
export async function ruleChain(
  symbol: string,
  direction: number,
  now: number,
  expiry?: string
): Promise<RuleChain | null> {
  let chain: Chain;
  let wanted = expiry;
  if (expiry) {
    chain = await chainOnce(symbol, Date.parse(`${expiry}T00:00:00Z`) / 1000);
  } else {
    const nearest = await chainOnce(symbol);
    if (!nearest) return null;
    const epoch = ideaExpiry(nearest.expirations ?? [], nyDay(now));
    if (epoch === null) return null;
    wanted = new Date(epoch * 1000).toISOString().slice(0, 10);
    chain = nearest.expiry === wanted ? nearest : await chainOnce(symbol, epoch);
  }
  if (!chain || chain.expiry !== wanted || !(chain.spot > 0) || !currentChain(chain.marketTimeMs, now)) return null;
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
    if (!chain) return null;
    const idea = contractIdea({ direction, spot: chain.spot, expiry: chain.expiry, legs: chain.legs, now });
    if (!idea || !matchesContract(symbol, idea.expiry, idea.right, idea.strike, idea.occ)) return null;
    const leg = chain.legs.find(l => l.contract === idea.occ);
    if (!leg?.bid || leg.bid > idea.ask) return null;
    return idea;
  } catch {
    return null;
  }
}
