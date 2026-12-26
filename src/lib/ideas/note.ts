/** Idées IA — libellés partagés (PUR). */

/** Consigne ajoutée au message de l'alerte d'entrée d'une idée. */
export function ideaNote(
  idea: {
    direction: "CALL" | "PUT";
    symbol: string;
    targetSpot: number;
    stopSpot: number;
    thesis: string;
  },
  author: string
): string {
  const kind = idea.direction === "CALL" ? "call" : "put";
  return `Idée IA à l'essai (${author}) : ${kind} ${idea.symbol}, objectif ${idea.targetSpot}, stop ${idea.stopSpot}. ${idea.thesis}`;
}
