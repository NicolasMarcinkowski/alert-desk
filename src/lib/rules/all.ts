/**
 * Registre complet prêt à l'emploi : playbook + règles systématiques + figures
 * en chandeliers. Point d'entrée unique du scanner et de l'étude.
 */

import { CANDLE_RULES } from "./candles";
import { buildRegistry } from "./registry";
import type { RuleDefinition } from "./types";

export const ALL_RULES: readonly RuleDefinition[] = buildRegistry(CANDLE_RULES);

export const RULE_BY_KEY: ReadonlyMap<string, RuleDefinition> = new Map(
  ALL_RULES.map((r) => [r.key, r])
);

/**
 * Univers évalué : les 20 titres suivis. `etf` = pas de filtre de publication
 * de résultats (les ETF n'en ont pas).
 */
export const RULES_UNIVERSE: ReadonlyArray<{ symbol: string; etf: boolean }> = [
  { symbol: "SPY", etf: true },
  { symbol: "QQQ", etf: true },
  { symbol: "IWM", etf: true },
  { symbol: "AAPL", etf: false },
  { symbol: "NVDA", etf: false },
  { symbol: "MSFT", etf: false },
  { symbol: "AMZN", etf: false },
  { symbol: "META", etf: false },
  { symbol: "GOOGL", etf: false },
  { symbol: "AMD", etf: false },
  { symbol: "TSLA", etf: false },
  { symbol: "PLTR", etf: false },
  { symbol: "AVGO", etf: false },
  { symbol: "NFLX", etf: false },
  { symbol: "ARM", etf: false },
  { symbol: "TSM", etf: false },
  { symbol: "JPM", etf: false },
  { symbol: "XOM", etf: false },
  { symbol: "MU", etf: false },
  { symbol: "COIN", etf: false },
];
