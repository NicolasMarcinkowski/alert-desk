/**
 * Opportunités — pilote d'avis IA au franchissement (PUR, aucune I/O).
 *
 * Trois modes séparés, choisis explicitement par `OPPORTUNITIES_AI_MODE` :
 *  - local      : suivi sans modèle. C'est le défaut, même si une clé existe :
 *                 aucun appel payant ne commence sans un choix de mode ;
 *  - avis       : un avis bref par événement ADMISSIBLE ;
 *  - experience : en plus, un second avis témoin sans actualités sur les
 *                 cassures publiques qui en ont (comparaison, lot 6).
 * Le seul fournisseur est la clé dédiée `OPPORTUNITIES_OPENAI_KEY`. Le lanceur
 * sur abonnement des idées IA consulte l'app toutes les cinq minutes : ce n'est
 * pas un mécanisme de réponse rapide, il ne sert pas ici (docs/opportunites.md).
 *
 * L'avis n'est jamais sur le chemin de l'alerte : la notification part au
 * contrôle à +1 min, la mesure est inscrite à la détection, et un avis reçu
 * hors délai n'est ni retenu ni appliqué après coup.
 *
 * Contrôlé dans test/checks/check-opportunity-advice.ts.
 */

import type { Detection } from "./detector";

export type AiMode = "local" | "avis" | "experience";

/** Plafonds initiaux du pilote — justifiés dans docs/opportunites.md, à relever en connaissance de cause. */
export const DEFAULT_DAILY_MAX = 30;
export const DEFAULT_MONTHLY_MAX = 400;
/** Plafond absolu, celui du calcul de coût d'`analysis.ts` : aucun réglage ne le dépasse. */
export const HARD_MONTHLY_MAX = 5_000;
export const HARD_DAILY_MAX = 500;
/** Attente maximale d'une réponse. Au-delà, la fiche reste sans avis. */
export const DEFAULT_TIMEOUT_MS = 8_000;
/** Un avis n'est demandé que si l'analyse commence dans ce délai après la détection. */
export const START_LIMIT_MS = 10_000;

export interface AiSettings {
  mode: AiMode;
  keyPresent: boolean;
  dailyMax: number;
  monthlyMax: number;
  timeoutMs: number;
  /** Pourquoi le mode est local alors qu'autre chose était peut-être attendu */
  note: string | null;
}

function bounded(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === "" || !/^\d+$/.test(raw.trim())) return fallback;
  return Math.min(max, Math.max(min, Number(raw.trim())));
}

/** Réglages du pilote lus dans l'environnement. Une valeur illisible rend le défaut, jamais plus. */
export function aiSettings(env: Record<string, string | undefined>): AiSettings {
  const keyPresent = Boolean(env.OPPORTUNITIES_OPENAI_KEY);
  const asked = (env.OPPORTUNITIES_AI_MODE ?? "").trim().toLowerCase();
  const wanted: AiMode = asked === "avis" || asked === "experience" ? asked : "local";
  const mode: AiMode = keyPresent ? wanted : "local";
  const note =
    mode !== "local"
      ? null
      : wanted !== "local"
        ? "mode demandé sans clé : aucun appel"
        : keyPresent
          ? "clé présente, mode non choisi : aucun appel (OPPORTUNITIES_AI_MODE=avis pour l’activer)"
          : null;
  return {
    mode,
    keyPresent,
    dailyMax: bounded(env.OPPORTUNITIES_AI_DAILY_MAX, DEFAULT_DAILY_MAX, 0, HARD_DAILY_MAX),
    monthlyMax: bounded(env.OPPORTUNITIES_AI_MONTHLY_MAX, DEFAULT_MONTHLY_MAX, 0, HARD_MONTHLY_MAX),
    timeoutMs: bounded(env.OPPORTUNITIES_AI_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 50, DEFAULT_TIMEOUT_MS),
    note,
  };
}

export const MODE_LABELS: Record<AiMode, string> = {
  local: "suivi local, sans modèle",
  avis: "avis ponctuel",
  experience: "expérience comparative (avis avec et sans actualités)",
};

/**
 * État de l'avis d'une fiche (`opportunities.analysis_state`).
 * OFF, SKIPPED, LATE et les deux LIMIT sont des appels ÉVITÉS : rien n'est parti.
 * TIMEOUT et ERROR sont des tentatives comptées dans les plafonds.
 */
export type AdviceState =
  | "OFF"
  | "SKIPPED"
  | "LATE"
  | "LIMIT_DAY"
  | "LIMIT_MONTH"
  | "PENDING"
  | "DONE"
  | "TIMEOUT"
  | "ERROR";

export const STATE_LABELS: Record<AdviceState | "LIMIT", string> = {
  OFF: "Désactivée",
  SKIPPED: "Non demandée · filtre local non favorable",
  LATE: "Non demandée · détection traitée trop tard",
  LIMIT_DAY: "Plafond du jour atteint",
  LIMIT_MONTH: "Plafond du mois atteint",
  LIMIT: "Quota atteint",
  PENDING: "En cours…",
  DONE: "Reçue",
  TIMEOUT: "Sans réponse dans le délai",
  ERROR: "Indisponible",
};

export type Eligibility =
  | { ask: true; control: boolean }
  | { ask: false; state: "OFF" | "SKIPPED" | "LATE" };

/**
 * Un avis est-il à demander pour cet événement ? Admissibles : une cassure
 * PUBLIQUE dont le filtre local est favorable, et une fiche PRIVÉE (son
 * titulaire a consenti à l'analyse de ses alertes). `control` : le second avis
 * témoin de l'expérience, jamais sur une fiche privée ni sans actualité.
 */
export function eligibility(input: {
  mode: AiMode;
  owner: string | null;
  filterPassed: Detection["filterPassed"];
  /** Temps écoulé depuis la détection au moment de demander */
  sinceDetectionMs: number;
  newsCount: number;
}): Eligibility {
  if (input.mode === "local") return { ask: false, state: "OFF" };
  if (input.owner === null && input.filterPassed !== true) return { ask: false, state: "SKIPPED" };
  if (input.sinceDetectionMs >= START_LIMIT_MS) return { ask: false, state: "LATE" };
  return {
    ask: true,
    control: input.mode === "experience" && input.owner === null && input.newsCount > 0,
  };
}

// ── Bilan du pilote ──────────────────────────────────────────

export interface AdviceRow {
  state: string;
  /** Délai détection → avis reçu (ms), pour un avis rendu */
  answerMs: number | null;
  /** Un avis est arrivé après le délai : jamais retenu */
  lateMs: number | null;
}

export interface AdviceReport {
  events: number;
  /** Avis rendus dans le délai */
  given: number;
  /** Appels évités, par raison : rien n'est parti vers le modèle */
  avoided: { local: number; filter: number; lateStart: number; dayLimit: number; monthLimit: number };
  /** Tentatives sans avis : comptées dans les plafonds */
  failed: { timeout: number; error: number };
  /** Réponses arrivées hors délai, non retenues */
  lateAnswers: number;
  pending: number;
  answer: { n: number; median: number; p95: number } | null;
}

/** Nombre d'avis, appels évités, échecs et délais — le compte rendu demandé avant toute activation réelle. */
export function adviceReport(rows: readonly AdviceRow[]): AdviceReport {
  const count = (...states: string[]) => rows.filter((r) => states.includes(r.state)).length;
  const times = rows
    .filter((r) => r.state === "DONE" && r.answerMs !== null && Number.isFinite(r.answerMs))
    .map((r) => r.answerMs as number)
    .sort((a, b) => a - b);
  const n = times.length;
  return {
    events: rows.length,
    given: count("DONE"),
    avoided: {
      local: count("OFF"),
      filter: count("SKIPPED"),
      lateStart: count("LATE"),
      dayLimit: count("LIMIT_DAY"),
      monthLimit: count("LIMIT_MONTH", "LIMIT"),
    },
    failed: { timeout: count("TIMEOUT"), error: count("ERROR") },
    lateAnswers: rows.filter((r) => r.lateMs !== null).length,
    pending: count("PENDING"),
    answer: n
      ? { n, median: (times[Math.floor((n - 1) / 2)] + times[Math.floor(n / 2)]) / 2, p95: times[Math.ceil(0.95 * n) - 1] }
      : null,
  };
}
