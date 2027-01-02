/**
 * Spécialistes par titre — lectures de l'écran privé et de la route
 * d'administration (serveur). Aucune écriture. Le bilan ne lit que les avis
 * des vrais auteurs ; la simulation n'apparaît que dans les files et les délais.
 */

import { prisma } from "@/lib/db/client";
import { IDEA_PROVIDERS, PROVIDER_LABELS, type IdeaProvider } from "@/lib/ideas/providers";
import { nyDay } from "@/lib/marketdata/ny-time";
import { symbols as RADAR_SYMBOLS } from "@/lib/radar/patterns";
import { EXCLUSION_LABELS, type Exclusion } from "./admission";
import type { Decision } from "./answer";
import {
  pilotLatencies,
  radarBaseline,
  type Baseline,
  type Latencies,
} from "./baseline";
import type { Dossier } from "./dossier";
import { MODE_LABELS, PROTOCOL, PROTOCOL_VERSION, switches, type PilotMode } from "./protocol";
import { budgetPeriods, effectiveState, STATE_LABELS, type TaskState } from "./queue";
import { buildReport, type PilotReport, type ReportRow } from "./report";
import { providerAvailability } from "./store";

const DAY_MS = 86_400_000;

export interface TaskView {
  provider: string;
  state: TaskState;
  label: string;
  detail: string | null;
  decision: Decision | null;
  reason: string | null;
  risk: string | null;
  facts: string[];
  model: string | null;
  simulated: boolean;
  /** Détection → réponse, en millisecondes */
  answeredAfterMs: number | null;
  /** Tâche en file → réservation */
  waitedMs: number | null;
}

export interface EventView {
  id: string;
  signalId: string;
  symbol: string;
  direction: number;
  mode: string;
  admitted: boolean;
  exclusion: string | null;
  tier: number | null;
  detectedAt: Date;
  deadlineAt: Date;
  entryAt: Date;
  dossierHash: string | null;
  tasks: TaskView[];
  /** Issue Radar à 1 h de ce signal : net en %, ou l'état de la mesure */
  radar: { status: string; netPct: number | null } | null;
}

export interface ProviderView {
  provider: IdeaProvider;
  label: string;
  enabled: boolean;
  suspended: boolean;
  reason: string | null;
  usedToday: number;
  usedThisMonth: number;
}

export interface CallCounts {
  provider: string;
  simulated: boolean;
  /** Tâches réservées par un lanceur : un appel a pu partir */
  reserved: number;
  /** Une réponse est revenue (avis à temps, tardif ou refusé) */
  returned: number;
  failed: number;
  /** Réservées, jamais revenues : comptées, consommation inconnue */
  lost: number;
  /** Réponses revenues sans décompte de jetons */
  unknownUsage: number;
  inputTokens: number;
  outputTokens: number;
}

export interface SymbolMemory {
  symbol: string;
  news: number;
  lastNewsRead: { at: Date; ok: boolean } | null;
  earnings: string | null;
  earningsReadAt: Date | null;
  /** Avis rendus à temps par les vrais auteurs sur ce titre */
  opinions: number;
}

export interface PilotView {
  at: Date;
  mode: PilotMode;
  modeLabel: string;
  runnerToken: boolean;
  protocolVersion: number;
  providers: ProviderView[];
  /** Jour de bourse affiché : aujourd'hui, ou la dernière séance vue par le pilote */
  day: string | null;
  /** Signaux de la séance affichée, pris en charge et écartés (la liste s'arrête à 80) */
  counts: { admitted: number; excluded: number };
  events: EventView[];
  exclusions: { label: string; count: number }[];
  calls: CallCounts[];
  latencies: { real: Latencies[]; simulated: Latencies[] };
  memory: SymbolMemory[];
  report: PilotReport;
  baseline: Baseline;
}

const isViewer = (email: string | null | undefined, viewers: readonly string[]) =>
  Boolean(email) && viewers.includes(email!.trim().toLowerCase());

/** L'écran du pilote n'est montré qu'aux adresses de `SPECIALISTS_VIEWERS` (aucune par défaut). */
export function canViewPilot(email: string | null | undefined): boolean {
  return isViewer(email, switches().viewers);
}

/** Pour la route de santé : interrupteurs, dernier passage du moteur, tâches des dernières 24 h par état. */
export async function specialistsHealth(now = Date.now()) {
  const sw = switches();
  const [beat, tasks] = await Promise.all([
    prisma.jobHeartbeat.findUnique({ where: { job: "specialists:worker" }, select: { lastCallAt: true } }),
    prisma.specialistTask.groupBy({
      by: ["provider", "simulated", "state"],
      _count: true,
      where: { queuedAt: { gte: new Date(now - DAY_MS) } },
    }),
  ]);
  return {
    mode: sw.mode,
    providers: sw.providers,
    runnerToken: sw.runner,
    lastWorkerPassAt: beat?.lastCallAt ?? null,
    tasks: tasks.map((t) => ({ provider: t.provider, simulated: t.simulated, state: t.state, count: t._count })),
  };
}

/** Issues Radar en direct à 1 h des signaux donnés. */
async function radarOutcomes(signalIds: readonly string[]) {
  const rows = signalIds.length
    ? await prisma.signalOutcome.findMany({
        where: { source: "RADAR", origin: "LIVE", horizon: PROTOCOL.horizon, signalId: { in: [...signalIds] } },
        select: { signalId: true, strategyVersion: true, executionVersion: true, status: true, netReturnPct: true },
      })
    : [];
  return (signalId: string, strategyVersion: number, executionVersion: number) =>
    rows.find(
      (r) =>
        r.signalId === signalId &&
        r.strategyVersion === strategyVersion &&
        r.executionVersion === executionVersion
    ) ?? null;
}

/** Lignes du bilan : une par avis attendu d'un vrai auteur sur un événement admis. */
export async function reportRows(): Promise<ReportRow[]> {
  const tasks = await prisma.specialistTask.findMany({
    where: { simulated: false, event: { mode: "LIVE", status: "ADMITTED", protocolVersion: PROTOCOL_VERSION } },
    include: {
      event: { select: { signalId: true, day: true, strategyVersion: true, executionVersion: true } },
    },
  });
  const outcome = await radarOutcomes(tasks.map((t) => t.event.signalId));
  const now = Date.now();
  return tasks.map((t) => {
    const o = outcome(t.event.signalId, t.event.strategyVersion, t.event.executionVersion);
    return {
      eventId: t.eventId,
      day: t.event.day,
      symbol: t.symbol,
      provider: t.provider,
      promptVersion: t.promptVersion,
      state: effectiveState(
        { state: t.state as TaskState, deadlineAt: t.deadlineAt.getTime(), leaseUntil: t.leaseUntil?.getTime() ?? null },
        now
      ),
      decision: (t.decision as Decision | null) ?? null,
      radarNetPct: o?.status === "RESOLVED" && o.netReturnPct !== null ? Number(o.netReturnPct) : null,
    };
  });
}

export async function getPilotReport(): Promise<PilotReport> {
  return buildReport(await reportRows());
}

/** Point de départ : ce que le Radar a tracé sur les 30 derniers jours. */
export async function getBaseline(now = Date.now()): Promise<Baseline> {
  const rows = await prisma.$queryRaw<{ symbol: string; detected: Date; end: unknown }[]>`
    SELECT symbol, detected, payload->'end' AS "end"
    FROM app.radar_signals WHERE detected >= ${new Date(now - 30 * DAY_MS)}`;
  return radarBaseline(
    rows.map((r) => ({
      symbol: r.symbol,
      detectedAt: r.detected.getTime(),
      end: typeof r.end === "number" && Number.isSafeInteger(r.end) ? r.end : null,
    }))
  );
}

/** Dossier figé d'un événement, tel qu'il a été remis aux auteurs. */
export async function getDossier(
  eventId: string
): Promise<{ dossier: Dossier; hash: string | null; brief: string | null } | null> {
  const event = await prisma.specialistEvent.findUnique({
    where: { id: eventId },
    select: { dossier: true, dossierHash: true, brief: true },
  });
  if (!event?.dossier) return null;
  return { dossier: event.dossier as unknown as Dossier, hash: event.dossierHash, brief: event.brief };
}

type ReadRow = { symbol: string; kind: string; observed_at: Date; ok: boolean };
type FactRow = { symbol: string; excerpt: string };

export async function getPilotView(now = Date.now()): Promise<PilotView> {
  const sw = switches();
  const lastEvent = await prisma.specialistEvent.findFirst({
    orderBy: { detectedAt: "desc" },
    select: { day: true },
  });
  const day = lastEvent?.day ?? null;
  const since = new Date(now - 31 * DAY_MS);
  const [events, dayCounts, availability, recent, newsCounts, reads, earnings, opinions, report, baseline] =
    await Promise.all([
      // Ni le dossier ni la consigne : l'écran ne les montre pas, et il se relit toutes les 10 s
      day
        ? prisma.specialistEvent.findMany({
            where: { day },
            orderBy: [{ detectedAt: "desc" }, { id: "asc" }],
            take: 80,
            select: {
              id: true, signalId: true, symbol: true, direction: true, mode: true, status: true,
              exclusion: true, detail: true, tier: true, detectedAt: true, deadlineAt: true,
              entryAt: true, dossierHash: true, strategyVersion: true, executionVersion: true,
              tasks: { orderBy: { provider: "asc" } },
            },
          })
        : [],
      // Comptes de la séance entière : la liste ci-dessus s'arrête à 80
      day
        ? prisma.specialistEvent.groupBy({ by: ["status", "exclusion", "detail"], where: { day }, _count: true })
        : [],
      providerAvailability(IDEA_PROVIDERS, now),
      prisma.specialistTask.findMany({
        where: { queuedAt: { gte: since } },
        select: {
          provider: true,
          simulated: true,
          state: true,
          detectedAt: true,
          queuedAt: true,
          leasedAt: true,
          receivedAt: true,
          inputTokens: true,
          outputTokens: true,
        },
      }),
      prisma.specialistFact.groupBy({ by: ["symbol"], where: { kind: "NEWS" }, _count: true }),
      prisma.$queryRaw<ReadRow[]>`
        SELECT DISTINCT ON (symbol, kind) symbol, kind, observed_at, ok
        FROM app.specialist_reads WHERE kind = 'NEWS' OR ok
        ORDER BY symbol, kind, observed_at DESC`,
      prisma.$queryRaw<FactRow[]>`
        SELECT DISTINCT ON (symbol) symbol, excerpt
        FROM app.specialist_facts WHERE kind = 'EARNINGS' ORDER BY symbol, revision DESC`,
      prisma.specialistTask.groupBy({
        by: ["symbol"],
        where: { simulated: false, state: "ANSWERED" },
        _count: true,
      }),
      getPilotReport(),
      getBaseline(now),
    ]);
  const outcome = await radarOutcomes(events.map((e) => e.signalId));
  const month = budgetPeriods(now).month;

  const calls: CallCounts[] = [];
  for (const simulated of [false, true]) {
    for (const provider of IDEA_PROVIDERS) {
      const own = recent.filter(
        (t) =>
          t.provider === provider &&
          t.simulated === simulated &&
          t.leasedAt !== null &&
          nyDay(t.leasedAt.getTime()).startsWith(month)
      );
      if (simulated && !own.length) continue;
      const returned = own.filter((t) => ["ANSWERED", "LATE", "REFUSED"].includes(t.state));
      calls.push({
        provider,
        simulated,
        reserved: own.length,
        returned: returned.length,
        failed: own.filter((t) => t.state === "FAILED").length,
        lost: own.filter((t) => t.state === "LOST").length,
        unknownUsage: returned.filter((t) => t.inputTokens === null || t.outputTokens === null).length,
        inputTokens: returned.reduce((n, t) => n + (t.inputTokens ?? 0), 0),
        outputTokens: returned.reduce((n, t) => n + (t.outputTokens ?? 0), 0),
      });
    }
  }
  const traces = (simulated: boolean) =>
    recent
      .filter((t) => t.simulated === simulated)
      .map((t) => ({
        provider: t.provider,
        detectedAt: t.detectedAt.getTime(),
        queuedAt: t.queuedAt.getTime(),
        leasedAt: t.leasedAt?.getTime() ?? null,
        receivedAt: t.receivedAt?.getTime() ?? null,
      }));

  const excluded = new Map<string, number>();
  for (const g of dayCounts) {
    if (g.status !== "EXCLUDED") continue;
    const label = g.detail ?? EXCLUSION_LABELS[g.exclusion as Exclusion] ?? "motif inconnu";
    excluded.set(label, (excluded.get(label) ?? 0) + g._count);
  }

  return {
    at: new Date(now),
    mode: sw.mode,
    modeLabel: MODE_LABELS[sw.mode],
    runnerToken: sw.runner,
    protocolVersion: PROTOCOL_VERSION,
    providers: availability.map((a) => ({
      provider: a.provider,
      label: PROVIDER_LABELS[a.provider],
      enabled: sw.mode !== "off" && sw.providers.includes(a.provider),
      suspended: a.suspended,
      reason: a.reason,
      usedToday: a.usedToday,
      usedThisMonth: a.usedThisMonth,
    })),
    day,
    counts: {
      admitted: dayCounts.filter((g) => g.status === "ADMITTED").reduce((n, g) => n + g._count, 0),
      excluded: dayCounts.filter((g) => g.status === "EXCLUDED").reduce((n, g) => n + g._count, 0),
    },
    events: events.map((e) => {
      const o = outcome(e.signalId, e.strategyVersion, e.executionVersion);
      return {
        id: e.id,
        signalId: e.signalId,
        symbol: e.symbol,
        direction: e.direction,
        mode: e.mode,
        admitted: e.status === "ADMITTED",
        exclusion: e.status === "EXCLUDED" ? (e.detail ?? EXCLUSION_LABELS[e.exclusion as Exclusion] ?? null) : null,
        tier: e.tier,
        detectedAt: e.detectedAt,
        deadlineAt: e.deadlineAt,
        entryAt: e.entryAt,
        dossierHash: e.dossierHash,
        radar: o && { status: o.status, netPct: o.netReturnPct === null ? null : Number(o.netReturnPct) },
        tasks: e.tasks.map((t) => {
          const state = effectiveState(
            {
              state: t.state as TaskState,
              deadlineAt: t.deadlineAt.getTime(),
              leaseUntil: t.leaseUntil?.getTime() ?? null,
            },
            now
          );
          return {
            provider: t.provider,
            state,
            label: STATE_LABELS[state],
            detail: t.detail,
            decision: (t.decision as Decision | null) ?? null,
            reason: t.reason,
            risk: t.risk,
            facts: Array.isArray(t.factRefs) ? (t.factRefs as string[]) : [],
            model: t.model,
            simulated: t.simulated,
            answeredAfterMs: t.receivedAt ? t.receivedAt.getTime() - t.detectedAt.getTime() : null,
            waitedMs: t.leasedAt ? t.leasedAt.getTime() - t.queuedAt.getTime() : null,
          };
        }),
      };
    }),
    exclusions: [...excluded.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    calls,
    latencies: { real: pilotLatencies(traces(false)), simulated: pilotLatencies(traces(true)) },
    memory: RADAR_SYMBOLS.map((symbol) => {
      const news = reads.find((r) => r.symbol === symbol && r.kind === "NEWS");
      const earningsRead = reads.find((r) => r.symbol === symbol && r.kind === "EARNINGS");
      return {
        symbol,
        news: newsCounts.find((c) => c.symbol === symbol)?._count ?? 0,
        lastNewsRead: news ? { at: news.observed_at, ok: news.ok } : null,
        earnings: earnings.find((f) => f.symbol === symbol)?.excerpt ?? null,
        earningsReadAt:
          earningsRead && now - earningsRead.observed_at.getTime() <= PROTOCOL.earningsStaleMs
            ? earningsRead.observed_at
            : null,
        opinions: opinions.find((o) => o.symbol === symbol)?._count ?? 0,
      };
    }),
    report,
    baseline,
  };
}
