/**
 * CONTRAT commun radar ∪ setups pour la mesure des issues (lot 1 « labo »).
 * Convenu Claude ↔ Codex le 21 déc. 2026 :
 *  - UNE fonction pure de mesure (`measure.ts`), des règles d'ENTRÉE par moteur ;
 *  - `detectedAt` = instant de détection EFFECTIVE (pas la fin de bougie) —
 *    `next_open` part de là, pour éviter tout biais d'anticipation lié au
 *    retard des données ;
 *  - rien n'est recalculé quand une règle change : on incrémente
 *    `strategyVersion` (règles du signal) ou `EXECUTION_VERSION` (mesure).
 */

/** Version du modèle de mesure. À incrémenter si `measure.ts` change de convention. */
export const EXECUTION_VERSION = 1;

/** Coût aller-retour par défaut, en points de base (0,10 %) — identique au radar v1. */
export const DEFAULT_COST_BPS = 10;

export const HORIZONS = ["15m", "1h", "close", "1d", "5d", "20d"] as const;
export type OutcomeHorizon = (typeof HORIZONS)[number];

export type OutcomeSourceKey = "RADAR" | "SETUPS" | "IDEAS" | "OPPORTUNITY";

/**
 * LIVE = signal observé en production ; BACKFILL = signal rejoué a posteriori
 * sur les bougies persistées. Même mesure, mais JAMAIS mélangés par défaut :
 * un rejeu est un test dans l'échantillon, pas une observation.
 */
export type OutcomeOriginKey = "LIVE" | "BACKFILL";

/**
 * Règle d'entrée — la seule chose propre à chaque moteur.
 *  - signal_close : clôture de la dernière bougie 5 min terminée AVANT `detectedAt` ;
 *  - next_open    : ouverture de la première bougie 5 min dont t ≥ `detectedAt` ;
 *  - next_session_open : ouverture de la séance NY qui SUIT celle de
 *                   `detectedAt` (signaux journaliers annoncés « à l'ouverture
 *                   suivante » : `next_open` les ferait entrer le jour même) ;
 *  - level_cross  : première bougie après `detectedAt` qui franchit `level`
 *                   (entrée au niveau, ou à l'ouverture si gap traversant),
 *                   sous `windowDays` séances NY — sinon NOT_TRIGGERED.
 */
export type EntryRule =
  | { kind: "signal_close" }
  | { kind: "next_open" }
  | { kind: "next_session_open" }
  | { kind: "level_cross"; level: number; windowDays: number; validUntil?: string };

export interface SignalInput {
  source: OutcomeSourceKey;
  /** id du signal dans sa table d'origine (radar_signals.id, setups.id ou ideas.id) */
  signalId: string;
  symbol: string;
  /** Clé stable (ex. "pullback_ema20", "compression_breakout") — jamais renommée */
  strategyKey: string;
  strategyVersion: number;
  direction: 1 | -1;
  /** epoch ms — instant de détection effective */
  detectedAt: number;
  entry: EntryRule;
  /** Coût aller-retour en points de base */
  costBps: number;
  /** Contexte figé (score, figures, volume…) — audit seulement, jamais relu pour mesurer */
  context: Record<string, unknown>;
}

export type OutcomeStatusKey =
  | "PENDING"
  | "RESOLVED"
  | "INSUFFICIENT_DATA"
  | "NOT_TRIGGERED";

/** Résultat de la mesure pour UN horizon. Rendements et excursions en %. */
export interface OutcomeMeasure {
  horizon: OutcomeHorizon;
  status: OutcomeStatusKey;
  entryAt: number | null;
  entryPrice: number | null;
  exitAt: number | null;
  exitPrice: number | null;
  grossReturnPct: number | null;
  netReturnPct: number | null;
  /** Excursion favorable maximale (≥ 0) sur le chemin entrée → sortie */
  mfePct: number | null;
  /** Excursion défavorable maximale (≥ 0) sur le chemin entrée → sortie */
  maePct: number | null;
  /**
   * Rendement brut NON signé de la référence (SPY) sur le même intervalle.
   * Excès du signal = grossReturnPct − direction × benchmarkReturnPct.
   * null si la référence n'est pas fournie ou incomplète.
   */
  benchmarkReturnPct: number | null;
  /** Raison lisible (trou de données, hors séance, niveau jamais franchi…) */
  detail: string | null;
}
