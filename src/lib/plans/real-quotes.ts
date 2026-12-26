/**
 * Prime RÉELLE d'un contrat suivi, cotée par la passerelle IBKR (facultative).
 *
 * Les cotations appartiennent au titulaire de l'abonnement IBKR
 * (`IBKR_OWNER_EMAIL`) : elles ne servent qu'à SES plans — affichage et
 * sorties sur prime — et n'entrent jamais dans le cache de cotations commun.
 * Sans cotation fraîche, tout retombe sur la prime estimée (`estimate.ts`).
 * État en mémoire du process, rempli par `real-quotes-job.ts` ; ce module ne
 * fait aucune I/O.
 */

import { OPTION_QUOTE_MAX_AGE_MS, type OptionQuote } from "@/lib/marketdata/ibkr-options";
import { RECAL_MAX_SPREAD_PCT } from "./estimate";

interface RealQuotesState {
  ownerId: string | null;
  /** Par symbole OCC */
  quotes: Map<string, OptionQuote>;
}

const globalRef = globalThis as unknown as { __alertDeskRealQuotes?: RealQuotesState };
const state = () => (globalRef.__alertDeskRealQuotes ??= { ownerId: null, quotes: new Map() });

export function setRealQuotes(ownerId: string | null, quotes: Map<string, OptionQuote>): void {
  const s = state();
  s.ownerId = ownerId;
  s.quotes = quotes;
}

/** Cotation fraîche du contrat pour cet utilisateur, `null` s'il n'est pas le titulaire. */
export function realQuote(userId: string, occSymbol: string, nowMs: number): OptionQuote | null {
  const s = state();
  if (!s.ownerId || userId !== s.ownerId) return null;
  const q = s.quotes.get(occSymbol);
  // L'âge est rejugé à la lecture : la relève du fichier peut avoir pris du retard
  return q && nowMs - q.ts <= OPTION_QUOTE_MAX_AGE_MS ? q : null;
}

/** Toutes les cotations fraîches de cet utilisateur, par symbole OCC. */
export function realQuotesOf(userId: string, nowMs: number): Map<string, OptionQuote> {
  const out = new Map<string, OptionQuote>();
  for (const key of state().quotes.keys()) {
    const q = realQuote(userId, key, nowMs);
    if (q) out.set(key, q);
  }
  return out;
}

/**
 * Prime de référence d'une cotation : le milieu de fourchette. `null` quand
 * la fourchette dépasse `RECAL_MAX_SPREAD_PCT` du milieu — même exigence que
 * pour recaler la volatilité : un milieu aussi incertain ne vaut pas mieux
 * que l'estimation.
 */
export function quoteMid(quote: OptionQuote): number | null {
  const mid = (quote.bid + quote.ask) / 2;
  return ((quote.ask - quote.bid) / mid) * 100 > RECAL_MAX_SPREAD_PCT ? null : mid;
}

/** Prime réelle à comparer aux seuils de sortie, `null` s'il faut s'en remettre à l'estimation. */
export function realPremium(userId: string, occSymbol: string, nowMs: number): number | null {
  const q = realQuote(userId, occSymbol, nowMs);
  return q ? quoteMid(q) : null;
}
