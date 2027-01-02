/**
 * Spécialistes par titre — lectures et écritures (serveur).
 *
 * Quatre gestes, tous idempotents et sûrs à deux processus :
 *  - `collectNews` / `collectEarnings` : la mémoire par action. Le lecteur
 *    relit `radar_scans` sans rien demander au Radar — s'il s'arrête, le Radar
 *    ne le sait pas ;
 *  - `intake` : les nouveaux signaux du Radar deviennent des événements admis
 *    (dossier figé + une tâche par auteur, écrits ensemble) ou écartés (motif) ;
 *  - `claimTask` : un lanceur réserve UNE tâche de sa file — tâche, tentative,
 *    bail et budget dans une même transaction courte, le modèle tourne ensuite
 *    hors transaction ;
 *  - `depositAnswer` / `depositFailure` : seule la réponse de la tentative en
 *    cours, avant la fin du bail, est acceptée.
 * Les décisions sont dans les fichiers purs voisins.
 */

import { randomUUID } from "node:crypto";
import { Prisma } from "@/generated/prisma";
import { prisma } from "@/lib/db/client";
import type { IdeaProvider } from "@/lib/ideas/providers";
import { classifyFailure, FAILURE_LABELS } from "@/lib/ideas/status";
import { getNextEarnings, type EarningsInfo } from "@/lib/marketdata/earnings";
import { loadIntradayBars } from "@/lib/marketdata/intraday-store";
import { nyDay } from "@/lib/marketdata/ny-time";
import { EXECUTION_VERSION } from "@/lib/outcomes/types";
import { strategyVersion, symbols as RADAR_SYMBOLS } from "@/lib/radar/patterns";
import { admit, EXCLUSION_LABELS, type Exclusion } from "./admission";
import { ANSWER_JSON_SCHEMA, checkAnswer, REFUSAL_LABELS, WITHHELD_LABELS } from "./answer";
import { buildDossier, citableIds, dossierHash, knownNumbers, renderBrief, type Dossier } from "./dossier";
import { earningsFact, newsFact, parseRead, planRevisions, type FactDraft } from "./facts";
import { specialistPrompt, type SpecialistPrompt } from "./prompt";
import { PROMPT_VERSION, PROTOCOL, PROTOCOL_VERSION } from "./protocol";
import {
  budgetPeriods,
  DEPOSIT_REFUSALS,
  depositVerdict,
  leaseFor,
  serviceOrder,
  suspension,
  type TaskState,
} from "./queue";
import type { SimulatedCall } from "./simulator";

const DAY_MS = 86_400_000;
/** Une date de résultats qui n'a pas pu être lue n'est pas redemandée avant ce délai */
const EARNINGS_RETRY_MS = 30 * 60_000;
const RADAR_STRATEGY = Number(strategyVersion.slice(1));

export interface RunningCall {
  task: string;
  attempt: string;
  provider: IdeaProvider;
  dueAt: number;
  call: SimulatedCall;
}

/** Mémoire du processus (invariant 8) : rien ici n'est nécessaire à la justesse, tout se relit en base. */
interface Memory {
  /** Dernier relevé du Radar déjà lu, par titre */
  scans: Map<string, number>;
  earnings: Map<string, { day: string; at: number; ok: boolean }>;
  earningsRunning: boolean;
  /** Appels du faux modèle en cours (mode simulation) */
  simulated: Map<string, RunningCall>;
  timer: ReturnType<typeof setTimeout> | null;
  /** Dernier signe de vie enregistré du lanceur, par auteur */
  contacts: Map<string, number>;
  lastBeatAt: number;
  lastPurgeDay: string | null;
}

const globalRef = globalThis as unknown as { __alertDeskSpecialists?: Memory };

export function memory(): Memory {
  return (globalRef.__alertDeskSpecialists ??= {
    scans: new Map(),
    earnings: new Map(),
    earningsRunning: false,
    simulated: new Map(),
    timer: null,
    contacts: new Map(),
    lastBeatAt: 0,
    lastPurgeDay: null,
  });
}

// ── Mémoire par action ───────────────────────────────────────

async function storeFacts(drafts: readonly FactDraft[], firstSeenAt: number, now: number): Promise<number> {
  if (!drafts.length) return 0;
  const { symbol, kind } = drafts[0];
  const known = await prisma.specialistFact.findMany({
    where: { symbol, kind, refKey: { in: drafts.map((d) => d.refKey) } },
    select: { refKey: true, revision: true, contentHash: true },
  });
  const rows = planRevisions(known, drafts);
  if (!rows.length) return 0;
  // Deux lecteurs qui calculent la même révision : la contrainte unique n'en garde qu'une
  const result = await prisma.specialistFact.createMany({
    data: rows.map((r) => ({
      symbol: r.symbol,
      kind: r.kind,
      source: r.source,
      refKey: r.refKey,
      revision: r.revision,
      publishedAt: r.publishedAt === null ? null : new Date(r.publishedAt),
      firstSeenAt: new Date(firstSeenAt),
      ingestedAt: new Date(now),
      contentHash: r.contentHash,
      excerpt: r.excerpt,
      url: r.url,
    })),
    skipDuplicates: true,
  });
  return result.count;
}

type ScanRow = { symbol: string; updated: Date; news: unknown; news_ok: unknown; observed: unknown };

/**
 * Lit les relevés d'actualités que le Radar vient d'écrire. Le premier instant
 * où un titre a été VU est l'heure du relevé qui le portait ; un relevé manqué
 * (lecteur arrêté) ne se rattrape pas, et l'article n'est alors daté que du
 * relevé suivant — jamais plus tôt qu'il n'a réellement été vu.
 */
export async function collectNews(now = Date.now()): Promise<{ reads: number; facts: number }> {
  const seen = memory().scans;
  const heads = await prisma.radarScan.findMany({ select: { symbol: true, updated: true } });
  const changed = heads.filter((h) => seen.get(h.symbol) !== h.updated.getTime()).map((h) => h.symbol);
  if (!changed.length) return { reads: 0, facts: 0 };
  // Seules les actualités sont extraites : le reste du relevé (bougies, statistiques) est lourd
  const rows = await prisma.$queryRaw<ScanRow[]>`
    SELECT symbol, updated, payload->'news' AS news, payload->'newsOk' AS news_ok,
           payload->'newsObservedAt' AS observed
    FROM app.radar_scans WHERE symbol = ANY(${changed})`;
  let reads = 0;
  let facts = 0;
  for (const row of rows) {
    try {
      const read = parseRead({
        updated: row.updated,
        news: row.news,
        newsOk: row.news_ok,
        newsObservedAt: row.observed,
      });
      const drafts = read.articles
        .flatMap((article) => newsFact(row.symbol, article) ?? [])
        // Un article daté après son propre relevé n'est pas datable
        .filter((d) => d.publishedAt !== null && d.publishedAt <= read.observedAt);
      const logged = await prisma.specialistRead.createMany({
        data: [
          {
            symbol: row.symbol,
            kind: "NEWS",
            observedAt: new Date(read.observedAt),
            ok: read.ok,
            items: drafts.length,
            ingestedAt: new Date(now),
          },
        ],
        skipDuplicates: true,
      });
      reads += logged.count;
      facts += await storeFacts(drafts, read.observedAt, now);
      seen.set(row.symbol, row.updated.getTime());
    } catch (e) {
      console.warn("[specialistes] relevé illisible", row.symbol, e instanceof Error ? e.message : e);
    }
  }
  return { reads, facts };
}

/**
 * Prochaine date de résultats de chaque titre, une fois par jour de bourse,
 * par le calendrier déjà en service (son cache, son propre débit). Une source
 * muette laisse un relevé en échec : le dossier dira « date inconnue ».
 */
export async function collectEarnings(
  now = Date.now(),
  fetchEarnings: (symbol: string) => Promise<EarningsInfo> = getNextEarnings
): Promise<number> {
  const state = memory();
  if (state.earningsRunning) return 0;
  state.earningsRunning = true;
  const today = nyDay(now);
  // Le calendrier a son propre débit : les derniers titres sont lus bien après le premier. Chaque
  // relevé porte l'heure où SA réponse est arrivée — sinon une date obtenue après un signal
  // passerait pour connue avant lui.
  let written = 0;
  try {
    for (const symbol of RADAR_SYMBOLS) {
      const last = state.earnings.get(symbol);
      if (last && last.day === today && (last.ok || now - last.at < EARNINGS_RETRY_MS)) continue;
      if (!last) {
        // Après un redémarrage : ne pas redemander ce qui a déjà été lu aujourd'hui
        const stored = await prisma.specialistRead.findFirst({
          where: { symbol, kind: "EARNINGS", ok: true },
          orderBy: { observedAt: "desc" },
          select: { observedAt: true },
        });
        if (stored && nyDay(stored.observedAt.getTime()) === today) {
          state.earnings.set(symbol, { day: today, at: stored.observedAt.getTime(), ok: true });
          continue;
        }
      }
      try {
        const info = await fetchEarnings(symbol);
        // L'heure où la réponse est arrivée, pas celle du début du passage
        const seenAt = Date.now();
        const draft = earningsFact(symbol, info);
        await prisma.specialistRead.createMany({
          data: [
            {
              symbol,
              kind: "EARNINGS",
              observedAt: new Date(seenAt),
              ok: draft !== null,
              items: draft ? 1 : 0,
              ingestedAt: new Date(seenAt),
            },
          ],
          skipDuplicates: true,
        });
        if (draft) written += await storeFacts([draft], seenAt, seenAt);
        state.earnings.set(symbol, { day: today, at: seenAt, ok: draft !== null });
      } catch (e) {
        state.earnings.set(symbol, { day: today, at: now, ok: false });
        console.warn("[specialistes] résultats illisibles", symbol, e instanceof Error ? e.message : e);
      }
    }
  } finally {
    state.earningsRunning = false;
  }
  return written;
}

/** Retire les titres de presse et les relevés de plus de 30 jours. Les dossiers figés gardent leur copie. */
export async function purgeMemory(now = Date.now()): Promise<{ facts: number; reads: number }> {
  const cutoff = new Date(now - PROTOCOL.retentionDays * DAY_MS);
  // Les événements SIMULÉS ne servent qu'à éprouver le circuit : gardés 30 jours. Les réels restent.
  await prisma.specialistEvent.deleteMany({ where: { mode: "SIMULATED", createdAt: { lt: cutoff } } });
  const [facts, reads] = await Promise.all([
    prisma.specialistFact.deleteMany({ where: { kind: "NEWS", firstSeenAt: { lt: cutoff } } }),
    prisma.specialistRead.deleteMany({ where: { observedAt: { lt: cutoff } } }),
  ]);
  return { facts: facts.count, reads: reads.count };
}

// ── Des signaux du Radar aux événements ──────────────────────

export interface ProviderAvailability {
  provider: IdeaProvider;
  suspended: boolean;
  reason: string | null;
  /** Reste-t-il un appel aujourd'hui et ce mois-ci ? */
  budget: boolean;
  usedToday: number;
  usedThisMonth: number;
}

/** Ce que chaque auteur peut encore faire en appels réels : suspension du jour et budget. */
export async function providerAvailability(
  providers: readonly IdeaProvider[],
  now: number
): Promise<ProviderAvailability[]> {
  const { day, month } = budgetPeriods(now);
  const [failures, budgets] = await Promise.all([
    prisma.specialistTask.findMany({
      where: { simulated: false, state: "FAILED", receivedAt: { gte: new Date(now - 2 * DAY_MS) } },
      select: { provider: true, failure: true, receivedAt: true },
    }),
    prisma.specialistBudget.findMany({ where: { simulated: false, period: { in: [day, month] } } }),
  ]);
  return providers.map((provider) => {
    const state = suspension(
      failures
        .filter((f) => f.provider === provider && f.receivedAt)
        .map((f) => ({ kind: f.failure, at: f.receivedAt!.getTime() })),
      now
    );
    const used = (period: string) =>
      budgets.find((b) => b.provider === provider && b.period === period)?.calls ?? 0;
    return {
      provider,
      suspended: state.suspended,
      reason: state.reason,
      budget: used(day) < PROTOCOL.callsPerProviderPerDay && used(month) < PROTOCOL.callsPerProviderPerMonth,
      usedToday: used(day),
      usedThisMonth: used(month),
    };
  });
}

export interface IntakeSummary {
  admitted: number;
  excluded: number;
  /** Signaux trop récents : leur issue n'est pas encore inscrite au laboratoire */
  deferred: number;
}

type RadarRow = { id: string; symbol: string; detected: Date; payload: Prisma.JsonValue };

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

async function processSignal(
  signal: RadarRow,
  now: number,
  mode: "simulate" | "live",
  providers: readonly IdeaProvider[]
): Promise<keyof IntakeSummary | "skipped"> {
  const detectedAt = signal.detected.getTime();
  const live = mode === "live";
  const day = nyDay(detectedAt);
  const [prior, taken, availability, reference] = await Promise.all([
    prisma.radarSignal.findMany({
      where: {
        symbol: signal.symbol,
        id: { not: signal.id },
        detected: { gte: new Date(detectedAt - PROTOCOL.sameSymbolGapMs), lt: signal.detected },
      },
      select: { detected: true },
    }),
    live
      ? prisma.specialistEvent.findMany({
          where: { day, mode: "LIVE", status: "ADMITTED", protocolVersion: PROTOCOL_VERSION },
          select: { tier: true },
        })
      : [],
    live ? providerAvailability(providers, now) : [],
    prisma.signalOutcome.findFirst({
      where: {
        source: "RADAR",
        origin: "LIVE",
        signalId: signal.id,
        horizon: PROTOCOL.horizon,
        strategyVersion: RADAR_STRATEGY,
        executionVersion: EXECUTION_VERSION,
      },
      select: { regime: true, context: true },
    }),
  ]);
  // Le Radar a réécrit le relevé de presse de ce titre depuis la dernière lecture de la mémoire :
  // le dossier attend le passage suivant, sinon il manquerait des articles vus avant la détection.
  const head = await prisma.radarScan.findUnique({ where: { symbol: signal.symbol }, select: { updated: true } });
  if (head && head.updated <= signal.detected && memory().scans.get(signal.symbol) !== head.updated.getTime()) {
    return "deferred";
  }
  const admission = admit(
    { signalId: signal.id, symbol: signal.symbol, detectedAt, payload: signal.payload },
    {
      now,
      mode,
      priorDetections: prior.map((p) => p.detected.getTime()),
      takenTiers: new Set(taken.flatMap((t) => (t.tier === null ? [] : [t.tier]))),
      availableProviders: availability.filter((a) => !a.suspended && a.budget).length,
    }
  );
  const { timing } = admission;
  const base = {
    signalId: signal.id,
    protocolVersion: PROTOCOL_VERSION,
    mode: live ? "LIVE" : "SIMULATED",
    symbol: signal.symbol,
    direction: admission.signal?.direction ?? 0,
    day: timing.day,
    tier: timing.tier,
    detectedAt: signal.detected,
    entryAt: new Date(timing.entryAt),
    deadlineAt: new Date(timing.deadlineAt),
    strategyVersion: RADAR_STRATEGY,
    executionVersion: EXECUTION_VERSION,
    promptVersion: PROMPT_VERSION,
    createdAt: new Date(now),
  };
  const exclude = async (exclusion: Exclusion, detail?: string): Promise<"excluded" | "skipped"> => {
    try {
      await prisma.specialistEvent.create({
        data: { ...base, status: "EXCLUDED", exclusion, detail: detail ?? EXCLUSION_LABELS[exclusion] },
      });
      return "excluded";
    } catch (e) {
      if (isUnique(e)) return "skipped";
      throw e;
    }
  };
  if (!admission.admitted) {
    // Arrivé trop tard parce que l'issue du Radar ne s'est jamais inscrite : c'est elle qui manquait
    if (admission.reason === "trop_tard" && admission.signal && !reference && timing.tier !== null) {
      return exclude("donnee_manquante", "issue Radar non inscrite au laboratoire");
    }
    return exclude(admission.reason);
  }

  // L'avis se mesure contre l'issue Radar à 1 h de ce signal : sans elle, rien à comparer
  if (!reference) {
    // Le Radar inscrit son issue juste après le signal, mais le premier signal du jour attend une
    // lecture Yahoo des bougies du SPY : on l'attend tant qu'un avis peut encore arriver à temps.
    if (now < timing.deadlineAt - PROTOCOL.minLeadMs) return "deferred";
    return exclude("donnee_manquante", "issue Radar non inscrite au laboratoire");
  }

  const [bars, facts, reads, photo] = await Promise.all([
    loadIntradayBars(signal.symbol, "5m", detectedAt - 6 * DAY_MS, detectedAt),
    prisma.specialistFact.findMany({
      where: {
        symbol: signal.symbol,
        firstSeenAt: { lte: signal.detected },
        OR: [
          { kind: "EARNINGS" },
          { kind: "NEWS", publishedAt: { gte: new Date(detectedAt - PROTOCOL.news.windowMs) } },
        ],
      },
    }),
    // Dernier relevé de presse quel qu'il soit, dernier relevé RÉUSSI du calendrier des résultats
    Promise.all(
      [{ kind: "NEWS" }, { kind: "EARNINGS", ok: true }].map((which) =>
        prisma.specialistRead.findFirst({
          where: { symbol: signal.symbol, ...which, observedAt: { lte: signal.detected } },
          orderBy: { observedAt: "desc" },
        })
      )
    ),
    prisma.optionsSnapshot.findFirst({
      where: { symbol: signal.symbol, dataDate: { lt: day }, capturedAt: { lte: signal.detected } },
      orderBy: { dataDate: "desc" },
    }),
  ]);
  const text = (value: { toString(): string } | null) => (value === null ? null : value.toString());
  const built = buildDossier({
    symbol: signal.symbol,
    detectedAt,
    entryAt: timing.entryAt,
    signal: admission.signal,
    regime: reference.regime,
    labels: reference.context as { agreeingMinutes?: unknown; relative30mPct?: unknown } | null,
    bars,
    facts: facts.map((f) => ({
      id: f.id,
      kind: f.kind,
      source: f.source,
      refKey: f.refKey,
      revision: f.revision,
      publishedAt: f.publishedAt?.getTime() ?? null,
      firstSeenAt: f.firstSeenAt.getTime(),
      excerpt: f.excerpt,
    })),
    reads: reads.flatMap((r) => (r ? [{ kind: r.kind, observedAt: r.observedAt.getTime(), ok: r.ok }] : [])),
    options: photo && {
      dataDate: photo.dataDate,
      capturedAt: photo.capturedAt.getTime(),
      atmIv: text(photo.atmIv),
      putCallOi: text(photo.putCallOi),
      putCallVol: text(photo.putCallVol),
      callWall: text(photo.callWall),
      putWall: text(photo.putWall),
      maxPain: text(photo.maxPain),
    },
  });
  if (!built.ok) return exclude("donnee_manquante", built.missing);

  const { dossier } = built;
  const tasks = providers.map((provider) => {
    const a = availability.find((x) => x.provider === provider);
    const state: TaskState = a?.suspended ? "UNAVAILABLE" : a && !a.budget ? "BUDGET" : "QUEUED";
    return {
      provider,
      symbol: signal.symbol,
      simulated: !live,
      state,
      detail: a?.suspended ? `auteur suspendu : ${a.reason}` : null,
      detectedAt: signal.detected,
      deadlineAt: new Date(timing.deadlineAt),
      queuedAt: new Date(now),
      promptVersion: PROMPT_VERSION,
    };
  });
  try {
    // Le dossier et les deux tâches naissent ensemble : aucun auteur n'est servi avant l'autre
    await prisma.specialistEvent.create({
      data: {
        ...base,
        status: "ADMITTED",
        slotKey: live ? `${timing.day}#${timing.tier}` : null,
        dossier: dossier as unknown as Prisma.InputJsonValue,
        dossierHash: dossierHash(dossier),
        brief: renderBrief(dossier),
        tasks: { create: tasks },
      },
    });
    return "admitted";
  } catch (e) {
    if (!isUnique(e)) throw e;
    // Soit un autre lecteur a déjà traité ce signal, soit la place du tiers vient d'être prise
    const done = await prisma.specialistEvent.findUnique({
      where: { signalId_protocolVersion: { signalId: signal.id, protocolVersion: PROTOCOL_VERSION } },
      select: { id: true },
    });
    return done ? "skipped" : exclude("quota_seance");
  }
}

/**
 * Prend en charge les signaux du Radar des dix dernières minutes qui n'ont pas
 * encore d'événement. En réel ils sont traités un par un, dans l'ordre de
 * détection (le premier de chaque tiers gagne) ; en simulation trois dossiers
 * se préparent de front.
 */
export async function intake(
  now: number,
  mode: "simulate" | "live",
  providers: readonly IdeaProvider[]
): Promise<IntakeSummary> {
  const summary: IntakeSummary = { admitted: 0, excluded: 0, deferred: 0 };
  const signals = await prisma.radarSignal.findMany({
    where: { detected: { gte: new Date(now - PROTOCOL.lookbackMs), lte: new Date(now) } },
    orderBy: [{ detected: "asc" }, { id: "asc" }],
    select: { id: true, symbol: true, detected: true, payload: true },
  });
  if (!signals.length) return summary;
  const known = await prisma.specialistEvent.findMany({
    where: { protocolVersion: PROTOCOL_VERSION, signalId: { in: signals.map((s) => s.id) } },
    select: { signalId: true },
  });
  const done = new Set(known.map((e) => e.signalId));
  const fresh = signals.filter((s) => !done.has(s.id));
  const width = mode === "live" ? 1 : 3;
  for (let i = 0; i < fresh.length; i += width) {
    const results = await Promise.all(
      fresh.slice(i, i + width).map((signal) =>
        processSignal(signal, now, mode, providers).catch((e) => {
          console.warn("[specialistes] signal non pris en charge", signal.id, e instanceof Error ? e.message : e);
          return "skipped" as const;
        })
      )
    );
    for (const result of results) if (result !== "skipped") summary[result]++;
    // En réel l'ordre de détection décide de la place du tiers : un signal qui
    // attend encore son issue ne se fait pas doubler par le suivant.
    if (mode === "live" && results.includes("deferred")) break;
  }
  return summary;
}

// ── Files : réservation, dépôt, balayage ─────────────────────

export type ClaimResult =
  | {
      status: "claimed";
      task: string;
      attempt: string;
      symbol: string;
      promptVersion: number;
      prompt: SpecialistPrompt;
      schema: typeof ANSWER_JSON_SCHEMA;
      /** Durée accordée à l'appel */
      timeoutMs: number;
      deadlineAt: string;
    }
  | { status: "idle" | "busy" | "suspended"; detail: string };

const NO_LIMIT = 2_147_483_647;

/** +1 sur un compteur de budget s'il reste de la place ; rend false sinon. */
async function reserve(
  tx: Prisma.TransactionClient,
  provider: string,
  period: string,
  simulated: boolean,
  limit: number
): Promise<boolean> {
  const changed = await tx.$executeRaw`
    INSERT INTO app.specialist_budget (provider, period, simulated, calls)
    VALUES (${provider}, ${period}, ${simulated}, 1)
    ON CONFLICT (provider, period, simulated) DO UPDATE SET calls = specialist_budget.calls + 1
    WHERE specialist_budget.calls < ${limit}`;
  return changed > 0;
}

/**
 * Réserve pour cet auteur la tâche la plus urgente de SA file. Un verrou par
 * auteur (le temps de la transaction) garantit le nombre de places : deux
 * lanceurs qui demandent en même temps n'obtiennent jamais la même tâche, ni
 * une place de trop, ni deux débits du budget.
 */
export async function claimTask(
  provider: IdeaProvider,
  now: number,
  options: { simulated: boolean; slots: number }
): Promise<ClaimResult> {
  const { simulated, slots } = options;
  if (!simulated) {
    const [state] = await providerAvailability([provider], now);
    if (state.suspended) return { status: "suspended", detail: `auteur suspendu : ${state.reason}` };
  }
  const { day, month } = budgetPeriods(now);
  const claimed = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"specialists:" + provider}))`;
    const running = await tx.specialistTask.count({
      where: { provider, simulated, state: "RUNNING", leaseUntil: { gte: new Date(now) } },
    });
    if (running >= slots) return "busy" as const;
    const queued = await tx.specialistTask.findMany({
      where: { provider, simulated, state: "QUEUED" },
      select: { id: true, deadlineAt: true, detectedAt: true },
    });
    const ordered = serviceOrder(
      queued.map((q) => ({ id: q.id, deadlineAt: q.deadlineAt.getTime(), detectedAt: q.detectedAt.getTime() }))
    );
    for (const next of ordered) {
      const lease = leaseFor(now, next.deadlineAt);
      if (!lease) {
        await tx.specialistTask.updateMany({
          where: { id: next.id, state: "QUEUED" },
          data: { state: "EXPIRED", detail: "aucune place libre avant l'heure limite" },
        });
        continue;
      }
      // La tâche d'abord, et seulement si elle est toujours en file : le balayage a pu la clore entre-temps
      const attempt = randomUUID();
      const taken = await tx.specialistTask.updateMany({
        where: { id: next.id, state: "QUEUED" },
        data: { state: "RUNNING", attempt, leasedAt: new Date(now), leaseUntil: new Date(lease.leaseUntil) },
      });
      if (taken.count !== 1) continue;
      const overBudget = (detail: string) =>
        tx.specialistTask.update({
          where: { id: next.id },
          data: { state: "BUDGET", detail, attempt: null, leasedAt: null, leaseUntil: null },
        });
      if (!(await reserve(tx, provider, month, simulated, simulated ? NO_LIMIT : PROTOCOL.callsPerProviderPerMonth))) {
        await overBudget("plafond mensuel d'appels atteint");
        continue;
      }
      if (!(await reserve(tx, provider, day, simulated, simulated ? NO_LIMIT : PROTOCOL.callsPerProviderPerDay))) {
        // Le jour est plein : la réservation du mois, prise à l'instant, est rendue dans la même transaction
        await tx.specialistBudget.update({
          where: { provider_period_simulated: { provider, period: month, simulated } },
          data: { calls: { decrement: 1 } },
        });
        await overBudget("plafond quotidien d'appels atteint");
        continue;
      }
      return { id: next.id, attempt, timeoutMs: lease.timeoutMs, deadlineAt: next.deadlineAt };
    }
    return "idle" as const;
  });
  if (claimed === "busy") return { status: "busy", detail: "toutes les places de cet auteur sont prises" };
  if (claimed === "idle") return { status: "idle", detail: "aucune tâche en file" };
  const task = await prisma.specialistTask.findUniqueOrThrow({
    where: { id: claimed.id },
    select: { symbol: true, promptVersion: true, event: { select: { brief: true } } },
  });
  return {
    status: "claimed",
    task: claimed.id,
    attempt: claimed.attempt,
    symbol: task.symbol,
    promptVersion: task.promptVersion,
    prompt: specialistPrompt(task.event.brief ?? ""),
    schema: ANSWER_JSON_SCHEMA,
    timeoutMs: claimed.timeoutMs,
    deadlineAt: new Date(claimed.deadlineAt).toISOString(),
  };
}

export interface Deposit {
  task: string;
  attempt: string;
  provider: string;
  promptVersion: number;
  model: string;
}

export type DepositResult =
  | { status: "answered" | "late" | "refused" | "failed"; detail: string }
  | { status: "rejected"; detail: string };

async function leasedTask(deposit: Deposit, now: number) {
  const task = await prisma.specialistTask.findUnique({
    where: { id: deposit.task },
    include: { event: { select: { dossier: true } } },
  });
  const verdict = depositVerdict(
    task && {
      provider: task.provider,
      state: task.state as TaskState,
      attempt: task.attempt,
      leaseUntil: task.leaseUntil?.getTime() ?? null,
      deadlineAt: task.deadlineAt.getTime(),
      promptVersion: task.promptVersion,
    },
    deposit,
    now
  );
  return { task, verdict };
}

/** Clôt la tâche si elle est toujours celle de cette tentative ; rend false si un autre dépôt est passé avant. */
async function settle(deposit: Deposit, data: Prisma.SpecialistTaskUpdateManyMutationInput): Promise<boolean> {
  const { count } = await prisma.specialistTask.updateMany({
    where: { id: deposit.task, state: "RUNNING", attempt: deposit.attempt },
    data,
  });
  return count === 1;
}

/**
 * Réponse d'un modèle rapportée par un lanceur. Recevable : contrôlée, puis
 * « à temps » si elle précède l'heure limite, « tardive » sinon (gardée avec
 * ses heures, hors mesure). Une réponse hors contrat clôt la tâche en refus.
 */
export async function depositAnswer(
  deposit: Deposit & { answer: unknown; inputTokens: number | null; outputTokens: number | null },
  now: number
): Promise<DepositResult> {
  const { task, verdict } = await leasedTask(deposit, now);
  if (!verdict.accept || !task) {
    return { status: "rejected", detail: DEPOSIT_REFUSALS[verdict.accept ? "inconnue" : verdict.refusal] };
  }
  const dossier = task.event.dossier as unknown as Dossier;
  const check = checkAnswer(deposit.answer, { ids: citableIds(dossier), ...knownNumbers(dossier) });
  const common = {
    receivedAt: new Date(now),
    model: deposit.model,
    inputTokens: deposit.inputTokens,
    outputTokens: deposit.outputTokens,
  };
  const duplicate: DepositResult = { status: "rejected", detail: DEPOSIT_REFUSALS.etat };
  if (!check.ok) {
    const detail = REFUSAL_LABELS[check.refusal];
    return (await settle(deposit, { ...common, state: "REFUSED", detail })) ? { status: "refused", detail } : duplicate;
  }
  const state: TaskState = verdict.onTime ? "ANSWERED" : "LATE";
  // Texte retiré sur soupçon (ordre, option, chiffre absent du dossier) : la décision reste comptée
  const notes = [
    verdict.onTime ? null : "avis validé après l'heure limite",
    check.withheld ? WITHHELD_LABELS[check.withheld] : null,
  ].filter(Boolean);
  const written = await settle(deposit, {
    ...common,
    state,
    detail: notes.length ? notes.join(" · ") : null,
    decision: check.opinion.decision,
    reason: check.opinion.reason,
    risk: check.opinion.risk,
    factRefs: check.opinion.facts,
  });
  if (!written) return duplicate;
  return verdict.onTime
    ? { status: "answered", detail: check.opinion.decision }
    : { status: "late", detail: "avis validé après l'heure limite" };
}

/** Échec d'un appel rapporté par un lanceur : tracé, classé, jamais relancé. */
export async function depositFailure(deposit: Deposit & { error: string }, now: number): Promise<DepositResult> {
  const { verdict } = await leasedTask(deposit, now);
  if (!verdict.accept) return { status: "rejected", detail: DEPOSIT_REFUSALS[verdict.refusal] };
  const kind = classifyFailure(deposit.error);
  const detail = FAILURE_LABELS[kind];
  const written = await settle(deposit, {
    state: "FAILED",
    detail,
    failure: kind,
    error: deposit.error.slice(0, 300),
    receivedAt: new Date(now),
    model: deposit.model,
  });
  return written ? { status: "failed", detail } : { status: "rejected", detail: DEPOSIT_REFUSALS.etat };
}

/**
 * Clôt ce qui ne peut plus aboutir : tâches jamais servies avant l'heure
 * limite, et tâches réservées restées sans réponse à la fin du bail — celles-ci
 * restent comptées au budget et ne sont pas relancées.
 */
export async function sweep(now: number): Promise<{ expired: number; lost: number }> {
  const [expired, lost] = await Promise.all([
    prisma.specialistTask.updateMany({
      where: { state: "QUEUED", deadlineAt: { lt: new Date(now + PROTOCOL.minLeadMs) } },
      data: { state: "EXPIRED", detail: "aucune place libre avant l'heure limite" },
    }),
    prisma.specialistTask.updateMany({
      where: { state: "RUNNING", leaseUntil: { lt: new Date(now) } },
      data: { state: "LOST", detail: "appel resté sans réponse : compté, jamais relancé" },
    }),
  ]);
  return { expired: expired.count, lost: lost.count };
}

/** Arrêt du pilote : plus aucune tâche ne reste ouverte, les réponses qui arriveraient encore sont refusées. */
export async function cancelOpenTasks(): Promise<number> {
  memory().simulated.clear();
  const { count } = await prisma.specialistTask.updateMany({
    where: { state: { in: ["QUEUED", "RUNNING"] } },
    data: { state: "CANCELLED", detail: "pilote coupé" },
  });
  return count;
}
