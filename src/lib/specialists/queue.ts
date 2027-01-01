/**
 * Spécialistes par titre — files d'attente des avis (PUR).
 *
 * Une tâche = un auteur interrogé sur un événement. Chaque auteur a SA file :
 * un auteur lent, en panne ou à court de quota ne retarde jamais l'autre, et
 * un titre n'attend pas la fin d'un autre titre tant qu'une place est libre.
 *
 * Une tâche n'est lancée qu'une fois. Son appel est couvert par un BAIL borné
 * et un identifiant de tentative : seule la réponse qui porte la tentative en
 * cours, avant la fin du bail, est acceptée. Après une coupure (processus
 * arrêté, réponse jamais revenue) on ne sait pas si le modèle a été appelé :
 * l'appel reste compté dans le budget et n'est jamais relancé.
 */

import type { FailureKind } from "@/lib/ideas/status";
import { nyDay } from "@/lib/marketdata/ny-time";
import { PROTOCOL } from "./protocol";

export type TaskState =
  /** En file, pas encore servie */
  | "QUEUED"
  /** Réservée par un lanceur : appel en cours, sous bail */
  | "RUNNING"
  /** Avis validé avant l'heure limite : le seul état qui entre dans la mesure */
  | "ANSWERED"
  /** Avis validé après l'heure limite : gardé avec ses heures, hors mesure */
  | "LATE"
  /** Réponse revenue mais refusée par le contrôle */
  | "REFUSED"
  /** Appel en échec déclaré par le lanceur (quota, connexion, délai) */
  | "FAILED"
  /** Jamais servie avant l'heure limite */
  | "EXPIRED"
  /** Réservée puis restée sans réponse à la fin du bail */
  | "LOST"
  /** Auteur coupé ou suspendu au moment du dépôt de la tâche */
  | "UNAVAILABLE"
  /** Plafond d'appels de l'auteur atteint */
  | "BUDGET"
  /** Pilote coupé alors que la tâche était en cours */
  | "CANCELLED";

export const OPEN_STATES: readonly TaskState[] = ["QUEUED", "RUNNING"];

export const STATE_LABELS: Record<TaskState, string> = {
  QUEUED: "en attente d'une place",
  RUNNING: "en attente de la réponse",
  ANSWERED: "avis reçu à temps",
  LATE: "hors délai, avis reçu trop tard",
  REFUSED: "réponse refusée",
  FAILED: "indisponible",
  EXPIRED: "hors délai, jamais lancé",
  LOST: "hors délai, appel sans réponse",
  UNAVAILABLE: "indisponible",
  BUDGET: "indisponible, plafond d'appels atteint",
  CANCELLED: "pilote coupé",
};

export interface Queued {
  id: string;
  deadlineAt: number;
  detectedAt: number;
}

/** Ordre de service d'une file : échéance la plus proche, puis détection la plus ancienne. */
export function serviceOrder<T extends Queued>(tasks: readonly T[]): T[] {
  return [...tasks].sort(
    (a, b) => a.deadlineAt - b.deadlineAt || a.detectedAt - b.detectedAt || a.id.localeCompare(b.id)
  );
}

export interface Lease {
  /** Durée accordée à l'appel : jamais au-delà de l'heure limite */
  timeoutMs: number;
  /** Fin du bail : l'appel plus la marge de transport */
  leaseUntil: number;
}

/** Bail d'un appel lancé maintenant, ou `null` s'il ne peut plus aboutir à temps. */
export function leaseFor(now: number, deadlineAt: number): Lease | null {
  const left = deadlineAt - now;
  if (left < PROTOCOL.minLeadMs) return null;
  const timeoutMs = Math.min(PROTOCOL.callTimeoutMs, left);
  return { timeoutMs, leaseUntil: now + timeoutMs + PROTOCOL.leaseGraceMs };
}

export interface LeasedTask {
  provider: string;
  state: TaskState;
  attempt: string | null;
  leaseUntil: number | null;
  deadlineAt: number;
  promptVersion: number;
}

export type DepositRefusal = "inconnue" | "auteur" | "etat" | "tentative" | "version" | "bail";

export const DEPOSIT_REFUSALS: Record<DepositRefusal, string> = {
  inconnue: "tâche inconnue",
  auteur: "cette tâche appartient à un autre auteur",
  etat: "tâche déjà close : réponse en double ou tardive",
  tentative: "réservation périmée : une autre tentative est en cours ou la tâche est close",
  version: "version de consigne différente de celle de la tâche",
  bail: "réservation expirée avant la réponse",
};

export type DepositVerdict =
  | { accept: true; onTime: boolean }
  | { accept: false; refusal: DepositRefusal };

/**
 * Une réponse (ou un échec) rapportée par un lanceur est-elle recevable ?
 * Acceptée : « à temps » seulement si elle arrive strictement avant l'heure
 * limite — sinon elle est gardée comme avis tardif.
 */
export function depositVerdict(
  task: LeasedTask | null,
  deposit: { provider: string; attempt: string; promptVersion: number },
  now: number
): DepositVerdict {
  const refuse = (refusal: DepositRefusal): DepositVerdict => ({ accept: false, refusal });
  if (!task) return refuse("inconnue");
  if (task.provider !== deposit.provider) return refuse("auteur");
  if (task.state !== "RUNNING") return refuse("etat");
  if (!task.attempt || task.attempt !== deposit.attempt) return refuse("tentative");
  if (task.promptVersion !== deposit.promptVersion) return refuse("version");
  if (task.leaseUntil === null || now > task.leaseUntil) return refuse("bail");
  return { accept: true, onTime: now < task.deadlineAt };
}

/**
 * État à afficher : une tâche que le balayage n'a pas encore close ne doit
 * pas rester « en attente » à l'écran après son heure.
 */
export function effectiveState(
  task: { state: TaskState; deadlineAt: number; leaseUntil: number | null },
  now: number
): TaskState {
  if (task.state === "QUEUED" && now > task.deadlineAt - PROTOCOL.minLeadMs) return "EXPIRED";
  if (task.state === "RUNNING" && task.leaseUntil !== null && now > task.leaseUntil) return "LOST";
  return task.state;
}

/** Échecs après lesquels on n'interroge plus l'auteur : le service refuse, inutile d'insister. */
const SUSPENDING: readonly FailureKind[] = ["limit", "credits", "denied", "auth"];

export const SUSPENSION_LABELS: Partial<Record<FailureKind, string>> = {
  limit: "limite d'usage atteinte",
  credits: "plus de crédits sur le compte",
  denied: "accès refusé par le service",
  auth: "connexion absente ou expirée",
};

/**
 * Un auteur est suspendu jusqu'à la fin du jour de bourse après un refus du
 * service ou une connexion refusée. Aucun repli vers une voie payante.
 */
export function suspension(
  failures: readonly { kind: string | null; at: number }[],
  now: number
): { suspended: boolean; reason: string | null } {
  const today = nyDay(now);
  const hit = failures.find(
    (f) => f.kind !== null && SUSPENDING.includes(f.kind as FailureKind) && nyDay(f.at) === today
  );
  return hit
    ? { suspended: true, reason: SUSPENSION_LABELS[hit.kind as FailureKind] ?? "service indisponible" }
    : { suspended: false, reason: null };
}

/** Périodes de budget d'un instant : jour et mois de bourse à New York. */
export function budgetPeriods(now: number): { day: string; month: string } {
  const day = nyDay(now);
  return { day, month: day.slice(0, 7) };
}
