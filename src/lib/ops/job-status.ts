/**
 * État d'une tâche planifiée à partir de ses battements — PUR (aucune I/O),
 * contrôlé dans test/checks/check-job-status.ts.
 *
 *  - never : jamais vue (cron NAS absent ou jamais déployé) ;
 *  - late  : plus aucun appel depuis trop longtemps (le cron ne tourne plus) ;
 *  - error : le dernier passage a échoué ;
 *  - idle  : appelée, mais aucun travail réussi récent (fenêtre horaire mal
 *            réglée, ou tout simplement pas encore de séance) ;
 *  - ok    : appelée et dernier travail réussi récent.
 */

export type JobState = "ok" | "late" | "idle" | "error" | "never";

export interface HeartbeatTimes {
  /** Dernier appel authentifié, même sans travail (epoch ms). */
  lastCallAt: number | null;
  lastOkAt: number | null;
  lastErrorAt: number | null;
}

const HOUR_MS = 3_600_000;

/**
 * Silence maximal toléré entre deux appels : 26 h, ou 74 h quand l'intervalle
 * peut chevaucher un week-end (samedi, dimanche ou lundi UTC) — les crons de
 * marché ne tournent pas forcément le week-end.
 */
export function maxSilenceMs(now: number): number {
  const day = new Date(now).getUTCDay();
  return (day === 0 || day === 1 || day === 6 ? 74 : 26) * HOUR_MS;
}

/** Au-delà de 5 jours sans travail réussi (week-end + férié couverts), c'est suspect. */
export const MAX_IDLE_MS = 5 * 24 * HOUR_MS;

export function jobState(hb: HeartbeatTimes | null, now: number): JobState {
  if (!hb) return "never";
  const lastSeen = Math.max(hb.lastCallAt ?? 0, hb.lastOkAt ?? 0, hb.lastErrorAt ?? 0);
  if (!lastSeen) return "never";
  if (now - lastSeen > maxSilenceMs(now)) return "late";
  if (hb.lastErrorAt !== null && hb.lastErrorAt >= (hb.lastOkAt ?? 0)) return "error";
  if (hb.lastOkAt === null || now - hb.lastOkAt > MAX_IDLE_MS) return "idle";
  return "ok";
}
