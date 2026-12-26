/**
 * Cotations d'options de la passerelle IBKR — format des deux fichiers
 * échangés avec `infra/ibkr/feed.py` (PUR, aucune I/O) :
 *  - l'app écrit la liste des contrats suivis (`/wanted/options.json`) ;
 *  - la passerelle écrit leurs cotations dans son instantané
 *    (`/quotes/market.json`, clé `options`), datées de leur dernier tick.
 * Une cotation plus vieille que `OPTION_QUOTE_MAX_AGE_MS` n'est plus lue :
 * hors séance ou passerelle muette, l'app retombe sur la prime estimée.
 */

export const OPTION_QUOTE_MAX_AGE_MS = 60_000;
/** Même plafond que `MAX_OPTIONS` de feed.py (IBKR sert 100 lignes de données à la fois). */
export const MAX_WANTED_OPTIONS = 20;
/** Titres qu'IBKR résout sans autre précision — même filtre que feed.py. */
const IBKR_SYMBOL = /^[A-Z]{1,6}$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface OptionQuote {
  bid: number;
  ask: number;
  /** Dernier tick reçu par la passerelle, epoch ms */
  ts: number;
}

export interface WantedOption {
  /** Identifiant du contrat côté app (symbole OCC), rendu tel quel avec la cotation */
  key: string;
  symbol: string;
  /** yyyymmdd */
  expiry: string;
  strike: number;
  right: "C" | "P";
}

/** Contrats à demander à la passerelle : sans doublon, plafonnés, les premiers d'abord. */
export function wantedOptions(
  contracts: {
    occSymbol: string;
    symbol: string;
    /** yyyy-mm-dd */
    expiry: string;
    strike: number;
    putCall: "CALL" | "PUT";
  }[]
): WantedOption[] {
  const out = new Map<string, WantedOption>();
  for (const c of contracts) {
    if (out.size === MAX_WANTED_OPTIONS) break;
    if (!IBKR_SYMBOL.test(c.symbol) || !ISO_DAY.test(c.expiry) || !(c.strike > 0)) continue;
    out.set(c.occSymbol, {
      key: c.occSymbol,
      symbol: c.symbol,
      expiry: c.expiry.replaceAll("-", ""),
      strike: c.strike,
      right: c.putCall === "CALL" ? "C" : "P",
    });
  }
  return [...out.values()];
}

/** Contenu du fichier lu par la passerelle. */
export function wantedFile(options: WantedOption[]): string {
  return JSON.stringify({ options });
}

/**
 * Cotations d'options exploitables de l'instantané de la passerelle : deux
 * côtés cotés, acheteur sous le vendeur, tick de moins d'une minute. Tout le
 * reste (texte illisible, ligne mal formée, horodatage futur) est ignoré.
 */
export function parseOptionQuotes(text: string, nowMs: number): Map<string, OptionQuote> {
  const out = new Map<string, OptionQuote>();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return out;
  }
  const options = (data as { options?: unknown } | null)?.options;
  if (!options || typeof options !== "object" || Array.isArray(options)) return out;
  for (const [key, row] of Object.entries(options)) {
    const q = row as Partial<OptionQuote> | null;
    if (!q || typeof q.bid !== "number" || typeof q.ask !== "number") continue;
    if (!(q.bid > 0) || !(q.ask >= q.bid) || !Number.isFinite(q.ask)) continue;
    if (!Number.isSafeInteger(q.ts) || q.ts! > nowMs || nowMs - q.ts! > OPTION_QUOTE_MAX_AGE_MS) {
      continue;
    }
    out.set(key, { bid: q.bid, ask: q.ask, ts: q.ts! });
  }
  return out;
}
