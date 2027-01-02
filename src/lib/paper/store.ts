/**
 * Portefeuille simulé — état et écritures (serveur).
 *
 * Tout l'état se déduit du journal : trésorerie = capital de départ + somme
 * des exécutions ; position ouverte = exécution d'ouverture qu'aucune autre ne
 * solde ; ordre en attente = ordre sans exécution ni refus. Rien n'est jamais
 * mis à jour (la base le refuse).
 */

import { realized } from "./performance";
import { signalCode } from "@/lib/notify/reference";
import { prisma } from "@/lib/db/client";
import type { Prisma } from "@/generated/prisma";
import type { IdeaProvider } from "@/lib/ideas/providers";
import { usdToBase } from "@/lib/plans/context";
import {
  PAPER_RULES,
  PAPER_VERSION,
  validateDecision,
  type Moneyness,
  type ProposedClose,
  type ProposedOpen,
  type Right,
} from "./rules";

type Decimal = Prisma.Decimal;
const cents = (d: Decimal | null | undefined) => (d ? Math.round(Number(d) * 100) : 0);
/** Cents → dollars en texte, pour les colonnes Decimal. */
export const dollars = (c: number) => (c / 100).toFixed(2);

export interface PaperPortfolioRow {
  id: string;
  provider: string;
  life: number;
  version: number;
  startCashCents: number;
  startedAt: Date;
  spyShares: number | null;
}

export interface PaperPosition {
  /**
   * Repère donné au modèle et affiché partout (écran, Discord) : dérivé de
   * l'exécution d'ouverture, il ne change pas quand une autre position se solde.
   */
  ref: string;
  fillId: string;
  symbol: string;
  right: Right;
  strike: number;
  expiry: string;
  contract: string;
  contracts: number;
  /** Prime payée, par action */
  priceCents: number;
  /** Prix acheteur de la cotation d'achat, par action (null s'il n'a pas été noté) */
  entryBidCents: number | null;
  /** Débours total, frais compris */
  costCents: number;
  openedAt: Date;
  stopSpot: number;
  targetSpot: number;
  exitBy: string;
}

export interface PendingOrder {
  id: string;
  action: "OPEN" | "CLOSE";
  origin: string;
  symbol: string;
  decidedAt: Date;
  runDay: string;
  right: Right | null;
  expiryDays: number | null;
  moneyness: Moneyness | null;
  contracts: number | null;
  /** Niveaux du sous-jacent de l'achat (null pour une revente) */
  stopSpot: number | null;
  targetSpot: number | null;
  closesFillId: string | null;
}

export interface PaperState {
  portfolio: PaperPortfolioRow;
  cashCents: number;
  positions: PaperPosition[];
  pending: PendingOrder[];
  realized: ReturnType<typeof realized>;
}

export function toRow(p: {
  id: string;
  provider: string;
  life: number;
  version: number;
  startCash: Decimal;
  startedAt: Date;
  spyShares: Decimal | null;
}): PaperPortfolioRow {
  return {
    id: p.id,
    provider: p.provider,
    life: p.life,
    version: p.version,
    startCashCents: cents(p.startCash),
    startedAt: p.startedAt,
    spyShares: p.spyShares ? Number(p.spyShares) : null,
  };
}

/** Repère stable d'une position, tel que le modèle et l'écran le voient. */
export const positionRef = (fillId: string) => signalCode("paper:" + fillId);

/**
 * Vie en cours de cet auteur sous les règles actuelles, ou null. Une vie d'une
 * version antérieure encore ouverte ne reçoit plus de décision : elle se solde
 * seule (voir `activePortfolios`).
 */
export async function activePortfolio(provider: string, db: Prisma.TransactionClient = prisma): Promise<PaperPortfolioRow | null> {
  const row = await db.paperPortfolio.findFirst({
    where: { provider, endedAt: null, version: PAPER_VERSION },
    orderBy: { life: "desc" },
  });
  return row ? toRow(row) : null;
}

/** Toutes les vies ouvertes, y compris celles d'une version antérieure qui se soldent. */
export async function activePortfolios(): Promise<PaperPortfolioRow[]> {
  const rows = await prisma.paperPortfolio.findMany({
    where: { endedAt: null },
    orderBy: [{ provider: "asc" }, { life: "desc" }],
  });
  return rows.map(toRow);
}

/**
 * Ouvre une vie : 1 000 € convertis en dollars au cours du moment. Si le cours
 * du change manque, la conversion se fait à parité (le taux retenu est écrit).
 */
export async function initialFx() {
  const usdToEur = await usdToBase("EUR").catch(() => 1);
  return usdToEur > 0 ? 1 / usdToEur : 1;
}

export async function openPortfolio(provider: string, db: Prisma.TransactionClient = prisma, fx?: number): Promise<PaperPortfolioRow> {
  const existing = await activePortfolio(provider, db);
  if (existing) return existing;
  if (db !== prisma && fx === undefined) throw new Error("Cours initial manquant");
  const eurToUsd = fx ?? await initialFx();
  const lives = await db.paperPortfolio.count({ where: { provider } });
  try {
    const row = await db.paperPortfolio.create({
      data: {
        provider,
        life: lives + 1,
        version: PAPER_VERSION,
        startCash: (PAPER_RULES.startCapitalEur * eurToUsd).toFixed(2),
        startFx: eurToUsd.toFixed(8),
      },
    });
    return toRow(row);
  } catch (e) {
    if (db !== prisma) throw e;
    // Deux ouvertures en même temps : la contrainte (auteur, vie) n'en garde qu'une
    const raced = await activePortfolio(provider);
    if (raced) return raced;
    throw e;
  }
}

export async function loadState(portfolio: PaperPortfolioRow, db: Prisma.TransactionClient = prisma): Promise<PaperState> {
  const [orders, fills] = await Promise.all([
    db.paperOrder.findMany({
      where: { portfolioId: portfolio.id },
      orderBy: { decidedAt: "asc" },
    }),
    db.paperFill.findMany({
      where: { portfolioId: portfolio.id },
      orderBy: { filledAt: "asc" },
    }),
  ]);
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const settled = new Set(fills.map((f) => f.orderId));
  const closed = new Set(
    fills.filter((f) => f.outcome === "EXECUTED" && f.closesFillId).map((f) => f.closesFillId!)
  );

  let cashCents = portfolio.startCashCents;
  const positions: PaperPosition[] = [];
  for (const f of fills) {
    if (f.outcome !== "EXECUTED") continue;
    cashCents += cents(f.cashDelta);
    const order = orderById.get(f.orderId);
    if (!order || order.action !== "OPEN" || closed.has(f.id)) continue;
    positions.push({
      ref: "",
      fillId: f.id,
      symbol: order.symbol,
      right: (f.right ?? order.right) as Right,
      strike: Number(f.strike),
      expiry: f.expiry ?? "",
      contract: f.contract ?? "",
      contracts: f.contracts ?? 0,
      priceCents: cents(f.price),
      entryBidCents: f.bid ? cents(f.bid) : null,
      costCents: -cents(f.cashDelta),
      openedAt: f.filledAt,
      stopSpot: Number(order.stopSpot),
      targetSpot: Number(order.targetSpot),
      exitBy: order.exitBy ?? "",
    });
  }
  positions.forEach((p) => (p.ref = positionRef(p.fillId)));

  const pending: PendingOrder[] = orders
    .filter((o) => !o.rejected && !settled.has(o.id))
    .map((o) => ({
      id: o.id,
      action: o.action as "OPEN" | "CLOSE",
      origin: o.origin,
      symbol: o.symbol,
      decidedAt: o.decidedAt,
      runDay: o.runDay,
      right: o.right as Right | null,
      expiryDays: o.expiryDays,
      moneyness: o.moneyness as Moneyness | null,
      contracts: o.contracts,
      stopSpot: o.stopSpot === null ? null : Number(o.stopSpot),
      targetSpot: o.targetSpot === null ? null : Number(o.targetSpot),
      closesFillId: o.closesFillId,
    }));
  return {
    portfolio, cashCents, positions, pending,
    realized: realized(fills.map(f => ({
      id: f.id, outcome: f.outcome, closesFillId: f.closesFillId, deltaCents: cents(f.cashDelta),
    }))),
  };
}

/** Sous-jacents à suivre en direct : positions ouvertes et ordres en attente. */
export async function paperSymbols(): Promise<string[]> {
  const symbols = new Set<string>();
  for (const portfolio of await activePortfolios()) {
    const state = await loadState(portfolio);
    for (const p of state.positions) symbols.add(p.symbol);
    for (const o of state.pending) symbols.add(o.symbol);
  }
  return [...symbols];
}

/**
 * Enregistre la décision du matin d'un auteur : ordres retenus et ordres
 * écartés (avec leur motif), tous horodatés à l'instant de la réponse. Un seul
 * enregistrement par jour : un second dépôt du même jour est ignoré.
 */
export async function recordDecision(input: {
  provider: IdeaProvider;
  day: string;
  decidedAt: number;
  opens: readonly ProposedOpen[];
  closes: readonly ProposedClose[];
  lastClose: ReadonlyMap<string, number>;
}, db: Prisma.TransactionClient = prisma, fx?: number): Promise<{ kept: number; rejected: number }> {
  if (input.opens.length === 0 && input.closes.length === 0) return { kept: 0, rejected: 0 };
  const portfolio = await openPortfolio(input.provider, db, fx);
  const already = await db.paperOrder.count({
    where: { portfolioId: portfolio.id, runDay: input.day, origin: "AI" },
  });
  if (already > 0) return { kept: 0, rejected: 0 };

  const state = await loadState(portfolio, db);
  const decision = validateDecision(input.opens, input.closes, {
    today: input.day,
    lastClose: input.lastClose,
    positions: state.positions,
    pendingSymbols: new Set(state.pending.filter((o) => o.action === "OPEN").map((o) => o.symbol)),
    closingFillIds: new Set(
      state.pending.filter((o) => o.action === "CLOSE" && o.closesFillId).map((o) => o.closesFillId!)
    ),
  });
  const base = {
    portfolioId: portfolio.id,
    decidedAt: new Date(input.decidedAt),
    runDay: input.day,
    origin: "AI",
  };
  const clip = (s: unknown) => String(s ?? "").slice(0, PAPER_RULES.maxReasonLength);
  const openData = (o: ProposedOpen, extra: { exitBy?: string; rejected?: string }) => ({
    ...base,
    action: "OPEN",
    symbol: clip(o.symbol).trim().toUpperCase().slice(0, 12),
    right: o.right === "CALL" || o.right === "PUT" ? o.right : null,
    expiryDays: Number.isInteger(o.expiryDays) ? o.expiryDays : null,
    moneyness: typeof o.moneyness === "string" ? o.moneyness.slice(0, 8) : null,
    contracts: Number.isInteger(o.contracts) ? o.contracts : null,
    stopSpot: Number.isFinite(o.stopSpot) ? o.stopSpot.toFixed(6) : null,
    targetSpot: Number.isFinite(o.targetSpot) ? o.targetSpot.toFixed(6) : null,
    reason: clip(o.reason),
    ...extra,
  });
  await db.paperOrder.createMany({
    data: [
      ...decision.closes.map((c) => ({
        ...base,
        action: "CLOSE",
        symbol: c.symbol,
        closesFillId: c.fillId,
        reason: c.reason,
      })),
      ...decision.opens.map((o) => openData(o, { exitBy: o.exitBy })),
      ...decision.rejected.map(({ order, reason }) =>
        "position" in order
          ? {
              ...base,
              action: "CLOSE",
              symbol: clip(order.position).slice(0, 12),
              reason: clip(order.reason),
              rejected: reason,
            }
          : openData(order, { rejected: reason })
      ),
    ],
  });
  return {
    kept: decision.opens.length + decision.closes.length,
    rejected: decision.rejected.length,
  };
}

/**
 * État du portefeuille tel qu'il est montré au modèle chaque matin : il n'y
 * voit que ce qui est déjà écrit (trésorerie, positions, dernière valeur
 * relevée), jamais un cours postérieur.
 */
export async function promptBlock(provider: string): Promise<string> {
  const [portfolio, retiring] = await Promise.all([
    activePortfolio(provider),
    prisma.paperPortfolio.count({ where: { provider, endedAt: null, version: { not: PAPER_VERSION } } }),
  ]);
  const retiringLine =
    "Un portefeuille tenu sous une version antérieure des règles se solde de lui-même (stops, objectifs, dates limites) : il n'est plus le tien et n'entre pas dans ce compte.";
  if (!portfolio) {
    const start = `Portefeuille simulé : pas encore ouvert. Il partira de ${PAPER_RULES.startCapitalEur} € convertis en dollars à ton premier ordre.`;
    return retiring > 0 ? `${start}\n${retiringLine}` : start;
  }
  const [state, mark, lives] = await Promise.all([
    loadState(portfolio),
    prisma.paperMark.findFirst({
      where: { portfolioId: portfolio.id },
      orderBy: { day: "desc" },
    }),
    prisma.paperPortfolio.count({ where: { provider, endedAt: { not: null }, endReason: "faillite" } }),
  ]);
  const lines = [
    `Portefeuille simulé, vie n° ${portfolio.life}${lives > 0 ? ` (${lives} faillite${lives > 1 ? "s" : ""} avant celle-ci)` : ""} : départ ${dollars(portfolio.startCashCents)} $, trésorerie ${dollars(state.cashCents)} $.`,
  ];
  if (mark) {
    lines.push(
      `Dernière valeur relevée (${mark.day}) : ${Number(mark.equity).toFixed(2)} $` +
        (mark.spyEquity ? ` ; le même capital placé en SPY : ${Number(mark.spyEquity).toFixed(2)} $.` : ".")
    );
  }
  lines.push(
    state.positions.length === 0
      ? "Positions : aucune."
      : "Positions :\n" +
          state.positions
            .map(
              (p) =>
                `- ${p.ref} : ${p.contracts} ${p.right} ${p.symbol} ${p.strike} échéance ${p.expiry}, payé ${dollars(p.priceCents)} $ par action, stop ${p.stopSpot}, objectif ${p.targetSpot}, revente au plus tard le ${p.exitBy}`
            )
            .join("\n")
  );
  if (retiring > 0) lines.push(retiringLine);
  const waiting = state.pending.map((o) => `${o.action === "OPEN" ? "achat" : "revente"} ${o.symbol}`);
  lines.push(`Ordres en attente d'exécution : ${waiting.length ? waiting.join(", ") : "aucun"}.`);
  return lines.join("\n");
}
