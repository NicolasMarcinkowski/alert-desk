/**
 * Opportunités — envoi d'une cassure publique confirmée (PUR, aucune I/O).
 *
 * Le message, la conduite à tenir après chaque tentative et la mesure des
 * délais. Cinq instants distincts : transaction qui casse le niveau, détection
 * par le serveur, confirmation à +1 min, tentative d'envoi, acceptation par le
 * service. L'acceptation n'est pas la réception sur un téléphone.
 *
 * Contrôlé dans test/checks/check-opportunity-delivery.ts.
 */

import type { SendResult } from "../notify/outcome";
import type { Detection } from "./detector";

export const CHANNELS = ["telegram", "discord"] as const;
export type Channel = (typeof CHANNELS)[number];

export type DeliveryStatus =
  /** Envoi réservé, issue pas encore écrite. S'il dure, le processus a été interrompu : issue inconnue */
  | "PENDING"
  | "ACCEPTED"
  /** Le service a répondu non (webhook supprimé, chat inconnu) */
  | "REFUSED"
  /** Encore limité après une nouvelle tentative */
  | "RATE_LIMITED"
  /** Service jamais joint : le message n'est pas parti */
  | "UNREACHABLE"
  /** Délai dépassé, coupure ou erreur du service : le message a pu être accepté, il n'est pas renvoyé */
  | "UNKNOWN"
  /** Case cochée mais canal absent des Réglages */
  | "UNCONFIGURED";

export const STATUS_LABELS: Record<DeliveryStatus, string> = {
  PENDING: "issue inconnue (envoi interrompu)",
  ACCEPTED: "accepté",
  REFUSED: "refusé par le service",
  RATE_LIMITED: "limité par le service",
  UNREACHABLE: "service injoignable",
  UNKNOWN: "issue inconnue",
  UNCONFIGURED: "canal non configuré",
};

const NY_CLOCK = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const usd = (n: number) =>
  `${n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;

/**
 * Message d'une cassure PUBLIQUE confirmée : titre, sens, niveau, cours figé
 * et son heure, mention « à l'essai ». Le niveau est le plus haut ou le plus
 * bas de l'ouverture, public ; un seuil d'alerte privée ne passe jamais ici.
 */
export function breakoutMessage(
  d: Pick<Detection, "symbol" | "direction" | "level">,
  check: { price: number; at: number }
): string {
  return [
    `À l’essai · ${d.symbol} · cassure ${d.direction > 0 ? "haussière" : "baissière"}`,
    `Niveau ${usd(d.level)} encore franchi à +1 min · cours ${usd(check.price)} · FIGÉ à ${NY_CLOCK.format(check.at)} à New York`,
    "Filtre local favorable · simulation sur le sous-jacent, pas une recommandation · voir Opportunités",
  ].join("\n");
}

const VERDICTS = { WATCH: "à surveiller", WAIT: "attendre", DISCARD: "écartée" } as const;

/**
 * Second message, facultatif : l'avis du modèle sur une cassure publique déjà
 * notifiée. Il ne porte que des phrases du modèle déjà contrôlées (ni lien, ni
 * mention) et rappelle ce qu'il est : un avis non vérifié, pas une recommandation.
 */
export function adviceMessage(
  d: Pick<Detection, "symbol">,
  review: { verdict: keyof typeof VERDICTS; reason: string; risk: string; missing?: string }
): string {
  return [
    `À l’essai · ${d.symbol} · avis IA : ${VERDICTS[review.verdict]}`,
    review.reason,
    `Contre : ${review.risk}`,
    ...(review.missing ? [`Manque : ${review.missing}`] : []),
    "Avis d’un modèle, non vérifié · pas une recommandation",
  ].join("\n");
}

/** Une attente plus longue ferait arriver le message trop tard pour servir. */
export const MAX_RETRY_WAIT_MS = 5_000;
const DEFAULT_RETRY_WAIT_MS = 1_000;

/**
 * Après une tentative : l'issue définitive, ou l'attente avant l'unique
 * nouvelle tentative. On ne retente que si le message n'est PAS parti (429,
 * service jamais joint) : une issue inconnue n'est jamais renvoyée.
 */
export function afterAttempt(
  result: SendResult,
  attempt: number
): { status: Exclude<DeliveryStatus, "PENDING" | "UNCONFIGURED"> } | { retryInMs: number } {
  if (result.ok) return { status: "ACCEPTED" };
  if (result.uncertain) return { status: "UNKNOWN" };
  if (result.status === 429) {
    const wait = result.retryAfterMs ?? DEFAULT_RETRY_WAIT_MS;
    return attempt === 1 && wait <= MAX_RETRY_WAIT_MS ? { retryInMs: wait } : { status: "RATE_LIMITED" };
  }
  if (result.status !== undefined) return { status: "REFUSED" };
  return attempt === 1 ? { retryInMs: DEFAULT_RETRY_WAIT_MS } : { status: "UNREACHABLE" };
}

// ── Délais ───────────────────────────────────────────────────

export interface DeliveryTimes {
  channel: Channel;
  status: DeliveryStatus;
  /** Transaction qui a cassé le niveau (horodatage du fournisseur) */
  tickAt: number;
  detectedAt: number;
  confirmedAt: number;
  attemptedAt: number | null;
  acceptedAt: number | null;
}

export interface DelayStats {
  n: number;
  median: number;
  /** Rang le plus proche : la plus petite valeur telle que 95 % des envois ne la dépassent pas */
  p95: number;
}

export function delayStats(values: readonly number[]): DelayStats | null {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return null;
  return {
    n,
    median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    p95: sorted[Math.ceil(0.95 * n) - 1],
  };
}

export const DELAY_STEPS = [
  { key: "feed", label: "Transaction → détection" },
  { key: "confirm", label: "Détection → confirmation" },
  { key: "queue", label: "Confirmation → tentative" },
  { key: "service", label: "Tentative → acceptation" },
  { key: "total", label: "Transaction → acceptation" },
] as const;
export type DelayStep = (typeof DELAY_STEPS)[number]["key"];

export interface ChannelDelays {
  channel: Channel;
  /** Envois par issue, tous comptés : un envoi refusé ou d'issue inconnue n'entre pas dans les délais */
  counts: Partial<Record<DeliveryStatus, number>>;
  total: number;
  steps: Record<DelayStep, DelayStats | null>;
}

/** Délais par canal, en millisecondes, mesurés sur les seuls envois acceptés. */
export function channelDelays(rows: readonly DeliveryTimes[]): ChannelDelays[] {
  return CHANNELS.map((channel) => {
    const mine = rows.filter((r) => r.channel === channel);
    const counts: Partial<Record<DeliveryStatus, number>> = {};
    for (const r of mine) counts[r.status] = (counts[r.status] ?? 0) + 1;
    const done = mine.filter(
      (r): r is DeliveryTimes & { attemptedAt: number; acceptedAt: number } =>
        r.status === "ACCEPTED" && r.attemptedAt !== null && r.acceptedAt !== null
    );
    return {
      channel,
      counts,
      total: mine.length,
      steps: {
        feed: delayStats(done.map((r) => r.detectedAt - r.tickAt)),
        confirm: delayStats(done.map((r) => r.confirmedAt - r.detectedAt)),
        queue: delayStats(done.map((r) => r.attemptedAt - r.confirmedAt)),
        service: delayStats(done.map((r) => r.acceptedAt - r.attemptedAt)),
        total: delayStats(done.map((r) => r.acceptedAt - r.tickAt)),
      },
    };
  });
}
