/**
 * Battements des tâches planifiées (table `job_heartbeats`) — rend visible
 * depuis l'app ce qui ne l'est que sur le NAS : le cron appelle-t-il encore la
 * route, et le travail réussit-il ? Une ligne par tâche, écrasée à chaque
 * passage. L'écriture d'un battement ne doit JAMAIS faire échouer la tâche.
 */

import { Prisma } from "@/generated/prisma";
import { prisma } from "@/lib/db/client";

export const JOBS = {
  intraday: { key: "cron:intraday", label: "Import intraday IBKR" },
  setups: { key: "cron:setups", label: "Scanner de setups" },
  nightly: { key: "cron:nightly", label: "Nightly (relevés, photos options, issues)" },
  backup: { key: "cron:backup", label: "Sauvegarde de la base (chaque nuit)" },
} as const;

const MAX_ERROR_LENGTH = 300;

interface Beat {
  lastCallAt?: Date;
  lastOkAt?: Date;
  lastErrorAt?: Date;
  lastError?: string;
  lastDurationMs?: number;
  details?: Prisma.InputJsonObject;
}

async function save(job: string, data: Beat): Promise<void> {
  try {
    await prisma.jobHeartbeat.upsert({
      where: { job },
      create: { ...data, job },
      update: data,
    });
  } catch (e) {
    console.warn(`[heartbeat] ${job}: écriture impossible`, e instanceof Error ? e.message : e);
  }
}

/** Trace un appel authentifié, même sans travail (hors fenêtre de marché). */
export function recordCall(job: string): Promise<void> {
  return save(job, { lastCallAt: new Date() });
}

/**
 * Signe de vie d'un service extérieur qui consulte l'app (lanceur des idées IA) :
 * l'instant du contact et ce que le service déclare de lui-même, déjà filtré.
 */
export function recordContact(job: string, at: Date, details: Prisma.InputJsonObject): Promise<void> {
  return save(job, { lastCallAt: at, details });
}

/**
 * Exécute `work` en traçant succès (durée + résumé chiffré, jamais de secret)
 * ou échec (message tronqué). L'erreur de `work` est relancée telle quelle.
 */
export async function withHeartbeat<T>(
  job: string,
  work: () => Promise<T>,
  summarize?: (result: T) => Prisma.InputJsonObject
): Promise<T> {
  const started = Date.now();
  try {
    const result = await work();
    await save(job, {
      lastCallAt: new Date(),
      lastOkAt: new Date(),
      lastDurationMs: Date.now() - started,
      ...(summarize ? { details: summarize(result) } : {}),
    });
    return result;
  } catch (e) {
    await save(job, {
      lastCallAt: new Date(),
      lastErrorAt: new Date(),
      lastError: (e instanceof Error ? e.message : String(e)).slice(0, MAX_ERROR_LENGTH),
      lastDurationMs: Date.now() - started,
    });
    throw e;
  }
}
