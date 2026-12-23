/**
 * Registre de TOUTES les règles évaluées par le scanner de clôture et jugées
 * par l'étude historique : le playbook (cinq règles à niveaux propres), les
 * règles systématiques et les figures en chandeliers (plan commun).
 * Une clé est définitive : elle identifie les signaux en base.
 */

import {
  donchian55,
  fadeSequence,
  pullbackEma20,
  putsDefensifs,
  rsi2Rebond,
} from "@/lib/setups/strategies";
import { detectorStrategy } from "./plan";
import {
  donchianReference,
  pullbackReference,
  putsReference,
  rsi2Reference,
} from "./reference-plans";
import { SYSTEMATIC_RULES } from "./systematic";
import type { CandleRule, PlanName, RuleDefinition } from "./types";

const PLAYBOOK_RULES: readonly RuleDefinition[] = [
  {
    key: "pullback_ema20",
    label: "Repli sur la moyenne 20 jours",
    theorem:
      "Dans une tendance haussière installée, un repli vers la moyenne des 20 derniers jours est une occasion d'acheter avant la reprise.",
    family: "tendance",
    direction: "CALL",
    plan: "PLAYBOOK",
    fn: pullbackEma20,
    reference: pullbackReference,
    referenceKind: "identique",
  },
  {
    key: "donchian_55",
    label: "Cassure du plus haut de 55 jours",
    theorem:
      "Une clôture au-dessus du plus haut des 55 derniers jours, sur un volume soutenu, lance un mouvement de plusieurs semaines.",
    family: "cassure",
    direction: "CALL",
    plan: "PLAYBOOK",
    fn: donchian55,
    reference: donchianReference,
    referenceKind: "approchée",
  },
  {
    key: "puts_defensifs",
    label: "Cassure baissière en marché baissier",
    theorem:
      "Sous sa moyenne 200 jours, un titre qui casse son plus bas récent continue de baisser.",
    family: "protection",
    direction: "PUT",
    plan: "PLAYBOOK",
    fn: putsDefensifs,
    reference: putsReference,
    referenceKind: "approchée",
  },
  {
    key: "rsi2_rebond",
    label: "Rebond après excès de baisse (RSI 2)",
    theorem:
      "Dans une tendance haussière, une chute brutale sur deux ou trois jours est suivie d'un rebond rapide.",
    family: "retour à la moyenne",
    direction: "CALL",
    plan: "PLAYBOOK",
    fn: rsi2Rebond,
    reference: rsi2Reference,
    referenceKind: "identique",
  },
  {
    key: "fade_sequence",
    label: "Contre-pied d'une série",
    theorem:
      "Après quatre clôtures d'affilée dans le même sens, le mouvement s'essouffle et repart dans l'autre sens.",
    family: "retour à la moyenne",
    direction: "MIXTE",
    plan: "PLAYBOOK",
    fn: fadeSequence,
    // L'objectif dépend de la série en cours : aucun plan équivalent hors signal.
    referenceKind: "aucune",
  },
];

function fromDetector(
  rule: CandleRule,
  plan: Exclude<PlanName, "PLAYBOOK">
): RuleDefinition {
  return {
    key: rule.key,
    label: rule.label,
    theorem: rule.theorem,
    family: rule.family,
    direction: rule.direction,
    plan,
    fn: detectorStrategy({ ...rule, plan }),
    // Le plan commun appliqué un jour quelconque EST la référence (cases partagées).
    referenceKind: "identique",
  };
}

/**
 * Assemble le registre. Les figures en chandeliers (Codex) prennent le plan
 * COURT, les règles systématiques le plan SUIVI. Refuse les clés en double.
 */
export function buildRegistry(
  candleRules: readonly CandleRule[]
): readonly RuleDefinition[] {
  const all = [
    ...PLAYBOOK_RULES,
    ...SYSTEMATIC_RULES.map((r) => fromDetector(r, "SUIVI")),
    ...candleRules.map((r) => fromDetector(r, "COURT")),
  ];
  const seen = new Set<string>();
  for (const rule of all) {
    if (seen.has(rule.key)) throw new Error(`Règle en double : ${rule.key}`);
    seen.add(rule.key);
  }
  return all;
}
