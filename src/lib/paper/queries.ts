import { signalCode } from "@/lib/notify/reference";
/**
 * Portefeuille simulé — lecture pour l'onglet Idées IA (serveur).
 */

import { prisma } from "@/lib/db/client";
import { IDEA_PROVIDERS, PROVIDER_LABELS, type IdeaProvider } from "@/lib/ideas/providers";
import { drawdownPct, realized } from "./performance";
import { PAPER_RULES, PAPER_VERSION } from "./rules";
import { activePortfolio, loadState, toRow } from "./store";

export interface PaperJournalLine {
  id: string;
  decidedAt: string;
  action: "OPEN" | "CLOSE";
  /** AI, ou sortie automatique STOP | TARGET | DATE | EXPIRY */
  origin: string;
  symbol: string;
  /** Ce qui était demandé (achat) */
  wanted: string | null;
  reason: string | null;
  status: "executed" | "unfilled" | "rejected" | "pending";
  /** Motif du refus ou de la non-exécution */
  detail: string | null;
  contract: string | null;
  contracts: number | null;
  price: number | null;
  cashDelta: number | null;
  /** Heure de la cotation retenue */
  quoteAt: string | null;
}

export interface PaperView {
  provider: IdeaProvider;
  label: string;
  /** null tant qu'aucun ordre n'a été passé */
  life: number | null;
  startedAt: string | null;
  startCash: number;
  drawdown: number | null;
  realized: ReturnType<typeof realized>;
  management: { version: number; lives: number; stats: ReturnType<typeof realized> }[];
  cash: number;
  /** Dernier relevé du soir */
  mark: { day: string; equity: number; spyEquity: number | null } | null;
  marks: { day: string; equity: number; spyEquity: number | null }[];
  bankruptcies: number;
  /** Vies terminées, de la plus ancienne à la plus récente (faillite, ou règles remplacées) */
  pastLives: {
    life: number;
    version: number;
    startedAt: string;
    endedAt: string;
    endReason: string | null;
    startCash: number;
    lastEquity: number;
  }[];
  /** Vies d'une version antérieure des règles qui se soldent d'elles-mêmes */
  retiring: { life: number; version: number; positions: number; pending: number; startCash: number; lastEquity: number }[];
  /** Résultat toutes vies confondues : capital engagé à chaque départ, et ce qu'il vaut */
  allLives: { invested: number; value: number };
  positions: {
    ref: string;
    label: string;
    contracts: number;
    price: number;
    cost: number;
    openedAt: string;
    stopSpot: number;
    targetSpot: number;
    exitBy: string;
  }[];
  journal: PaperJournalLine[];
}

const usd = (v: unknown) => (v === null || v === undefined ? null : Number(v));

async function viewOf(provider: IdeaProvider): Promise<PaperView> {
  const base: PaperView = {
    provider,
    label: PROVIDER_LABELS[provider],
    life: null,
    startedAt: null,
    startCash: 0,
    drawdown: null,
    realized: realized([]),
    management: [],
    cash: 0,
    mark: null,
    marks: [],
    bankruptcies: 0,
    pastLives: [],
    retiring: [],
    allLives: { invested: 0, value: 0 },
    positions: [],
    journal: [],
  };
  const lives = await prisma.paperPortfolio.findMany({
    where: { provider },
    select: { version: true, fills: { select: { id: true, outcome: true, cashDelta: true, closesFillId: true } } },
  });
  const versions = new Set(lives.map(l => l.version));
  base.management = [...versions].sort((a,b) => b-a).map(version => {
    const group = lives.filter(l => l.version === version);
    const stats = realized(group.flatMap(l => l.fills.map(f => ({
      ...f, deltaCents: Math.round(Number(f.cashDelta) * 100),
    }))));
    return { version, lives: group.length, stats };
  });
  const ended = await prisma.paperPortfolio.findMany({
    where: { provider, endedAt: { not: null } },
    orderBy: { life: "asc" },
    include: { marks: { orderBy: { day: "desc" }, take: 1 } },
  });
  base.bankruptcies = ended.filter((p) => p.endReason === "faillite").length;
  base.pastLives = ended.map((p) => ({
    life: p.life,
    version: p.version,
    startedAt: p.startedAt.toISOString(),
    endedAt: p.endedAt!.toISOString(),
    endReason: p.endReason,
    startCash: Number(p.startCash),
    lastEquity: p.marks[0] ? Number(p.marks[0].equity) : 0,
  }));
  const older = await prisma.paperPortfolio.findMany({
    where: { provider, endedAt: null, version: { not: PAPER_VERSION } },
    orderBy: { life: "asc" },
    include: { marks: { orderBy: { day: "desc" }, take: 1 } },
  });
  base.retiring = await Promise.all(older.map(async (p) => {
    const state = await loadState(toRow(p));
    return {
      life: p.life,
      version: p.version,
      positions: state.positions.length,
      pending: state.pending.length,
      startCash: Number(p.startCash),
      lastEquity: p.marks[0] ? Number(p.marks[0].equity) : state.cashCents / 100,
    };
  }));
  const portfolio = await activePortfolio(provider);
  if (!portfolio) return base;

  const [state, marks, orders] = await Promise.all([
    loadState(portfolio),
    prisma.paperMark.findMany({
      where: { portfolioId: portfolio.id },
      orderBy: { day: "desc" },
      select: { day: true, equity: true, spyEquity: true },
    }),
    prisma.paperOrder.findMany({
      where: { portfolioId: portfolio.id },
      orderBy: { decidedAt: "desc" },
      take: 30,
      include: { fill: true },
    }),
  ]);
  const series = marks
    .map((m) => ({ day: m.day, equity: Number(m.equity), spyEquity: usd(m.spyEquity) }))
    .reverse();

  return {
    ...base,
    life: portfolio.life,
    startedAt: portfolio.startedAt.toISOString(),
    startCash: portfolio.startCashCents / 100,
    cash: state.cashCents / 100,
    mark: series[series.length - 1] ?? null,
    marks: series.slice(-250),
    realized: state.realized,
    drawdown: drawdownPct(portfolio.startCashCents / 100, series),
    allLives: {
      invested: [...base.pastLives, ...base.retiring].reduce((s, l) => s + l.startCash, portfolio.startCashCents / 100),
      value: [...base.pastLives, ...base.retiring].reduce(
        (s, l) => s + l.lastEquity,
        series[series.length - 1]?.equity ?? state.cashCents / 100
      ),
    },
    positions: state.positions.map((p) => ({
      ref: p.ref,
      // Le repère est déjà le code de la position (#P-…), celui que voient le modèle et Discord
      label: `${p.symbol} ${p.right === "CALL" ? "call" : "put"} ${p.strike} · ${p.expiry}`,
      contracts: p.contracts,
      price: p.priceCents / 100,
      cost: p.costCents / 100,
      openedAt: p.openedAt.toISOString(),
      stopSpot: p.stopSpot,
      targetSpot: p.targetSpot,
      exitBy: p.exitBy,
    })),
    journal: orders.map((o) => {
      const f = o.fill;
      return {
        id: o.id,
        decidedAt: o.decidedAt.toISOString(),
        action: o.action as "OPEN" | "CLOSE",
        origin: o.origin,
        symbol: o.symbol,
        wanted:
          o.action === "OPEN" && o.right
            ? `${o.contracts ?? "?"} ${o.right === "CALL" ? "call" : "put"} ${o.moneyness ?? ""}, échéance à ${o.expiryDays ?? "?"} j ou plus`
            : null,
        reason: o.reason,
        status: o.rejected
          ? "rejected"
          : !f
            ? "pending"
            : f.outcome === "EXECUTED"
              ? "executed"
              : "unfilled",
        detail: o.rejected ?? f?.note ?? null,
        contract: f?.contract
          ? `${signalCode("paper:"+(f.closesFillId ?? f.id))} · ${o.symbol} ${f.right === "CALL" ? "call" : "put"} ${Number(f.strike)} · ${f.expiry}`
          : null,
        contracts: f?.contracts ?? null,
        price: usd(f?.price),
        cashDelta: f?.outcome === "EXECUTED" ? usd(f.cashDelta) : null,
        quoteAt: f?.quoteAt?.toISOString() ?? null,
      };
    }),
  };
}

export async function getPaperViews(): Promise<PaperView[]> {
  return Promise.all(IDEA_PROVIDERS.map(viewOf));
}

export const PAPER_START_EUR = PAPER_RULES.startCapitalEur;

/** Comptages de la vie active, sans décisions, montants ni titres. */
export async function paperHealth() {
  return Promise.all(IDEA_PROVIDERS.map(async provider => {
    const portfolio = await activePortfolio(provider);
    if (!portfolio) return { provider, active: false };
    const where = { portfolioId: portfolio.id };
    const [state, last, orders, rejected, unfilled] = await Promise.all([
      loadState(portfolio),
      prisma.paperMark.findFirst({ where, orderBy: { day: "desc" }, select: { day: true } }),
      prisma.paperOrder.count({ where }),
      prisma.paperOrder.count({ where: { ...where, rejected: { not: null } } }),
      prisma.paperFill.count({ where: { ...where, outcome: "UNFILLED" } }),
    ]);
    return {
      provider, active: true, version: portfolio.version, life: portfolio.life,
      lastMark: last?.day ?? null, orders, rejected, unfilled,
      pending: state.pending.length, open: state.positions.length, closed: state.realized.closed,
    };
  }));
}
