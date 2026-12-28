/**
 * Escalier intraday — branchement sur le moteur (serveur).
 *
 * Chaque transaction en direct des titres suivis passe par la machine
 * (`machine.ts`). Une marche franchie est écrite en base, le contrat de la
 * règle est coté, et le message Discord de l'escalier est créé puis RÉÉCRIT à
 * chaque marche (un seul message par escalier et par abonné). Le
 * franchissement est inscrit au laboratoire comme tout autre signal.
 *
 * Quand l'escalier est actif, c'est lui qui parle sur Discord : le radar et
 * les cassures d'Opportunités continuent d'être mesurés, sans message.
 * Rien ici ne passe d'ordre. Tout est « à l'essai ».
 */

import { prisma } from "@/lib/db/client";
import type { Prisma } from "@/generated/prisma";
import { getBars } from "@/lib/marketdata/bar-cache";
import { completedBars } from "@/lib/marketdata/bar-series";
import { fetchDailyBars } from "@/lib/marketdata/bars";
import { nyDay, nyMinute, sessionCloseMinute } from "@/lib/marketdata/ny-time";
import { fetchOptionsChain } from "@/lib/marketdata/options-chain";
import type { Quote } from "@/lib/marketdata/types";
import { editDiscordMessage, postDiscordMessage } from "@/lib/notify/discord";
import { userChannels } from "@/lib/notify/dispatch";
import { usable } from "@/lib/opportunities/detector";
import {
  contractIdea,
  ideaExpiry,
  repricedIdea,
  type ContractIdea,
} from "@/lib/options/contract-idea";
import { registerSignal } from "@/lib/outcomes/repository";
import { DEFAULT_COST_BPS } from "@/lib/outcomes/types";
import { StairMachine, VERSION, type LevelKind, type Stage, type StairEvent } from "./machine";
import { stairMessage, type StairView } from "./message";

/** Titres suivis : ceux dont les options sont les plus liquides. */
export const STAIR_SYMBOLS = ["SPY", "QQQ", "NVDA", "TSLA", "AAPL", "AMZN", "META", "AMD"] as const;
const UNIVERSE = new Set<string>(STAIR_SYMBOLS);
/** Nouveaux messages par abonné et par séance : au-delà, les escaliers sont suivis sans message */
const MAX_NEW_MESSAGES_PER_DAY = 12;
const FLUSH_MS = 15_000;
const PREVIOUS_RETRY_MS = 10 * 60_000;

/**
 * Actif par défaut en production seulement (comme le radar) ;
 * `STAIRS_ENABLED=1` l'active en dev, `STAIRS_DISABLED=1` le coupe partout.
 */
export function stairsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.STAIRS_DISABLED === "1") return false;
  return env.NODE_ENV === "production" || env.STAIRS_ENABLED === "1";
}

interface CheckRow {
  rank: number;
  afterMinutes: number;
  held: boolean;
  price: number;
  at: number;
  /** Prime côté acheteur relevée au contrôle */
  optionBid?: number | null;
}
interface ContractRow extends ContractIdea {
  /** Prime reçue en direct, sinon différée de 15 min */
  live: boolean;
  quotes: { stage: string; bid: number | null; ask: number | null; at: number }[];
}

interface Memory {
  machine: StairMachine;
  queues: Map<string, Promise<void>>;
  previous: Map<string, { day: string; retryAt: number }>;
  timer: ReturnType<typeof setInterval> | null;
}
const globalRef = globalThis as unknown as { __alertDeskStairs?: Memory };
const memory = (): Memory =>
  (globalRef.__alertDeskStairs ??= {
    machine: new StairMachine({ day: nyDay, minute: nyMinute, closeMinute: sessionCloseMinute }),
    queues: new Map(),
    previous: new Map(),
    timer: null,
  });

const allowedEmails = () =>
  (process.env.ALLOWED_EMAILS ?? "")
    .toLowerCase()
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** Extrêmes de la séance précédente : une lecture par titre et par jour, bougies déjà en cache d'abord. */
function loadPreviousDay(symbol: string, day: string, now: number): void {
  const m = memory();
  const seen = m.previous.get(symbol);
  if (seen && seen.day === day && now < seen.retryAt) return;
  m.previous.set(symbol, { day, retryAt: now + PREVIOUS_RETRY_MS });
  void (async () => {
    const bars = getBars(symbol) ?? (await fetchDailyBars(symbol, "1mo"));
    const last = bars ? completedBars(bars, now).at(-1) : undefined;
    if (!last) return;
    m.machine.setPreviousDay(symbol, day, last.h, last.l);
    m.previous.set(symbol, { day, retryAt: Infinity });
  })().catch(() => undefined);
}

/** Chaîne de l'échéance de la règle : contrat proposé, ou jambe d'un contrat déjà choisi. */
async function chainOf(symbol: string, now: number, expiry?: string) {
  const nearest = await fetchOptionsChain(symbol);
  if (!nearest) return null;
  const epoch = expiry
    ? Date.parse(`${expiry}T00:00:00Z`) / 1000
    : ideaExpiry(nearest.expirations ?? [], nyDay(now));
  if (epoch === null) return null;
  const wanted = new Date(epoch * 1000).toISOString().slice(0, 10);
  return nearest.expiry === wanted ? nearest : fetchOptionsChain(symbol, epoch);
}

/** Contrat et prime du moment pour cette marche. La chaîne Yahoo a 15 minutes de retard. */
async function quoteContract(
  symbol: string,
  direction: number,
  current: ContractRow | null,
  stage: string,
  now: number
): Promise<{ contract: ContractRow | null; bid: number | null }> {
  try {
    const chain = await chainOf(symbol, now, current?.expiry);
    if (!chain) return { contract: current, bid: null };
    const legs = (direction > 0 ? chain.calls : chain.puts).map((l) => ({
      contract: l.standardContract || undefined,
      strike: l.strike,
      bid: l.bid,
      ask: l.ask,
    }));
    if (!current) {
      const idea = contractIdea({ direction, spot: chain.spot, expiry: chain.expiry, legs, now });
      if (!idea) return { contract: null, bid: null };
      const leg = legs.find((l) => l.strike === idea.strike);
      return {
        contract: { ...idea, live: false, quotes: [{ stage, bid: leg?.bid ?? null, ask: idea.ask, at: now }] },
        bid: leg?.bid ?? null,
      };
    }
    const leg = legs.find((l) => l.strike === current.strike);
    const quotes = [...current.quotes, { stage, bid: leg?.bid ?? null, ask: leg?.ask ?? null, at: now }];
    // Au franchissement, le prix d'entrée est la prime du moment, pas celle de l'annonce
    const base =
      stage === "TRIGGERED" && leg?.ask
        ? repricedIdea(current, { spot: chain.spot, ask: leg.ask, now })
        : current;
    return { contract: { ...base, live: false, quotes }, bid: leg?.bid ?? null };
  } catch {
    return { contract: current, bid: null };
  }
}

type Row = NonNullable<Awaited<ReturnType<typeof prisma.stairEvent.findUnique>>>;

export function viewOf(row: Row): StairView {
  return {
    symbol: row.symbol,
    kind: row.kind as LevelKind,
    direction: row.direction > 0 ? 1 : -1,
    level: Number(row.level),
    stage: row.stage as Stage,
    formingPrice: row.formingPrice ? Number(row.formingPrice) : null,
    triggerPrice: row.triggerPrice ? Number(row.triggerPrice) : null,
    checks: row.checks as unknown as CheckRow[],
    contract: row.contract as unknown as ContractRow | null,
  };
}

/** Écrit la marche en base. Rend la ligne à jour, ou null si l'événement n'apporte rien. */
async function persist(e: StairEvent): Promise<Row | null> {
  const identity = {
    id: e.id,
    version: VERSION,
    day: e.day,
    symbol: e.symbol,
    kind: e.kind,
    direction: e.direction,
    level: e.level.toFixed(6),
  };
  const existing = await prisma.stairEvent.findUnique({ where: { id: e.id } });
  if (e.stage === "FORMING") {
    if (existing) return null;
    return prisma.stairEvent.create({
      data: { ...identity, stage: "FORMING", formingAt: new Date(e.at), formingPrice: e.price.toFixed(6) },
    });
  }
  if (e.stage === "TRIGGERED") {
    if (existing?.triggeredAt) return null;
    const data = { stage: "TRIGGERED", triggeredAt: new Date(e.at), triggerPrice: e.price.toFixed(6) };
    return existing
      ? prisma.stairEvent.update({ where: { id: e.id }, data })
      : prisma.stairEvent.create({ data: { ...identity, ...data } });
  }
  if (!existing?.triggeredAt || e.check === undefined) return null;
  const checks = existing.checks as unknown as CheckRow[];
  if (checks.some((c) => c.rank === e.check)) return null;
  const next: CheckRow[] = [
    ...checks,
    { rank: e.check, afterMinutes: e.afterMinutes ?? 0, held: e.stage === "HELD", price: e.price, at: e.at },
  ];
  return prisma.stairEvent.update({
    where: { id: e.id },
    data: {
      stage: e.stage,
      checks: next as unknown as Prisma.InputJsonValue,
      held: e.final ? e.stage === "HELD" : null,
    },
  });
}

/** Crée ou réécrit le message de l'escalier chez chaque abonné Discord. */
async function deliver(row: Row): Promise<void> {
  const text = stairMessage(viewOf(row));
  const subscribers = await prisma.user.findMany({
    where: { opportunityDiscord: true, email: { in: allowedEmails(), mode: "insensitive" } },
    select: { id: true },
  });
  if (subscribers.length === 0) return;
  const messages = { ...(row.messages as Record<string, string>) };
  let changed = false;
  for (const { id: userId } of subscribers) {
    const target = (await userChannels(userId, "opportunities")).discord;
    if (!target || "error" in target) continue;
    if (messages[userId]) {
      await editDiscordMessage(target.target, messages[userId], text);
      continue;
    }
    const today = await prisma.stairEvent.findMany({ where: { day: row.day }, select: { messages: true } });
    const sent = today.filter((r) => userId in (r.messages as Record<string, string>)).length;
    if (sent >= MAX_NEW_MESSAGES_PER_DAY) continue;
    const result = await postDiscordMessage(target.target, text);
    if (result.ok && result.messageId) {
      messages[userId] = result.messageId;
      changed = true;
    }
  }
  if (changed) await prisma.stairEvent.update({ where: { id: row.id }, data: { messages } });
}

async function handle(e: StairEvent): Promise<void> {
  let row = await persist(e);
  if (!row) return;
  const now = Date.now();

  if (e.stage === "TRIGGERED") {
    // Mesure commune : entrée à la bougie suivante, comme toute cassure
    await registerSignal(
      {
        source: "OPPORTUNITY",
        signalId: e.id,
        symbol: e.symbol,
        strategyKey: e.kind === "OPENING" ? "escalier_ouverture" : "escalier_veille",
        strategyVersion: VERSION,
        detectedAt: now,
        direction: e.direction,
        entry: { kind: "next_open" },
        costBps: DEFAULT_COST_BPS,
        context: { level: e.level, tickAt: e.at, formed: row.formingAt !== null },
      },
      getBars("SPY"),
      { horizons: ["15m", "1h"] }
    ).catch(() => console.warn("[escalier] inscription au laboratoire impossible", e.id));
  }

  const stage = e.check ? `${e.stage}:${e.check}` : e.stage;
  const quoted = await quoteContract(e.symbol, e.direction, row.contract as unknown as ContractRow | null, stage, now);
  const data: Prisma.StairEventUpdateInput = {};
  if (quoted.contract) data.contract = quoted.contract as unknown as Prisma.InputJsonValue;
  if (e.check !== undefined) {
    const checks = (row.checks as unknown as CheckRow[]).map((c) =>
      c.rank === e.check ? { ...c, optionBid: quoted.bid } : c
    );
    data.checks = checks as unknown as Prisma.InputJsonValue;
  }
  if (Object.keys(data).length > 0) row = await prisma.stairEvent.update({ where: { id: row.id }, data });

  await deliver(row);
}

/** Les marches d'un même escalier se traitent dans l'ordre, l'une après l'autre. */
function enqueue(e: StairEvent): void {
  const m = memory();
  const next = (m.queues.get(e.id) ?? Promise.resolve())
    .then(() => handle(e))
    .catch((err) => console.error("[escalier]", e.id, err));
  m.queues.set(e.id, next);
  if (m.queues.size > 500) m.queues.clear();
}

function startTimer(): void {
  const m = memory();
  if (m.timer) return;
  m.timer = setInterval(() => {
    for (const e of m.machine.flush(Date.now())) enqueue(e);
  }, FLUSH_MS);
  m.timer.unref?.();
}

/** Fin des traitements en cours (essais) : toutes les marches reçues sont écrites et envoyées. */
export async function stairsSettled(): Promise<void> {
  await Promise.all([...memory().queues.values()]);
}

/** Appelé par le moteur pour chaque transaction reçue en direct. */
export function observeStair(q: Quote): void {
  if (!stairsEnabled() || !UNIVERSE.has(q.symbol)) return;
  const now = Date.now();
  if (!usable(q, now)) return;
  loadPreviousDay(q.symbol, nyDay(q.ts), now);
  startTimer();
  for (const e of memory().machine.observe({ symbol: q.symbol, price: q.last, ts: q.ts })) enqueue(e);
}
