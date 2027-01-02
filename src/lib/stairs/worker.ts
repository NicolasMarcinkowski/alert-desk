/**
 * Escalier intraday — branchement sur le moteur (serveur).
 *
 * Chaque transaction en direct des titres suivis passe par la machine
 * (`machine.ts`). Une marche franchie est écrite en base, puis le message
 * Discord de l'escalier est créé ou RÉÉCRIT (un seul message par escalier et
 * par abonné) : l'état d'abord, la prime du contrat ensuite, pour qu'une
 * chaîne d'options lente ne retarde jamais l'annonce. Le franchissement est
 * inscrit au laboratoire comme tout autre signal.
 *
 * L'escalier remplace sur Discord le radar et les cassures d'Opportunités,
 * titre par titre, pour ses abonnés, et seulement là où il lui reste quelque
 * chose à annoncer (`stairAudience`).
 * Rien ici ne passe d'ordre. Tout est « à l'essai ».
 */

import { prisma } from "@/lib/db/client";
import type { Prisma } from "@/generated/prisma";
import { fetchDailyBars } from "@/lib/marketdata/bars";
import { nyDay, nyMinute, sessionCloseMinute } from "@/lib/marketdata/ny-time";
import type { Quote } from "@/lib/marketdata/types";
import { editDiscordMessage, postDiscordMessage } from "@/lib/notify/discord";
import { userChannels } from "@/lib/notify/dispatch";
import type { SendResult } from "@/lib/notify/outcome";
import { usable } from "@/lib/opportunities/detector";
import { contractIdea, repricedIdea, type ContractIdea } from "@/lib/options/contract-idea";
import { ruleChain } from "@/lib/options/contract-quote";
import { registerSignal, spyDailyBars } from "@/lib/outcomes/repository";
import { DEFAULT_COST_BPS } from "@/lib/outcomes/types";
import {
  previousSession,
  StairMachine,
  VERSION,
  type LevelKind,
  type Stage,
  type StairEvent,
} from "./machine";
import { holdingsLine, stairMessage, type Holding, type StairView } from "./message";

/**
 * Actif par défaut en production seulement (comme le radar) ;
 * `STAIRS_ENABLED=1` l'active en dev, `STAIRS_DISABLED=1` le coupe partout.
 */
export function stairsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.STAIRS_DISABLED === "1") return false;
  return env.NODE_ENV === "production" || env.STAIRS_ENABLED === "1";
}

/** Titres suivis : ceux dont les options sont les plus liquides. */
export const STAIR_SYMBOLS = ["SPY", "QQQ", "NVDA", "TSLA", "AAPL", "AMZN", "META", "AMD"] as const;
const UNIVERSE = new Set<string>(STAIR_SYMBOLS);
/** Nouveaux messages par abonné et par séance : au-delà, les escaliers sont suivis sans message */
const MAX_NEW_MESSAGES_PER_DAY = 12;
const FLUSH_MS = 15_000;
const RETRY_MS = 30_000;
/** Extrêmes de la veille : lus dès 9 h à New York, avant l'ouverture */
const PREVIOUS_FROM_MINUTE = 540;
const PREVIOUS_RETRY_MS = 10 * 60_000;
/** Attente maximale de la chaîne d'options avant d'envoyer sans elle */
const QUOTE_WAIT_MS = 4_000;
/** Un envoi Discord en échec est repris à chaque passage d'horloge, tant de fois au plus (5 minutes) */
const MAX_REDELIVERIES = 20;
/** Sans cours en direct depuis ce délai, un titre n'est plus tenu pour suivi */
const SILENT_AFTER_MS = 5 * 60_000;
/** Une formation restée sans franchissement cesse de faire taire le radar après ce délai */
const FORMING_HOLDS_MS = 30 * 60_000;

interface CheckRow {
  rank: number;
  afterMinutes: number;
  held: boolean;
  price: number;
  at: number;
  /** Échec constaté entre deux contrôles */
  early?: boolean;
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
  /** Lectures de la veille en cours */
  loading: Set<Promise<void>>;
  timer: ReturnType<typeof setInterval> | null;
  /** Reprise après redémarrage : aucun cours n'est traité avant qu'elle ait abouti */
  ready: boolean;
  resuming: Promise<void> | null;
  resumeRetryAt: number;
  /** Escaliers dont le dernier envoi a échoué, et le nombre de reprises déjà faites */
  dirty: Map<string, number>;
  /** Reprises en file : une seule à la fois par escalier */
  busy: Set<string>;
  /** Annonces qui n'ont pas pu être remises : escalier → abonnés à qui elle reste due */
  owed: Map<string, Set<string>>;
}
const globalRef = globalThis as unknown as { __alertDeskStairs?: Memory };
const memory = (): Memory =>
  (globalRef.__alertDeskStairs ??= {
    machine: new StairMachine({ day: nyDay, minute: nyMinute, closeMinute: sessionCloseMinute }),
    queues: new Map(),
    previous: new Map(),
    loading: new Set(),
    timer: null,
    ready: false,
    resuming: null,
    resumeRetryAt: 0,
    dirty: new Map(),
    busy: new Set(),
    owed: new Map(),
  });

const allowedEmails = () =>
  (process.env.ALLOWED_EMAILS ?? "")
    .toLowerCase()
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * Extrêmes de la séance précédente : une lecture par titre et par jour, sur des
 * bougies FRAÎCHES — une bougie de la veille restée en cache depuis sa séance
 * serait partielle.
 */
function loadPreviousDay(symbol: string, day: string, now: number): void {
  const m = memory();
  const seen = m.previous.get(symbol);
  if (seen && seen.day === day && now < seen.retryAt) return;
  m.previous.set(symbol, { day, retryAt: now + PREVIOUS_RETRY_MS });
  const load = (async () => {
    const previous = previousSession((await fetchDailyBars(symbol, "1mo")) ?? [], day);
    if (!previous) return;
    m.machine.setPreviousDay(symbol, day, previous.high, previous.low);
    m.previous.set(symbol, { day, retryAt: Infinity });
  })()
    .catch(() => undefined)
    .finally(() => m.loading.delete(load));
  m.loading.add(load);
}

/** Contrat et prime du moment pour cette marche. La chaîne Yahoo a 15 minutes de retard. */
async function quoteContract(
  symbol: string,
  direction: number,
  current: ContractRow | null,
  stage: string,
  now: number
): Promise<{ contract: ContractRow | null; bid: number | null }> {
  // Le contrat se choisit à l'annonce. Plus tard, son prix d'entrée serait inventé après coup.
  if (!current && stage !== "FORMING" && stage !== "TRIGGERED") return { contract: null, bid: null };
  try {
    const chain = await ruleChain(symbol, direction, now, current?.expiry);
    if (!chain) return { contract: current, bid: null };
    if (!current) {
      const idea = contractIdea({ direction, spot: chain.spot, expiry: chain.expiry, legs: chain.legs, now });
      if (!idea) return { contract: null, bid: null };
      const leg = chain.legs.find((l) => l.strike === idea.strike);
      return {
        contract: { ...idea, live: false, quotes: [{ stage, bid: leg?.bid ?? null, ask: idea.ask, at: now }] },
        bid: leg?.bid ?? null,
      };
    }
    const leg = chain.legs.find((l) => l.strike === current.strike);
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

/** Résultat de `work`, ou `fallback` s'il tarde ou échoue. */
function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    const done = (value: T) => {
      clearTimeout(timer);
      resolve(value);
    };
    work.then(done, () => done(fallback));
  });
}

type Row = NonNullable<Awaited<ReturnType<typeof prisma.stairEvent.findUnique>>>;

const isFinal = (row: Row) => row.stage === "CLOSED" || row.stage === "FAILED" || row.held !== null;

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
    closedReason: row.closedReason as StairView["closedReason"],
    contract: row.contract as unknown as ContractRow | null,
  };
}

/**
 * Écrit la marche en base. Rend la ligne à jour, ou null si l'événement
 * n'apporte rien. Chaque suite porte son franchissement : s'il manque en base
 * (une écriture a pu échouer), il est écrit ici plutôt que de figer l'escalier.
 */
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
  if (existing && isFinal(existing)) return null;
  if (e.stage === "FORMING") {
    if (existing) return null;
    return prisma.stairEvent.create({
      data: { ...identity, stage: "FORMING", formingAt: new Date(e.at), formingPrice: e.price.toFixed(6) },
    });
  }
  const crossing =
    e.triggeredAt !== undefined && e.triggerPrice !== undefined
      ? { triggeredAt: new Date(e.triggeredAt), triggerPrice: e.triggerPrice.toFixed(6) }
      : null;
  if (e.stage === "TRIGGERED") {
    if (existing?.triggeredAt || !crossing) return null;
    const data = { stage: "TRIGGERED", ...crossing };
    return existing
      ? prisma.stairEvent.update({ where: { id: e.id }, data })
      : prisma.stairEvent.create({ data: { ...identity, ...data } });
  }
  // Suite d'un escalier : elle se rapporte au franchissement écrit, jamais à un autre
  if (existing?.triggeredAt && existing.triggeredAt.getTime() !== e.triggeredAt) return null;
  const missing = !existing?.triggeredAt && crossing ? crossing : {};
  if (e.stage === "CLOSED") {
    // Jamais écrit : jamais annoncé, rien à clore
    if (!existing) return null;
    return prisma.stairEvent.update({
      where: { id: e.id },
      data: { ...missing, stage: "CLOSED", closedReason: e.reason ?? null },
    });
  }
  if (!crossing || e.check === undefined) return null;
  const checks = (existing?.checks ?? []) as unknown as CheckRow[];
  if (checks.some((c) => c.rank === e.check)) return null;
  const next: CheckRow[] = [
    ...checks,
    {
      rank: e.check,
      afterMinutes: e.afterMinutes ?? 0,
      held: e.stage === "HELD",
      price: e.price,
      at: e.at,
      ...(e.early ? { early: true } : {}),
    },
  ];
  const data = {
    ...missing,
    stage: e.stage,
    checks: next as unknown as Prisma.InputJsonValue,
    held: e.final ? e.stage === "HELD" : null,
  };
  return existing
    ? prisma.stairEvent.update({ where: { id: e.id }, data })
    : prisma.stairEvent.create({ data: { ...identity, ...data } });
}

/**
 * Abonnés Discord de l'escalier et leur salon : ceux des Opportunités et ceux
 * du radar, les deux voix qu'il remplace. Chacun garde le salon qu'il a choisi
 * pour sa catégorie ; une catégorie désactivée dans Réglages reste muette.
 */
async function stairTargets(): Promise<Map<string, string>> {
  const users = await prisma.user.findMany({
    where: {
      email: { in: allowedEmails(), mode: "insensitive" },
      OR: [{ opportunityDiscord: true }, { radarSubscription: { is: { discord: true } } }],
    },
    select: { id: true, opportunityDiscord: true, radarSubscription: { select: { discord: true } } },
  });
  const targets = new Map<string, string>();
  for (const user of users) {
    const categories = [
      ...(user.opportunityDiscord ? (["opportunities"] as const) : []),
      ...(user.radarSubscription?.discord ? (["radar"] as const) : []),
    ];
    for (const category of categories) {
      const discord = (await userChannels(user.id, category)).discord;
      if (discord && "target" in discord) {
        targets.set(user.id, discord.target);
        break;
      }
    }
  }
  return targets;
}

/** Nouveaux messages déjà reçus ce jour-là, par abonné. */
async function sentCounts(day: string): Promise<Map<string, number>> {
  const rows = await prisma.stairEvent.findMany({ where: { day }, select: { messages: true } });
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const userId of Object.keys(row.messages as Record<string, string>)) {
      counts.set(userId, (counts.get(userId) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Abonnés à qui l'escalier parle de CE titre en ce moment : pour eux seulement,
 * le radar et les Opportunités se taisent sur Discord pour ce titre (Telegram
 * n'est jamais concerné). Vide si l'escalier est coupé, s'il ne suit pas le
 * titre, si aucun de ses escaliers n'est déclenché ou en formation depuis moins
 * de 30 minutes, ou sans cours depuis 5 minutes. Un niveau seulement armé, loin
 * du cours, ne fait plus taire le radar : sinon les 8 titres de l'escalier
 * restaient muets presque toute la séance. Un abonné arrivé au plafond de
 * messages n'en fait plus partie.
 */
export async function stairAudience(symbol: string, now: number): Promise<Set<string>> {
  if (!stairsEnabled() || !memory().machine.engaged(symbol, now, SILENT_AFTER_MS, FORMING_HOLDS_MS)) {
    return new Set();
  }
  const [targets, counts] = await Promise.all([stairTargets(), sentCounts(nyDay(now))]);
  return new Set([...targets.keys()].filter((id) => (counts.get(id) ?? 0) < MAX_NEW_MESSAGES_PER_DAY));
}

/** Titres sur lesquels il reste un escalier à annoncer ou à suivre en ce moment. */
export function stairsFollowed(now: number): string[] {
  const machine = memory().machine;
  return STAIR_SYMBOLS.filter((symbol) => machine.live(symbol, now, SILENT_AFTER_MS));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Trois essais pour une écriture en base : une coupure brève ne doit pas figer un escalier. */
async function retried<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (err) {
      if (attempt >= 3) throw err;
      await sleep(300 * attempt);
    }
  }
}

/**
 * Jusqu'à trois essais. Un 429 attend le délai demandé par Discord ; une issue
 * inconnue n'est retentée sur-le-champ que pour une réécriture, qui ne peut pas faire de doublon.
 */
async function patiently<T extends SendResult>(send: () => Promise<T>, idempotent: boolean): Promise<T> {
  let result = await send();
  for (let attempt = 1; attempt < 3 && !result.ok; attempt++) {
    if (result.status !== 429 && !(idempotent && result.uncertain)) break;
    await sleep(Math.min(result.retryAfterMs ?? 1_000 * attempt, 10_000));
    result = await send();
  }
  return result;
}

const shortDate = (d: Date) => d.toISOString().slice(8, 10) + "/" + d.toISOString().slice(5, 7);

/**
 * Ce que chaque abonné détient déjà sur le titre : positions réelles (titre ou
 * options dessus) et plans suivis ouverts. Une lecture impossible n'empêche
 * jamais l'envoi : le message part sans cette ligne.
 */
async function holdings(userIds: readonly string[], symbol: string): Promise<Map<string, Holding[]>> {
  const out = new Map<string, Holding[]>();
  if (!userIds.length) return out;
  const add = (userId: string, h: Holding) => out.set(userId, [...(out.get(userId) ?? []), h]);
  try {
    const [positions, plans] = await Promise.all([
      prisma.position.findMany({
        where: {
          quantity: { not: 0 },
          account: { userId: { in: [...userIds] } },
          instrument: { OR: [{ symbol, underlyingSymbol: null }, { underlyingSymbol: symbol }] },
        },
        select: {
          quantity: true,
          account: { select: { userId: true } },
          instrument: { select: { putCall: true, strike: true, expiry: true, occSymbol: true } },
        },
      }),
      prisma.tradePlan.findMany({
        where: { userId: { in: [...userIds] }, symbol, state: "OPEN" },
        select: { userId: true, putCall: true, strike: true, expiry: true, occSymbol: true },
      }),
    ]);
    const planned = new Set(plans.map((p) => `${p.userId}:${p.occSymbol}`));
    for (const p of plans) {
      add(p.userId, {
        label: `${p.putCall} ${Number(p.strike)} · ${shortDate(p.expiry)} (plan suivi)`,
        direction: p.putCall === "PUT" ? -1 : 1,
      });
    }
    for (const p of positions) {
      const qty = Number(p.quantity);
      const { putCall, strike, expiry, occSymbol } = p.instrument;
      const userId = p.account.userId;
      // Déjà dit par son plan suivi
      if (occSymbol && planned.has(`${userId}:${occSymbol}`)) continue;
      const side = qty > 0 ? 1 : -1;
      add(userId, putCall
        ? {
            label: `${qty > 0 ? "" : "vente "}${putCall} ${Number(strike)}${expiry ? ` · ${shortDate(expiry)}` : ""} ×${Math.abs(qty)}`,
            direction: (putCall === "PUT" ? -side : side) as 1 | -1,
          }
        : { label: `${qty > 0 ? "" : "vente à découvert, "}${Math.abs(qty)} titres`, direction: side as 1 | -1 });
    }
  } catch {
    console.warn("[escalier] positions ouvertes illisibles", symbol);
  }
  return out;
}

/**
 * Abonnés à qui un AUTRE escalier du même titre et du même sens, encore en
 * cours, a déjà été annoncé : un même mouvement qui passe le plus haut de
 * l'ouverture puis celui de la veille ne fait pas deux messages. Le second est
 * suivi et mesuré comme les autres, sans message.
 */
async function alreadyTold(row: Row): Promise<Set<string>> {
  const siblings = await prisma.stairEvent.findMany({
    where: { day: row.day, symbol: row.symbol, direction: row.direction, id: { not: row.id } },
  });
  const told = new Set<string>();
  for (const sibling of siblings) {
    if (isFinal(sibling)) continue;
    for (const userId of Object.keys(sibling.messages as Record<string, string>)) told.add(userId);
  }
  return told;
}

/**
 * Crée ou réécrit le message de l'escalier chez chaque abonné. Un message n'est
 * CRÉÉ qu'à l'annonce (en formation, déclenché), pour remplacer celui qui a
 * disparu, ou parce que l'annonce n'a pas pu être remise et reste due ; la
 * suite ne fait que le réécrire. `complete` : false s'il reste un envoi à reprendre.
 */
async function deliver(row: Row): Promise<{ row: Row; complete: boolean }> {
  const m = memory();
  const view = viewOf(row);
  const base = stairMessage(view);
  const targets = await stairTargets();
  const held = await holdings([...targets.keys()], row.symbol);
  const messages = { ...(row.messages as Record<string, string>) };
  const announcing = row.stage === "FORMING" || row.stage === "TRIGGERED";
  let counts: Map<string, number> | null = null;
  let told: Set<string> | null = null;
  let changed = false;
  let complete = true;
  for (const [userId, webhook] of targets) {
    const text = [base, holdingsLine(row.symbol, view.direction, held.get(userId) ?? [])].filter(Boolean).join("\n");
    const known = messages[userId];
    if (known) {
      const edited = await patiently(() => editDiscordMessage(webhook, known, text), true);
      if (edited.ok) continue;
      if (edited.status !== 404) {
        complete = false;
        continue;
      }
      // Message supprimé, ou salon changé depuis : on repart d'un message neuf
      delete messages[userId];
      changed = true;
    } else if (!m.owed.get(row.id)?.has(userId)) {
      if (!announcing) continue;
      told ??= await alreadyTold(row);
      if (told.has(userId)) continue;
      counts ??= await sentCounts(row.day);
      if ((counts.get(userId) ?? 0) >= MAX_NEW_MESSAGES_PER_DAY) continue;
    }
    const posted = await patiently(() => postDiscordMessage(webhook, text), false);
    if (posted.ok) {
      m.owed.get(row.id)?.delete(userId);
      if (posted.messageId) {
        messages[userId] = posted.messageId;
        changed = true;
      }
    } else {
      // L'annonce reste due et sera reprise, issue inconnue comprise : pendant que le
      // radar se tait, un doublon vaut mieux qu'une annonce perdue.
      if (!m.owed.has(row.id)) m.owed.set(row.id, new Set());
      m.owed.get(row.id)!.add(userId);
      complete = false;
    }
  }
  const next = changed ? await prisma.stairEvent.update({ where: { id: row.id }, data: { messages } }) : row;
  return { row: next, complete };
}

/** Envoi, et mise en attente de reprise s'il n'a pas abouti partout. */
async function send(row: Row): Promise<Row> {
  const m = memory();
  const result = await deliver(row);
  if (result.complete) m.dirty.delete(row.id);
  else if (!m.dirty.has(row.id)) m.dirty.set(row.id, 0);
  return result.row;
}

/**
 * Inscription du franchissement au laboratoire (mesure commune : entrée à la
 * bougie suivante, comme toute cassure). Lancée dès qu'il est écrit, sans
 * retarder l'annonce ni dépendre d'elle ; un second essai en cas d'échec.
 */
function registerCrossing(e: StairEvent, formed: boolean, detectedAt: number): Promise<void> {
  const once = async () =>
    registerSignal(
      {
        source: "OPPORTUNITY",
        signalId: e.id,
        symbol: e.symbol,
        strategyKey: e.kind === "OPENING" ? "escalier_ouverture" : "escalier_veille",
        strategyVersion: VERSION,
        detectedAt,
        direction: e.direction,
        entry: { kind: "next_open" },
        costBps: DEFAULT_COST_BPS,
        context: { level: e.level, tickAt: e.at, formed },
      },
      await spyDailyBars().catch(() => null),
      { horizons: ["15m", "1h"] }
    );
  return once()
    .catch(() => sleep(2_000).then(once))
    .then(
      () => undefined,
      () => console.error("[escalier] inscription au laboratoire impossible", e.id)
    );
}

async function handle(e: StairEvent): Promise<void> {
  const persisted = await retried(() => persist(e));
  if (!persisted) return;
  let row = persisted;
  const now = Date.now();
  const lab = e.stage === "TRIGGERED" ? registerCrossing(e, row.formingAt !== null, now) : null;
  try {
    const announced = Object.keys(row.messages as Record<string, string>).length > 0;
    // Déjà annoncé : le nouvel état part tout de suite, la prime suit
    if (announced) row = await send(row);
    if (e.stage === "CLOSED") return;

    const stage = e.check ? `${e.stage}:${e.check}` : e.stage;
    const current = row.contract as unknown as ContractRow | null;
    const quoted = await within(quoteContract(e.symbol, e.direction, current, stage, now), QUOTE_WAIT_MS, {
      contract: current,
      bid: null,
    });
    const data: Prisma.StairEventUpdateInput = {};
    if (quoted.contract && quoted.contract !== current) data.contract = quoted.contract as unknown as Prisma.InputJsonValue;
    if (e.check !== undefined && quoted.bid !== null) {
      const checks = (row.checks as unknown as CheckRow[]).map((c) =>
        c.rank === e.check ? { ...c, optionBid: quoted.bid } : c
      );
      data.checks = checks as unknown as Prisma.InputJsonValue;
    }
    const requoted = Object.keys(data).length > 0;
    if (requoted) row = await prisma.stairEvent.update({ where: { id: row.id }, data });
    if (!announced || requoted) row = await send(row);
  } finally {
    await lab;
  }
}

/** Les traitements d'un même escalier se font dans l'ordre, l'un après l'autre. */
function enqueue(id: string, job: () => Promise<unknown>): void {
  const m = memory();
  const next = (m.queues.get(id) ?? Promise.resolve())
    .then(job)
    .then(() => undefined)
    .catch((err) => console.error("[escalier]", id, err));
  m.queues.set(id, next);
  if (m.queues.size > 500) m.queues.clear();
}

/**
 * Reprise après redémarrage. Ce qui était en cours n'a pas été observé pendant
 * l'arrêt : chaque escalier sans verdict est clos « sans suite », son message
 * réécrit, et ceux du jour ne seront ni réarmés ni rejoués.
 */
async function resume(now: number): Promise<void> {
  const open = await prisma.stairEvent.findMany({
    where: { stage: { in: ["FORMING", "TRIGGERED", "HELD"] }, held: null },
  });
  for (const row of open) {
    const closed = await prisma.stairEvent.update({
      where: { id: row.id },
      data: { stage: "CLOSED", closedReason: "interrupted" },
    });
    enqueue(closed.id, () => send(closed));
  }
  const today = await prisma.stairEvent.findMany({ where: { day: nyDay(now) }, select: { id: true } });
  memory().machine.block(today.map((r) => r.id));
}

function ready(now: number): boolean {
  const m = memory();
  if (m.ready) return true;
  if (!m.resuming && now >= m.resumeRetryAt) {
    m.resuming = resume(now)
      .then(
        () => {
          m.ready = true;
        },
        (err) => {
          m.resumeRetryAt = now + RETRY_MS;
          console.error("[escalier] reprise impossible, nouvel essai dans 30 s", err);
        }
      )
      .finally(() => {
        m.resuming = null;
      });
  }
  return false;
}

/** Passage d'horloge : constats échus, arrêts sans verdict, envois à reprendre. */
export function stairsTick(now: number): void {
  const m = memory();
  for (const e of m.machine.flush(now)) enqueue(e.id, () => handle(e));
  for (const [id, tries] of m.dirty) {
    // Une reprise à la fois : pendant une panne, la file ne grossit pas
    if (m.busy.has(id)) continue;
    if (tries >= MAX_REDELIVERIES) {
      m.dirty.delete(id);
      m.owed.delete(id);
      console.warn("[escalier] message Discord non remis, abandon", id);
      continue;
    }
    m.dirty.set(id, tries + 1);
    m.busy.add(id);
    enqueue(id, async () => {
      try {
        const row = await prisma.stairEvent.findUnique({ where: { id } });
        if (row) await send(row);
      } finally {
        m.busy.delete(id);
      }
    });
  }
}

function startTimer(): void {
  const m = memory();
  if (m.timer) return;
  m.timer = setInterval(() => stairsTick(Date.now()), FLUSH_MS);
  m.timer.unref?.();
}

/** Fin des traitements en cours (essais) : toutes les marches reçues sont écrites et envoyées. */
export async function stairsSettled(): Promise<void> {
  const m = memory();
  await m.resuming;
  await Promise.all([...m.loading]);
  await Promise.all([...m.queues.values()]);
}

/** Appelé par le moteur pour chaque transaction reçue en direct, avant l'ouverture comprise. */
export function observeStair(q: Quote): void {
  if (!stairsEnabled() || !UNIVERSE.has(q.symbol)) return;
  const now = Date.now();
  const prepared = ready(now);
  const minute = nyMinute(now);
  if (minute >= PREVIOUS_FROM_MINUTE && minute < sessionCloseMinute(nyDay(now))) {
    loadPreviousDay(q.symbol, nyDay(now), now);
  }
  if (!prepared || !usable(q, now)) return;
  startTimer();
  for (const e of memory().machine.observe({ symbol: q.symbol, price: q.last, ts: q.ts })) {
    enqueue(e.id, () => handle(e));
  }
}
