/**
 * Spécialistes par titre — faux modèle du mode simulation (PUR).
 *
 * En simulation aucun modèle n'est appelé : ce faux modèle rend, pour chaque
 * tâche, un délai et une issue tirés de l'identité de la tâche (les mêmes à
 * chaque lecture). Ses « avis » ne veulent RIEN dire — ils servent à éprouver
 * les files, les délais, les baux et l'écran en séance réelle, et ne sont
 * jamais mêlés aux avis des vrais auteurs.
 */

import { createHash } from "node:crypto";

export type SimulatedOutcome =
  | { kind: "answer"; answer: unknown }
  | { kind: "failure"; error: string }
  /** Le lanceur ne répond jamais : la tâche finira « appel sans réponse » */
  | { kind: "silence" };

export interface SimulatedCall {
  delayMs: number;
  outcome: SimulatedOutcome;
}

export type SimulatedModel = (input: { provider: string; symbol: string; task: string }) => SimulatedCall;

export const SIMULATED_MODEL = "simulateur (aucun modèle appelé)";

/** Délai de 4 à 40 secondes ; une tâche sur vingt échoue, une sur vingt reste sans réponse. */
export const defaultModel: SimulatedModel = ({ provider, task }) => {
  const bytes = createHash("sha256").update(`${provider}:${task}`).digest();
  const delayMs = 4_000 + (bytes.readUInt16BE(0) % 36_001);
  const lot = bytes[2] % 20;
  if (lot === 0) return { delayMs, outcome: { kind: "failure", error: "délai dépassé (simulation)" } };
  if (lot === 1) return { delayMs, outcome: { kind: "silence" } };
  return {
    delayMs,
    outcome: {
      kind: "answer",
      answer: {
        decision: bytes[3] % 2 ? "SUIVRE" : "PASSER",
        reason: "Avis simulé, sans valeur.",
        risk: "Aucun modèle n'a été appelé.",
        facts: ["S"],
      },
    },
  };
};
