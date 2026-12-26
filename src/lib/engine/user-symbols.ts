/**
 * Symboles qu'un utilisateur est en droit de voir sur le flux SSE :
 * ses positions ∪ ses règles d'alerte ∪ ses watchlists ∪ ses plans suivis,
 * plus les titres du bandeau de séance (données de marché, communes à tous).
 * (Le cache de quotes est global au process — sans ce filtre, chaque
 * session verrait les symboles des positions des autres utilisateurs.)
 */

import { prisma } from "@/lib/db/client";
import { TAPE_SYMBOLS } from "@/lib/marketdata/tape";

export async function getUserSymbolKeys(userId: string): Promise<Set<string>> {
  const [positions, items, rules, plans] = await Promise.all([
    prisma.position.findMany({
      where: { account: { userId } },
      select: {
        instrument: {
          select: { symbol: true, secType: true, occSymbol: true },
        },
      },
    }),
    prisma.watchlistItem.findMany({
      where: { watchlist: { userId } },
      select: { symbol: true },
    }),
    prisma.alertRule.findMany({
      where: { userId, symbol: { not: null } },
      select: { symbol: true },
    }),
    prisma.tradePlan.findMany({
      where: { userId, state: "OPEN" },
      select: { symbol: true },
    }),
  ]);

  const keys = new Set<string>(TAPE_SYMBOLS);
  for (const p of positions) {
    keys.add(
      p.instrument.secType === "OPT"
        ? (p.instrument.occSymbol ?? p.instrument.symbol)
        : p.instrument.symbol
    );
  }
  for (const item of items) keys.add(item.symbol);
  for (const rule of rules) keys.add(rule.symbol!);
  for (const plan of plans) keys.add(plan.symbol);
  return keys;
}
