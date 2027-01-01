/**
 * Spécialistes par titre — point de départ et délais du pilote (PUR).
 *
 * Avant de juger un circuit plus rapide il faut savoir d'où l'on part. Ce que
 * le Radar a tracé permet de mesurer, par titre, le retard entre la clôture de
 * la bougie et l'écriture du signal, les volumes par séance et les
 * chevauchements. La fin du résumé et le départ de la notification ne sont pas
 * tracés par signal : ils sont rendus « inconnus », jamais estimés.
 *
 * Pour le pilote lui-même, trois temps sont séparés : la prise en charge
 * (détection → tâche en file, soit le lecteur et le dossier), l'attente dans
 * la file (→ réservation par un lanceur) et le calcul (→ réponse).
 */

import { nyDay } from "@/lib/marketdata/ny-time";
import { PROTOCOL } from "./protocol";

const STEP_MS = 300_000;

export interface Distribution {
  n: number;
  median: number;
  p95: number;
  max: number;
}

/** Médiane et 95e centile au rang le plus proche ; `null` sans valeur. */
export function distribution(values: readonly number[]): Distribution | null {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const rank = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
  return { n: sorted.length, median: rank(0.5), p95: rank(0.95), max: sorted[sorted.length - 1] };
}

export interface RadarTrace {
  symbol: string;
  /** Écriture du signal (`radar_signals.detected`) */
  detectedAt: number;
  /** Clôture de la bougie du signal ; null si le signal ne la porte pas */
  end: number | null;
}

export interface Baseline {
  signals: number;
  sessions: number;
  perSession: Distribution | null;
  /** Écriture du signal − clôture de la bougie, en millisecondes */
  detectionDelayMs: Distribution | null;
  bySymbol: { symbol: string; signals: number; detectionDelayMs: Distribution | null }[];
  /** Signaux précédés d'un autre signal du même titre dans l'heure */
  repeats: number;
  /** Plus grand nombre de signaux écrits dans une même fenêtre de cinq minutes */
  maxPerCycle: number;
  /** Étapes que le Radar ne trace pas par signal */
  unknown: string[];
}

export const UNTRACED = ["fin du résumé", "départ de la notification"];

export function radarBaseline(traces: readonly RadarTrace[]): Baseline {
  const delay = (t: RadarTrace) => (t.end === null ? [] : [t.detectedAt - t.end]);
  const bySession = new Map<string, number>();
  const byCycle = new Map<number, number>();
  const bySymbol = new Map<string, RadarTrace[]>();
  for (const t of traces) {
    const day = nyDay(t.detectedAt);
    bySession.set(day, (bySession.get(day) ?? 0) + 1);
    const cycle = Math.floor(t.detectedAt / STEP_MS);
    byCycle.set(cycle, (byCycle.get(cycle) ?? 0) + 1);
    bySymbol.set(t.symbol, [...(bySymbol.get(t.symbol) ?? []), t]);
  }
  let repeats = 0;
  for (const list of bySymbol.values()) {
    const times = list.map((t) => t.detectedAt).sort((a, b) => a - b);
    for (let i = 1; i < times.length; i++) {
      if (times[i] - times[i - 1] <= PROTOCOL.sameSymbolGapMs) repeats++;
    }
  }
  return {
    signals: traces.length,
    sessions: bySession.size,
    perSession: distribution([...bySession.values()]),
    detectionDelayMs: distribution(traces.flatMap(delay)),
    bySymbol: [...bySymbol.entries()]
      .map(([symbol, list]) => ({
        symbol,
        signals: list.length,
        detectionDelayMs: distribution(list.flatMap(delay)),
      }))
      .sort((a, b) => b.signals - a.signals || a.symbol.localeCompare(b.symbol)),
    repeats,
    maxPerCycle: Math.max(0, ...byCycle.values()),
    unknown: UNTRACED,
  };
}

export interface TaskTrace {
  provider: string;
  detectedAt: number;
  queuedAt: number;
  leasedAt: number | null;
  receivedAt: number | null;
}

export interface Latencies {
  provider: string;
  /** Détection → tâche en file : lecteur et dossier */
  intakeMs: Distribution | null;
  /** Tâche en file → réservation : attente d'une place */
  waitMs: Distribution | null;
  /** Réservation → réponse : appel du modèle */
  callMs: Distribution | null;
  /** Détection → réponse */
  totalMs: Distribution | null;
}

export function pilotLatencies(traces: readonly TaskTrace[]): Latencies[] {
  const providers = [...new Set(traces.map((t) => t.provider))].sort();
  return providers.map((provider) => {
    const own = traces.filter((t) => t.provider === provider);
    const leased = own.filter((t): t is TaskTrace & { leasedAt: number } => t.leasedAt !== null);
    const answered = leased.filter(
      (t): t is TaskTrace & { leasedAt: number; receivedAt: number } => t.receivedAt !== null
    );
    return {
      provider,
      intakeMs: distribution(own.map((t) => t.queuedAt - t.detectedAt)),
      waitMs: distribution(leased.map((t) => t.leasedAt - t.queuedAt)),
      callMs: distribution(answered.map((t) => t.receivedAt - t.leasedAt)),
      totalMs: distribution(answered.map((t) => t.receivedAt - t.detectedAt)),
    };
  });
}
