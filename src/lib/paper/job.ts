/**
 * Portefeuille simulé — tâche du moteur, à chaque rafraîchissement (60 s).
 *
 * Trois gestes, tous mécaniques : constater les sorties (stop, objectif, date
 * limite, échéance) sur le cours du sous-jacent, exécuter les ordres en
 * attente sur une cotation postérieure à leur décision, relever la valeur du
 * portefeuille après la clôture. Aucun appel de modèle ici : l'IA ne décide
 * que le matin, dans son passage quotidien.
 *
 * Idempotent : un ordre n'a qu'une exécution (contrainte en base), une journée
 * qu'un relevé. Un portefeuille en échec n'arrête pas l'autre.
 *
 * Une vie ouverte sous une version antérieure des règles (`PAPER_VERSION`) ne
 * prend plus d'achat : ses positions vont à leurs sorties automatiques, puis
 * la vie se ferme au premier relevé du soir où elle n'a plus rien en cours.
 * Ses résultats restent comptés sous sa version, jamais sous la nouvelle.
 */

import { IDEA_PROVIDERS } from "@/lib/ideas/providers";
import { currentChain, matchesContract } from "@/lib/options/quote-validity";
import { fetchDailyBars } from "@/lib/marketdata/bars";
import { isTradingDay, sessionClose } from "@/lib/ideas/calendar";
import { prisma } from "@/lib/db/client";
import { fetchOptionsChain } from "@/lib/marketdata/options-chain";
import {
  nyDay,
  nyMinute,
  nyWeekday,
  SESSION_OPEN_MINUTE,
  sessionCloseMinute,
} from "@/lib/marketdata/ny-time";
import { quoteCache } from "@/lib/marketdata/quote-cache";
import type { OptionsChain } from "@/lib/options/analysis";
import {
  canFill,
  closeFill,
  equityCents,
  exitReason,
  expirySettlement,
  isBankrupt,
  openFill,
  pickExpiry,
  pickLeg,
  type Leg,
} from "./execution";
import { levelAlreadyReached, PAPER_VERSION, RETIRED_REASON } from "./rules";
import {
  activePortfolios,
  dollars,
  loadState,
  openPortfolio,
  type PaperPortfolioRow,
  type PaperPosition,
  type PendingOrder,
} from "./store";

const CHAIN_TTL_MS = 3 * 60_000;
const RETRY_MS = 5 * 60_000;
const QUOTE_MAX_AGE_MS = 3 * 60_000;
const MARK_AFTER_CLOSE_MINUTES = 20;

interface Memory {
  running: boolean;
  chains: Map<string, { chain: OptionsChain | null; at: number }>;
  /** Dernière tentative par ordre, ou par relevé (« mark:<portefeuille> ») */
  attempts: Map<string, number>;
  marked: Map<string, string>;
}
const globalRef = globalThis as unknown as { __alertDeskPaper?: Memory };
const memory = (): Memory =>
  (globalRef.__alertDeskPaper ??= {
    running: false,
    chains: new Map(),
    attempts: new Map(),
    marked: new Map(),
  });

interface Clock {
  now: number;
  today: string;
  minute: number;
  weekday: boolean;
  closeMinute: number;
  inSession: boolean;
}

function clockAt(now: number): Clock {
  const today = nyDay(now);
  const minute = nyMinute(now);
  const weekday = nyWeekday(now) && isTradingDay(today);
  const closeMinute = sessionCloseMinute(today);
  return {
    now,
    today,
    minute,
    weekday,
    closeMinute,
    inSession: weekday && minute >= SESSION_OPEN_MINUTE && minute < closeMinute,
  };
}

const expiryEpoch = (expiry: string) => Date.parse(`${expiry}T00:00:00Z`) / 1000;

/** Chaîne d'une échéance (la plus proche par défaut), gardée trois minutes d'horloge du moteur. */
async function chainFor(symbol: string, now: number, expiration?: number): Promise<OptionsChain | null> {
  const m = memory();
  const key = `${symbol}|${expiration ?? ""}`;
  const hit = m.chains.get(key);
  if (hit && now - hit.at >= 0 && now - hit.at < CHAIN_TTL_MS) return hit.chain;
  const chain = await fetchOptionsChain(symbol, expiration).catch(() => null);
  m.chains.set(key, { chain, at: now });
  if (m.chains.size > 200) m.chains.clear();
  return chain;
}

/** La chaîne date-t-elle de la séance du jour, et d'après la décision ? */
function chainUsable(chain: OptionsChain, clock: Clock, decidedAt: number): boolean {
  const at = chain.marketTimeMs;
  return currentChain(at, clock.now) && at > decidedAt && chain.spot > 0;
}

const legsOf = (chain: OptionsChain, right: "CALL" | "PUT"): Leg[] =>
  (right === "CALL" ? chain.calls : chain.puts).map((l) => ({
    contract: l.standardContract || undefined,
    strike: l.strike,
    bid: l.bid ?? null,
    ask: l.ask ?? null,
  }));

/**
 * Cours du sous-jacent, s'il est de la séance et récent. Un cours différé est
 * accepté : il fait constater un stop plus tard, jamais plus tôt.
 */
function liveSpot(symbol: string, clock: Clock, after = 0): number | null {
  const q = quoteCache.get(symbol);
  if (!q || !(q.last > 0) || !Number.isFinite(q.last) || q.ts <= after) return null;
  if (!currentChain(q.ts, clock.now)) return null;
  if (!q.delayed && clock.now - q.ts > QUOTE_MAX_AGE_MS) return null;
  return q.last;
}

function dueForRetry(key: string, now: number): boolean {
  const m = memory();
  const last = m.attempts.get(key);
  if (last !== undefined && now - last < RETRY_MS) return false;
  m.attempts.set(key, now);
  if (m.attempts.size > 2000) m.attempts.clear();
  return true;
}

async function unfilled(portfolioId: string, orderId: string, note: string, now: number) {
  await prisma.paperFill.create({
    data: { portfolioId, orderId, outcome: "UNFILLED", filledAt: new Date(now), note },
  });
}

/** Exécute un achat en attente. Rend la variation de trésorerie (0 si rien n'est exécuté). */
async function fillOpen(
  portfolio: PaperPortfolioRow,
  order: PendingOrder,
  cashCents: number,
  clock: Clock
): Promise<number> {
  if (portfolio.version !== PAPER_VERSION) {
    await unfilled(
      portfolio.id,
      order.id,
      `règles d'exécution remplacées (v${PAPER_VERSION}) : cette vie ne prend plus d'achat`,
      clock.now
    );
    return 0;
  }
  // Un achat décidé un matin vaut pour la séance de ce jour-là, pas au-delà
  const expired =
    clock.today > order.runDay ||
    (clock.today === order.runDay && clock.weekday && clock.minute >= clock.closeMinute);
  if (expired) {
    await unfilled(portfolio.id, order.id, "séance terminée sans cotation exploitable", clock.now);
    return 0;
  }
  const decidedAt = order.decidedAt.getTime();
  const ready = canFill({
    weekday: clock.weekday,
    nowMinute: clock.minute,
    openMinute: SESSION_OPEN_MINUTE,
    closeMinute: clock.closeMinute,
    decidedMinute: nyDay(decidedAt) === clock.today ? nyMinute(decidedAt) : null,
  });
  if (!ready || !order.right || !order.moneyness || !order.contracts || !order.expiryDays) return 0;
  if (!dueForRetry(order.id, clock.now)) return 0;

  const nearest = await chainFor(order.symbol, clock.now);
  if (!nearest) return 0;
  const epoch = pickExpiry(nearest.expirations ?? [], order.runDay, order.expiryDays);
  if (epoch === null) {
    await unfilled(portfolio.id, order.id, "aucune échéance à cette distance", clock.now);
    return 0;
  }
  const chain = expiryEpoch(nearest.expiry) === epoch ? nearest : await chainFor(order.symbol, clock.now, epoch);
  if (!chain || expiryEpoch(chain.expiry) !== epoch || !chainUsable(chain, clock, decidedAt)) return 0;

  // Sortie déjà acquise au cours de la cotation retenue : acheter pour revendre
  // aussitôt n'est pas l'ordre décidé. Même règle que le suivi des idées (MISSED).
  if (order.stopSpot !== null && order.targetSpot !== null) {
    const reached = levelAlreadyReached(order.right, chain.spot, order.stopSpot, order.targetSpot);
    if (reached) {
      await unfilled(
        portfolio.id,
        order.id,
        `${reached === "TARGET" ? "objectif" : "stop"} déjà atteint par le titre à l'heure de la cotation (${chain.spot.toFixed(2)} $) : achat non passé`,
        clock.now
      );
      return 0;
    }
  }

  const leg = pickLeg(legsOf(chain, order.right), chain.spot, order.right, order.moneyness);
  if (!leg) {
    await unfilled(portfolio.id, order.id, "prix d'exercice introuvable à ce rang", clock.now);
    return 0;
  }
  if (!matchesContract(order.symbol, chain.expiry, order.right, leg.strike, leg.contract)) return 0;
  const fill = openFill({ bid: leg.bid, ask: leg.ask, contracts: order.contracts, cashCents });
  if (!fill.ok) {
    if (!fill.retry) await unfilled(portfolio.id, order.id, fill.reason, clock.now);
    return 0;
  }
  await prisma.paperFill.create({
    data: {
      portfolioId: portfolio.id,
      orderId: order.id,
      outcome: "EXECUTED",
      filledAt: new Date(clock.now),
      quoteAt: new Date(chain.marketTimeMs!),
      contract: leg.contract,
      expiry: chain.expiry,
      strike: leg.strike.toFixed(4),
      right: order.right,
      contracts: fill.contracts,
      price: dollars(fill.priceCents),
      bid: leg.bid!.toFixed(4),
      ask: leg.ask!.toFixed(4),
      spot: chain.spot.toFixed(6),
      fees: dollars(fill.feesCents),
      cashDelta: dollars(fill.cashDeltaCents),
      note:
        fill.contracts < order.contracts
          ? `nombre de contrats réduit de ${order.contracts} à ${fill.contracts} : trésorerie`
          : null,
    },
  });
  return fill.cashDeltaCents;
}

/** Exécute une revente en attente. Rend la variation de trésorerie. */
async function fillClose(
  portfolio: PaperPortfolioRow,
  order: PendingOrder,
  position: PaperPosition | undefined,
  clock: Clock
): Promise<number> {
  if (!position) {
    await unfilled(portfolio.id, order.id, "position déjà soldée", clock.now);
    return 0;
  }
  const decidedAt = order.decidedAt.getTime();
  const settle = async (spot: number, quoteAt: number, note: string) => {
    const s = expirySettlement({
      right: position.right,
      strike: position.strike,
      spot,
      contracts: position.contracts,
    });
    await prisma.paperFill.create({
      data: {
        portfolioId: portfolio.id,
        orderId: order.id,
        outcome: "EXECUTED",
        filledAt: new Date(clock.now),
        quoteAt: new Date(quoteAt),
        contract: position.contract,
        expiry: position.expiry,
        strike: position.strike.toFixed(4),
        right: position.right,
        contracts: position.contracts,
        price: dollars(s.priceCents),
        spot: spot.toFixed(6),
        cashDelta: dollars(s.cashDeltaCents),
        closesFillId: position.fillId,
        note,
      },
    });
    return s.cashDeltaCents;
  };

  // En cas de redémarrage, ne jamais valoriser au cours de la séance suivante.
  if (clock.now >= sessionClose(position.expiry) + MARK_AFTER_CLOSE_MINUTES * 60_000) {
    if (!dueForRetry(order.id, clock.now)) return 0;
    const bars = await fetchDailyBars(position.symbol);
    const close = bars?.find(b => new Date(b.t).toISOString().slice(0,10) === position.expiry)?.c;
    if (!close || !Number.isFinite(close) || close <= 0) return 0;
    return settle(close, sessionClose(position.expiry), "valeur intrinsèque à la clôture du jour d’échéance");
  }
  const ready = canFill({
    weekday: clock.weekday,
    nowMinute: clock.minute,
    openMinute: SESSION_OPEN_MINUTE,
    closeMinute: clock.closeMinute,
    decidedMinute: nyDay(decidedAt) === clock.today ? nyMinute(decidedAt) : null,
  });
  if (!ready || !dueForRetry(order.id, clock.now)) return 0;

  const chain = await chainFor(position.symbol, clock.now, expiryEpoch(position.expiry));
  if (!chain || chain.expiry !== position.expiry || !chainUsable(chain, clock, decidedAt)) return 0;
  const leg = legsOf(chain, position.right).find((l) => l.contract === position.contract);
  if (!leg || leg.strike !== position.strike || (leg.ask && leg.bid && leg.bid > leg.ask)) return 0;
  const fill = closeFill({ bid: leg.bid, contracts: position.contracts });
  if (!fill.ok) return 0;
  await prisma.paperFill.create({
    data: {
      portfolioId: portfolio.id,
      orderId: order.id,
      outcome: "EXECUTED",
      filledAt: new Date(clock.now),
      quoteAt: new Date(chain.marketTimeMs!),
      contract: position.contract,
      expiry: position.expiry,
      strike: position.strike.toFixed(4),
      right: position.right,
      contracts: position.contracts,
      price: dollars(fill.priceCents),
      bid: leg!.bid!.toFixed(4),
      ask: leg!.ask !== null ? leg!.ask.toFixed(4) : null,
      spot: chain.spot.toFixed(6),
      fees: dollars(fill.feesCents),
      cashDelta: dollars(fill.cashDeltaCents),
      closesFillId: position.fillId,
    },
  });
  return fill.cashDeltaCents;
}

/** Relevé du soir : positions au prix acheteur, et le même capital en SPY. */
async function markPortfolio(portfolio: PaperPortfolioRow, clock: Clock): Promise<void> {
  const m = memory();
  if (
    !clock.weekday ||
    clock.minute < clock.closeMinute + MARK_AFTER_CLOSE_MINUTES ||
    m.marked.get(portfolio.id) === clock.today
  ) {
    return;
  }
  const done = await prisma.paperMark.count({
    where: { portfolioId: portfolio.id, day: clock.today },
  });
  if (done > 0) {
    m.marked.set(portfolio.id, clock.today);
    return;
  }
  // Pas de relevé un jour sans séance : il faut un cours du SPY daté du jour
  const spy = quoteCache.get("SPY");
  const closeAt = sessionClose(clock.today);
  if (!spy || !Number.isFinite(spy.ts) || spy.ts > clock.now || spy.ts < closeAt - 5 * 60_000 ||
      !(spy.last > 0) || nyDay(spy.ts) !== clock.today) return;
  if (!dueForRetry(`mark:${portfolio.id}`, clock.now)) return;

  const state = await loadState(portfolio);
  const valued: { contracts: number; bid: number | null }[] = [];
  for (const p of state.positions) {
    if (p.expiry <= clock.today) return;
    const chain = await chainFor(p.symbol, clock.now, expiryEpoch(p.expiry));
    if (!chain || chain.expiry !== p.expiry || !chain.marketTimeMs ||
        chain.marketTimeMs < closeAt - 5 * 60_000 || chain.marketTimeMs > closeAt + 60_000) {
      return; // cotation du jour indisponible : on réessaiera
    }
    const leg = legsOf(chain, p.right).find((l) => l.contract === p.contract);
    if (!leg || leg.strike !== p.strike || (leg.bid && leg.ask && leg.bid > leg.ask)) return;
    valued.push({ contracts: p.contracts, bid: leg.bid });
  }
  const value = equityCents(state.cashCents, valued);
  await prisma.paperMark.create({
    data: {
      portfolioId: portfolio.id,
      day: clock.today,
      cash: dollars(state.cashCents),
      positionsValue: dollars(value.positionsCents),
      equity: dollars(value.equityCents),
      spyEquity: portfolio.spyShares !== null ? (portfolio.spyShares * spy.last).toFixed(2) : null,
    },
  });
  m.marked.set(portfolio.id, clock.today);

  if (
    isBankrupt({
      equityCents: value.equityCents,
      openPositions: state.positions.length,
      pendingOrders: state.pending.length,
    })
  ) {
    await prisma.paperPortfolio.update({
      where: { id: portfolio.id },
      data: { endedAt: new Date(clock.now), endReason: "faillite" },
    });
    await openPortfolio(portfolio.provider);
    console.log(`[paper] ${portfolio.provider} : faillite de la vie n° ${portfolio.life}, une nouvelle vie commence`);
  }
}

async function tickPortfolio(portfolio: PaperPortfolioRow, clock: Clock): Promise<void> {
  // Référence SPY : fixée une fois, au premier cours de séance relevé
  if (portfolio.spyShares === null && clock.inSession) {
    const spy = liveSpot("SPY", clock);
    if (spy !== null && spy > 0) {
      const shares = portfolio.startCashCents / 100 / spy;
      await prisma.paperPortfolio.update({
        where: { id: portfolio.id },
        data: { spyShares: shares.toFixed(6) },
      });
      portfolio.spyShares = shares;
    }
  }

  let state = await loadState(portfolio);

  // 1. Sorties automatiques, en séance : un ordre de revente daté du constat
  if (clock.inSession || clock.minute >= clock.closeMinute) {
    const closing = new Set(state.pending.map((o) => o.closesFillId).filter(Boolean));
    let created = 0;
    for (const p of state.positions) {
      if (closing.has(p.fillId)) continue;
      const expired = clock.now >= sessionClose(p.expiry);
      if (!expired && !clock.inSession) continue;
      const origin = expired ? "EXPIRY" : exitReason(p, {
        spot: liveSpot(p.symbol, clock, p.openedAt.getTime()),
        today: clock.today,
        nowMinute: clock.minute,
        closeMinute: clock.closeMinute,
      });
      if (!origin) continue;
      await prisma.paperOrder.create({
        data: {
          portfolioId: portfolio.id,
          decidedAt: new Date(clock.now),
          runDay: clock.today,
          action: "CLOSE",
          origin,
          symbol: p.symbol,
          closesFillId: p.fillId,
        },
      });
      created++;
    }
    if (created > 0) state = await loadState(portfolio);
  }

  // 2. Exécutions : les reventes d'abord (elles libèrent de la trésorerie)
  let cashCents = state.cashCents;
  const byAge = [...state.pending].sort((a, b) => a.decidedAt.getTime() - b.decidedAt.getTime());
  for (const order of byAge.filter((o) => o.action === "CLOSE")) {
    const position = state.positions.find((p) => p.fillId === order.closesFillId);
    cashCents += await fillClose(portfolio, order, position, clock);
  }
  for (const order of byAge.filter((o) => o.action === "OPEN")) {
    cashCents += await fillOpen(portfolio, order, cashCents, clock);
  }

  // 3. Relevé du soir
  await markPortfolio(portfolio, clock);

  // 4. Vie d'une version antérieure : fermée une fois soldée et relevée
  if (portfolio.version !== PAPER_VERSION) await retireIfSettled(portfolio, clock);
}

/**
 * Ferme une vie d'une version antérieure quand elle n'a plus ni position ni
 * ordre, après le relevé du jour (sa dernière valeur est alors sa trésorerie).
 * Seule la fin de vie s'écrit ; une vie déjà fermée (faillite) n'est pas touchée.
 */
async function retireIfSettled(portfolio: PaperPortfolioRow, clock: Clock): Promise<void> {
  const state = await loadState(portfolio);
  if (state.positions.length > 0 || state.pending.length > 0) return;
  const marked = await prisma.paperMark.count({ where: { portfolioId: portfolio.id, day: clock.today } });
  if (marked === 0) return;
  const { count } = await prisma.paperPortfolio.updateMany({
    where: { id: portfolio.id, endedAt: null },
    data: { endedAt: new Date(clock.now), endReason: RETIRED_REASON },
  });
  if (count > 0) {
    console.log(`[paper] ${portfolio.provider} : vie n° ${portfolio.life} (règles v${portfolio.version}) soldée et fermée`);
  }
}

/** Appelé par le moteur à chaque rafraîchissement. Ne lève jamais. */
export async function runPaperTick(now = Date.now()): Promise<void> {
  const m = memory();
  if (m.running) return;
  m.running = true;
  try {
    const portfolios = await activePortfolios();
    const current = (provider: string) =>
      portfolios.some(p => p.provider === provider && p.version === PAPER_VERSION);
    if (IDEA_PROVIDERS.some(p => !current(p)) && await prisma.user.findFirst({
      where: {aiIdeas:true}, select:{id:true},
    })) {
      for (const provider of IDEA_PROVIDERS) {
        if (!current(provider)) {
          try {
            portfolios.push(await openPortfolio(provider));
          } catch {
            console.warn("[paper] initialisation différée",provider);
          }
        }
      }
    }
    if (!isTradingDay(nyDay(now))) return;
    const clock = clockAt(now);
    for (const portfolio of portfolios) {
      try {
        await tickPortfolio(portfolio, clock);
      } catch (e) {
        console.error(`[paper] ${portfolio.provider} :`, e);
      }
    }
  } catch (e) {
    console.error("[paper]", e);
  } finally {
    m.running = false;
  }
}
