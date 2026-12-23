/**
 * CONTRAT du lot 3 « recommandations » (convenu Claude ↔ Codex, 23 déc. 2026).
 *
 * Une RÈGLE est une fonction pure sur bougies JOURNALIÈRES. Toutes les règles —
 * les cinq du playbook, les règles systématiques et les figures en chandeliers
 * — prennent la même forme (`StrategyFn` → `SetupSignal`), sont rejouées par le
 * même simulateur (`lib/setups/replay.ts`) sur dix ans d'historique, et jugées
 * par le même protocole figé AVANT de voir les chiffres :
 *
 *  - un seul signal ouvert par règle et par titre (pas de chevauchement) ;
 *  - issue en R, nette de coûts ;
 *  - référence = entrée un jour QUELCONQUE sur le même titre, dans le même
 *    sens, dans le même régime, avec le même plan (notre univers est fait de
 *    gagnants : sans elle, toute figure haussière « marche ») ;
 *  - les deux dernières années sont un échantillon final INTACT ;
 *  - tests multiples corrigés (Benjamini-Hochberg à 5 %).
 */

import type { Bar } from "@/lib/marketdata/bars";
import type { StrategyFn } from "@/lib/setups/strategies";

export type RuleFamily =
  | "chandelier"
  | "cassure"
  | "tendance"
  | "retour à la moyenne"
  | "protection";

export type RuleDirection = "CALL" | "PUT";

/**
 * Plans de sortie FIGÉS, communs à toutes les règles « détecteur » :
 *  - COURT : stop 1,5 ATR, objectif 3 ATR, sortie au bout de 10 séances
 *    (chandeliers, retours à la moyenne) ;
 *  - SUIVI : stop 2 ATR, objectif 4 ATR, sortie au bout de 20 séances
 *    (cassures, tendance) ;
 *  - PLAYBOOK : les cinq règles historiques gardent leurs propres niveaux.
 */
export type PlanName = "COURT" | "SUIVI" | "PLAYBOOK";

/**
 * Figure sur bougies journalières — écrite par Codex (`lib/rules/candles.ts`).
 * Une règle par sens. `detect` est PURE et CAUSALE : elle ne lit que `bars`,
 * dont le dernier élément est la séance du signal (close).
 */
export interface CandleRule {
  /** Clé stable en snake_case — jamais renommée (elle identifie les signaux en base). */
  key: string;
  label: string;
  /** Ce que la figure prétend annoncer, en une phrase sans jargon. */
  theorem: string;
  family: RuleFamily;
  direction: RuleDirection;
  /** Nombre minimal de bougies pour que `detect` ait un sens. */
  minBars: number;
  /** true si la figure est complète sur la DERNIÈRE bougie de `bars`. */
  detect(bars: Bar[]): boolean;
}

/**
 * Qualité de la référence « même plan un jour quelconque » d'une règle :
 *  - identique : mêmes niveaux que la règle (seule qualité qui permet de valider) ;
 *  - approchée : plan ancré sur la clôture faute de niveau hors signal ;
 *  - aucune : plan non reproductible hors signal → avantage non mesurable.
 */
export type ReferenceKind = "identique" | "approchée" | "aucune";

/** Règle complète du registre : identité, explication, plan et fonction d'évaluation. */
export interface RuleDefinition {
  key: string;
  label: string;
  theorem: string;
  family: RuleFamily;
  /** MIXTE = émet dans les deux sens selon le cas. */
  direction: RuleDirection | "MIXTE";
  plan: PlanName;
  fn: StrategyFn;
  /**
   * Le même plan d'exécution SANS les filtres de la règle (voir
   * reference-plans.ts). Absent pour les règles « détecteur » : leur plan
   * commun est déjà leur référence.
   */
  reference?: StrategyFn;
  referenceKind: ReferenceKind;
}

export type RuleVerdict = "VALIDEE" | "EN_OBSERVATION" | "NON_CONCLUANTE";

/** Statistiques d'un échantillon de trades résolus (R nets de coûts). */
export interface SampleStat {
  n: number;
  /** Jours de signal distincts. */
  sessions: number;
  expectancyR: number | null;
  /** Part des trades à R net > 0, avec son intervalle de Wilson à 95 %. */
  winRate: number | null;
  wilsonLow: number | null;
  wilsonHigh: number | null;
  /** Référence : entrée un jour quelconque (même titre, sens, régime, plan). */
  baselineR: number | null;
  /** Avantage = espérance − référence. */
  edgeR: number | null;
  /** Test en grappes par séance de l'avantage. */
  tStat: number | null;
  pValue: number | null;
}

/** Rendement à horizon fixe depuis l'ouverture suivante, net de coûts, en %. */
export interface HorizonStat {
  n: number;
  meanNetPct: number | null;
  winRate: number | null;
  /** Écart avec un jour quelconque du même titre, dans le même sens. */
  edgePct: number | null;
  /** Écart avec le SPY sur les mêmes dates, orienté dans le sens du signal. */
  excessSpyPct: number | null;
}

/** Résultat complet de l'étude d'une règle — stocké tel quel dans `rule_studies.payload`. */
export interface RuleStudy {
  key: string;
  label: string;
  theorem: string;
  family: RuleFamily;
  /** MIXTE = la règle émet dans les deux sens selon le cas. */
  direction: RuleDirection | "MIXTE";
  plan: { name: PlanName; description: string };
  /** Bornes de l'étude (yyyy-mm-dd) et début de l'échantillon final intact. */
  from: string;
  to: string;
  holdoutFrom: string;
  symbols: number;
  /** Signaux émis / annulés avant l'entrée / encore ouverts à la fin des données. */
  signals: number;
  cancelled: number;
  open: number;
  /** Durée moyenne d'un trade en séances. */
  avgDays: number | null;
  development: SampleStat;
  holdout: SampleStat;
  overall: SampleStat;
  horizons: Record<"1d" | "5d" | "20d", HorizonStat>;
  byRegime: {
    regime: string;
    n: number;
    expectancyR: number | null;
    edgeR: number | null;
  }[];
  /** Qualité de la référence utilisée, et nombre de signaux où elle s'écarte du plan réel. */
  reference: ReferenceKind;
  referenceMismatches: number;
  /** Significatif après correction de Benjamini-Hochberg (échantillon de développement). */
  significant: boolean;
  verdict: RuleVerdict;
  /** Pourquoi ce verdict, en clair — une phrase par critère non rempli. */
  reasons: string[];
  /** Rang parmi les règles validées puis en observation, par avantage décroissant. */
  rank: number | null;
  computedAt: string;
  /** Depuis quand la règle porte ce verdict sans interruption (posé par store.ts). */
  verdictSince?: string;
}

/** Preuve figée sur un signal recommandé (colonne `setups.evidence`). */
export interface Evidence {
  ruleKey: string;
  label: string;
  verdict: RuleVerdict;
  rank: number | null;
  n: number;
  expectancyR: number | null;
  winRate: number | null;
  edgeR: number | null;
  studiedTo: string;
}
