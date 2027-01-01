/**
 * Spécialistes par titre — quels signaux du Radar entrent dans le pilote (PUR).
 *
 * Le pilote part exclusivement des signaux déjà retenus par le Radar (lignes
 * de `radar_signals`) : ni seuil, ni horaire, ni version du Radar ne changent.
 * Ce fichier dit seulement, pour un signal donné, s'il donne lieu à un avis —
 * et sinon pourquoi, car tout candidat écarté est journalisé avec son motif.
 *
 * Heures : l'avis porte sur l'issue Radar à 1 h, entrée à l'ouverture de la
 * première bougie de 5 min qui suit la détection (`next_open`). Un avis n'est
 * utile que validé AVANT cette ouverture, et au plus 90 secondes après la
 * détection.
 */

import { isTradingDay, sessionClose } from "@/lib/ideas/calendar";
import { nyDay } from "@/lib/marketdata/ny-time";
import { sessionOpen } from "@/lib/outcomes/measure";
import { currentStrategy } from "@/lib/radar/patterns";
import { plain } from "./facts";
import { PROTOCOL } from "./protocol";

const STEP_MS = 300_000;
const HOUR_MS = 3_600_000;

/** Ce que le Radar a écrit du signal, relu strictement. */
export interface SignalFacts {
  /** Fin de la bougie du signal (epoch ms) */
  end: number;
  /** Durée des bougies du signal : 5, 15 ou 60 min */
  minutes: number;
  price: number;
  direction: 1 | -1;
  figures: string[];
  score: number;
  volume: number;
  pressure: number;
  vwap: number;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function signalFacts(payload: unknown): SignalFacts | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  const { end, minutes, price, direction, score, volume, pressure, vwap, patterns } = p;
  if (typeof end !== "number" || !Number.isSafeInteger(end) || end % STEP_MS !== 0) return null;
  if (minutes !== 5 && minutes !== 15 && minutes !== 60) return null;
  if (direction !== 1 && direction !== -1) return null;
  if (!finite(price) || price <= 0 || !finite(vwap) || vwap <= 0) return null;
  if (!finite(score) || !finite(volume) || !finite(pressure)) return null;
  if (!Array.isArray(patterns) || patterns.length === 0) return null;
  const figures = patterns.map((f) => plain(f, 40));
  if (figures.some((f) => !f)) return null;
  return { end, minutes, price, direction, figures, score, volume, pressure, vwap };
}

export interface Timing {
  /** Jour de bourse à New York */
  day: string;
  /** Ouverture de la bougie d'entrée de la mesure Radar */
  entryAt: number;
  /** Dernier instant où un avis compte */
  deadlineAt: number;
  tradingDay: boolean;
  /** Tiers de la fenêtre utile où tombe l'entrée (1 à 3) ; null hors fenêtre */
  tier: number | null;
}

/**
 * Heures d'un événement, d'après sa seule détection. La fenêtre utile va de
 * l'ouverture à une heure avant la clôture (13 h les demi-séances) : au-delà,
 * l'heure de mesure ne tient plus dans la séance.
 */
export function eventTiming(detectedAt: number): Timing {
  const day = nyDay(detectedAt);
  const entryAt = Math.ceil(detectedAt / STEP_MS) * STEP_MS;
  const deadlineAt = Math.min(detectedAt + PROTOCOL.deadlineMs, entryAt);
  if (!isTradingDay(day)) return { day, entryAt, deadlineAt, tradingDay: false, tier: null };
  const open = sessionOpen(day);
  const lastEntry = sessionClose(day) - HOUR_MS;
  const inside = entryAt > open && entryAt <= lastEntry;
  const tier = inside
    ? Math.min(PROTOCOL.tiers, Math.floor(((entryAt - open) * PROTOCOL.tiers) / (lastEntry - open)) + 1)
    : null;
  return { day, entryAt, deadlineAt, tradingDay: true, tier };
}

export type Exclusion =
  | "version"
  | "donnee_manquante"
  | "jour_ferme"
  | "hors_fenetre"
  | "meme_titre"
  | "trop_tard"
  | "quota_seance"
  | "aucun_auteur";

export const EXCLUSION_LABELS: Record<Exclusion, string> = {
  version: "signal d'une autre version du Radar",
  donnee_manquante: "donnée technique indispensable absente",
  jour_ferme: "jour sans séance",
  hors_fenetre: "l'heure de mesure ne tient pas avant la clôture",
  meme_titre: "second signal du même titre dans l'heure",
  trop_tard: "signal vu trop tard pour un avis avant l'entrée",
  aucun_auteur: "aucun auteur disponible",
  quota_seance: "place de ce tiers de séance déjà prise",
};

export interface Candidate {
  signalId: string;
  symbol: string;
  /** `radar_signals.detected` : instant de détection effective */
  detectedAt: number;
  /** `radar_signals.payload` */
  payload: unknown;
}

export interface AdmissionContext {
  now: number;
  mode: "simulate" | "live";
  /** Détections antérieures du même titre par le Radar, admises ou non */
  priorDetections: readonly number[];
  /** Tiers déjà pris ce jour-là par un événement réel admis */
  takenTiers: ReadonlySet<number>;
  /** Auteurs qui peuvent encore être interrogés (appels réels seulement) */
  availableProviders: number;
}

export type Admission =
  | { admitted: true; timing: Timing & { tier: number }; signal: SignalFacts }
  | { admitted: false; reason: Exclusion; timing: Timing; signal: SignalFacts | null };

/**
 * Un signal entre-t-il dans le pilote ? Les motifs sont testés dans un ordre
 * fixe, du plus structurel au plus circonstanciel. En simulation tous les
 * candidats admissibles passent (aucun appel n'est consommé) ; en réel s'y
 * ajoute la règle des trois événements par séance : le PREMIER admissible de
 * chaque tiers de la fenêtre utile.
 */
export function admit(candidate: Candidate, ctx: AdmissionContext): Admission {
  const timing = eventTiming(candidate.detectedAt);
  const signal = currentStrategy(candidate.payload) ? signalFacts(candidate.payload) : null;
  const refuse = (reason: Exclusion): Admission => ({ admitted: false, reason, timing, signal });
  if (!currentStrategy(candidate.payload)) return refuse("version");
  if (!signal || candidate.detectedAt < signal.end) return refuse("donnee_manquante");
  if (!timing.tradingDay) return refuse("jour_ferme");
  const { tier } = timing;
  if (tier === null) return refuse("hors_fenetre");
  const repeated = ctx.priorDetections.some(
    (t) => t < candidate.detectedAt && candidate.detectedAt - t <= PROTOCOL.sameSymbolGapMs
  );
  if (repeated) return refuse("meme_titre");
  if (ctx.now > timing.deadlineAt - PROTOCOL.minLeadMs) return refuse("trop_tard");
  if (ctx.mode === "live") {
    if (ctx.takenTiers.has(tier)) return refuse("quota_seance");
    if (ctx.availableProviders < 1) return refuse("aucun_auteur");
  }
  return { admitted: true, timing: { ...timing, tier }, signal };
}
