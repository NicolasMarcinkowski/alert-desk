import { currentChain, matchesContract } from "@/lib/options/quote-validity";
import { prisma } from "@/lib/db/client";
import type { Idea, IdeaTracking, Prisma } from "@/generated/prisma";
import { expiries, rankContracts } from "./contract";
import { backfillIntradayBars, loadIntradayBars } from "@/lib/marketdata/intraday-store";
import { nyDay } from "@/lib/marketdata/ny-time";
import { measureIdeaPlan, sessionOpen, STEP_MS } from "@/lib/outcomes/measure";
import { chainOnce } from "@/lib/options/contract-quote";
import { closeFill, openFill, pickExpiry, pickLeg, feeCents } from "@/lib/paper/execution";
import { PAPER_RULES } from "@/lib/paper/rules";
import { sessionClose } from "./calendar";
import { addSessions } from "./validate";

type Row = IdeaTracking & { idea: Idea };
type Update = Prisma.IdeaTrackingUpdateManyMutationInput;
const MINUTE = 60000;

/** Une seule fenêtre de cotation après chaque constat. Une sortie trop
 * tardive pour Yahoo est reportée à l'ouverture suivante, jamais un achat. */
async function optionStep(row: Row, now: number): Promise<Update> {
  const { idea, entryAt, exitAt } = row;
  if (row.origin !== "LIVE" || !["WAITING", "OPEN"].includes(row.optionState)) return {};
  if (row.state === "MISSING") return { optionState: "MISSING" };
  if (!entryAt) return row.state === "WAITING" ? {} : { optionState: "NO_ENTRY" };
  const selling = row.optionState === "OPEN";
  if (!selling && exitAt) return { optionState: "MISSED" };
  if (selling && !exitAt) return {};
  const event = selling ? exitAt!.getTime() : entryAt.getTime();
  const delay = PAPER_RULES.quoteDelayMinutes * MINUTE;
  let day = nyDay(event);
  let start = event;
  if (selling && start + delay >= sessionClose(day)) {
    day = addSessions(day, 1);
    start = sessionOpen(day);
  }
  if (now >= Math.min(sessionClose(day), start + 45 * MINUTE)) {
    return { optionState: selling ? "NO_BID" : "NO_ASK" };
  }
  if (now < start + delay) return {};
  const up = idea.direction === "CALL";
  const read = async (expiry: string) => {
    const chain = await chainOnce(idea.symbol, Date.parse(expiry) / 1000);
    const ts = chain?.marketTimeMs;
    if (!chain || chain.expiry !== expiry || !currentChain(ts, now) || ts <= start || nyDay(ts) !== day || !(chain.spot > 0)) return null;
    const legs = (up ? chain.calls : chain.puts).map(l => ({
      contract: matchesContract(idea.symbol,expiry,idea.direction,l.strike,l.standardContract) ? l.standardContract : undefined, strike: l.strike,
      bid: l.bid ?? null, ask: l.ask ?? null,
    }));
    return { legs, ts, spot: chain.spot };
  };
  if (!selling) {
    const epochs = (await chainOnce(idea.symbol))?.expirations ?? [];
    const legacy = pickExpiry(epochs, day, 30);
    const dates = row.version === 1 ? (legacy ? [legacy] : []) : expiries(epochs, day);
    const choices = [];
    for (const epoch of dates) {
      const expiry = new Date(epoch * 1000).toISOString().slice(0, 10);
      const quote = await read(expiry);
      if (!quote) continue;
      const {legs, spot, ts} = quote;
      const sign = up ? 1 : -1;
      const target = Number(idea.targetSpot), stop = Number(idea.stopSpot);
      if (sign * (spot - target) >= 0 || sign * (spot - stop) <= 0) return { optionState: "MISSED" };
      const best = row.version === 1
        ? {leg: pickLeg(legs, spot, idea.direction, "ATM"), score: 0}
        : rankContracts(legs, spot, (epoch*1000-Date.parse(day))/86400000, up, target, stop)[0];
      if (best?.leg) choices.push({...best, expiry, ts});
    }
    if (!choices.length) return {};
    const {leg, expiry, ts} = choices.sort((a,b) => b.score-a.score)[0];
    if (!leg?.contract || !leg.ask || !leg.bid) return {};
    const buy = openFill({ ...leg, contracts: 1, cashCents: Number.MAX_SAFE_INTEGER });
    if (!buy.ok || buy.priceCents <= 0) return {};
    return { optionState: "OPEN", expiry, contract: leg.contract, buyAt: new Date(ts),
      buyAsk: leg.ask.toFixed(6), buyBid: leg.bid.toFixed(6) };
  }
  if (!row.expiry) return {};
  const quote = await read(row.expiry);
  if (!quote) return {};
  const { legs, ts } = quote;
  const leg = legs.find(l => l.contract === row.contract);
  if (!leg?.bid || !row.buyAsk || !row.buyAt || ts <= row.buyAt.getTime() ||
      (leg.ask !== null && leg.bid > leg.ask)) return {};
  const sale = closeFill({ bid: leg.bid, contracts: 1 });
  if (!sale.ok) return {};
  const cost = Math.round(Number(row.buyAsk) * 100) * PAPER_RULES.multiplier + feeCents(1);
  return { optionState: "CLOSED", sellAt: new Date(ts), sellBid: leg.bid.toFixed(6),
    sellAsk: leg.ask?.toFixed(6) ?? null, optionNet: ((sale.cashDeltaCents - cost) / 100).toFixed(4) };
}

async function advance(row: Row, now: number) {
  const idea = row.idea;
  if (row.state === "OPEN" || row.state === "WAITING") {
    const detectedAt = idea.createdAt.getTime();
    const measure = async () => measureIdeaPlan({
      detectedAt, direction: idea.direction, level: Number(idea.entryLevel),
      stop: Number(idea.stopSpot), target: Number(idea.targetSpot),
      validUntil: idea.validUntil.toISOString().slice(0, 10),
    }, await loadIntradayBars(idea.symbol, "5m", detectedAt, now - STEP_MS), now);
    let m = await measure();
    if (m.gapAt && now - m.gapAt >= STEP_MS + 2 * MINUTE &&
        now >= (repairs.get(idea.symbol) ?? 0)) {
      repairs.set(idea.symbol, now + 5 * MINUTE);
      await backfillIntradayBars([idea.symbol], now - m.gapAt > 4 * 86400000 ? "1mo" : "5d", now);
      m = await measure();
    }
    if (row.state === "OPEN" && m.state === "WAITING") return;
    if (m.state !== row.state) {
      const updated = await prisma.ideaTracking.updateMany({
        where: { ideaId: idea.id, state: row.state, version: row.version },
        data: {
          targetProgress: m.targetProgress?.toFixed(6),
          state: m.state, entryAt: m.entryAt ? new Date(m.entryAt) : undefined,
          entryPrice: m.entryPrice?.toFixed(6), exitAt: m.exitAt ? new Date(m.exitAt) : undefined,
          exitPrice: m.exitPrice?.toFixed(6), netPct: m.netPct?.toFixed(6),
        },
      });
      if (!updated.count) return;
      row = await prisma.ideaTracking.findUniqueOrThrow({ where: { ideaId: idea.id }, include: { idea: true } });
    }
    if (m.gapAt && m.state === "OPEN" && now - m.gapAt >= STEP_MS + 2 * MINUTE) return;
  }
  const data = await optionStep(row, now);
  if (data.optionState) {
    if (row.optionState === "OPEN" && data.optionState !== "OPEN") data.optionEndedAt = new Date(now);
    await prisma.ideaTracking.updateMany({
      where: { ideaId: idea.id, version: row.version, optionState: row.optionState, state: row.state }, data,
    });
  }
}

const shared = globalThis as typeof globalThis & { __trackingIdeas?: boolean; __ideaRepairs?: Map<string, number> };

const repairs = shared.__ideaRepairs ??= new Map<string, number>();

/** Un échec par titre ne bloque ni les autres idées ni le portefeuille libre. */
export async function trackIdeas(now = Date.now()) {
  if (shared.__trackingIdeas) return false;
  shared.__trackingIdeas = true;
  try {
    const active = { in: ["WAITING", "OPEN"] };
    const rows = await prisma.ideaTracking.findMany({
      where: { version: { in: [1,2] }, OR: [{ state: active }, { optionState: active }] },
      include: { idea: true },
    });
    for (const row of rows) {
      try { await advance(row, now); }
      catch (e) { console.error("[ideas] suivi", row.idea.symbol, e); }
    }
    return true;
  } finally {
    shared.__trackingIdeas = false;
  }
}
