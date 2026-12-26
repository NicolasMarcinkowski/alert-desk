/**
 * Instantané de santé d'exploitation — une seule lecture pour la route
 * d'administration (`/api/admin/health`) et l'onglet Réglages › Santé.
 * Répond à : les crons du NAS tournent-ils, Yahoo nous sert-il, les bougies
 * 5 min sont-elles complètes, où en sont les issues de signaux ?
 */

import { prisma } from "@/lib/db/client";
import {
  intradayCoverage,
  type IntradayCoverage,
} from "@/lib/marketdata/intraday-store";
import { optionsChainStatus } from "@/lib/marketdata/options-chain";
import { yahooStatus, type YahooStatus } from "@/lib/marketdata/yahoo-chart";
import { getIdeasProviders, type IdeasProvidersView } from "@/lib/ideas/provider-status";
import { symbols as RADAR_SYMBOLS } from "@/lib/radar/patterns";
import { radarEnabled } from "@/lib/radar/worker";
import { JOBS } from "./heartbeat";
import { jobState, type JobState } from "./job-status";

export interface JobHealth {
  job: string;
  label: string;
  state: JobState;
  lastCallAt: Date | null;
  lastOkAt: Date | null;
  lastErrorAt: Date | null;
  lastError: string | null;
  lastDurationMs: number | null;
  details: unknown;
}

export interface HealthSnapshot {
  at: Date;
  jobs: JobHealth[];
  radar: {
    enabled: boolean;
    universe: number;
    scannedSymbols: number;
    lastScanAt: Date | null;
    signals: number;
  };
  intraday: {
    days: number;
    symbols: number;
    bars: number;
    sessions: number;
    incompleteSessions: number;
    latest: Date | null;
    coverage: IntradayCoverage[];
  };
  outcomes: { origin: string; status: string; count: number }[];
  yahoo: YahooStatus;
  optionsChain: ReturnType<typeof optionsChainStatus>;
  /** Idées IA : état de chaque fournisseur et prochain créneau */
  ideas: IdeasProvidersView;
}

const COVERAGE_DAYS = 30;

export async function getHealthSnapshot(now = Date.now()): Promise<HealthSnapshot> {
  const [heartbeats, scans, signals, coverage, outcomes, ideas] = await Promise.all([
    prisma.jobHeartbeat.findMany(),
    prisma.radarScan.aggregate({ _count: true, _max: { updated: true } }),
    prisma.radarSignal.count(),
    intradayCoverage(COVERAGE_DAYS, now),
    prisma.signalOutcome.groupBy({ by: ["origin", "status"], _count: true }),
    getIdeasProviders(now),
  ]);

  const jobs: JobHealth[] = Object.values(JOBS).map(({ key, label }) => {
    const hb = heartbeats.find((h) => h.job === key) ?? null;
    return {
      job: key,
      label,
      state: jobState(
        hb && {
          lastCallAt: hb.lastCallAt?.getTime() ?? null,
          lastOkAt: hb.lastOkAt?.getTime() ?? null,
          lastErrorAt: hb.lastErrorAt?.getTime() ?? null,
        },
        now
      ),
      lastCallAt: hb?.lastCallAt ?? null,
      lastOkAt: hb?.lastOkAt ?? null,
      lastErrorAt: hb?.lastErrorAt ?? null,
      lastError: hb?.lastError ?? null,
      lastDurationMs: hb?.lastDurationMs ?? null,
      details: hb?.details ?? null,
    };
  });

  const latest = coverage.reduce<Date | null>(
    (max, c) => (c.latest && (!max || c.latest > max) ? c.latest : max),
    null
  );

  return {
    at: new Date(now),
    jobs,
    radar: {
      enabled: radarEnabled(),
      universe: RADAR_SYMBOLS.length,
      scannedSymbols: scans._count,
      lastScanAt: scans._max.updated,
      signals,
    },
    intraday: {
      days: COVERAGE_DAYS,
      symbols: coverage.length,
      bars: coverage.reduce((n, c) => n + c.bars, 0),
      sessions: coverage.reduce((n, c) => n + c.sessions, 0),
      incompleteSessions: coverage.reduce((n, c) => n + c.incompleteSessions, 0),
      latest,
      coverage,
    },
    outcomes: outcomes
      .map((o) => ({ origin: o.origin, status: o.status, count: o._count }))
      .sort((a, b) => a.origin.localeCompare(b.origin) || a.status.localeCompare(b.status)),
    yahoo: yahooStatus(now),
    optionsChain: optionsChainStatus(),
    ideas,
  };
}
