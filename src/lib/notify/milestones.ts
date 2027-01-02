/**
 * Notifications uniquement. Une marche ne déclenche jamais une vente.
 *
 * Paliers positifs : depuis la prime PAYÉE (prix vendeur à l'entrée) — c'est
 * le vrai résultat simulé. Paliers négatifs : depuis le prix ACHETEUR de la
 * cotation d'entrée. Mesurés depuis le vendeur, la seule fourchette payée à
 * l'achat annonçait « −25 % » sans que le marché ait bougé, et bloquait
 * ensuite le vrai −25 %. Acheteur d'entrée inconnu : aucun palier négatif.
 * Le résultat affiché sur la carte reste entrée vendeur → acheteur.
 */
export function premiumStep(entry: number, bid: number, entryBid: number | null): number {
  if (![entry, bid].every(Number.isFinite) || !(entry > 0 && bid > 0)) return 0;
  const gain = (bid / entry - 1) * 100;
  if (gain >= 0) {
    const level = [100, 50, 25].find(n => gain + 1e-8 >= n);
    return level ?? 0;
  }
  if (entryBid === null || !Number.isFinite(entryBid) || !(entryBid > 0)) return 0;
  const loss = (1 - bid / entryBid) * 100;
  const level = [75, 50, 25].find(n => loss + 1e-8 >= n);
  return level ? -level : 0;
}

export const stepName = (n: number) => (n > 0 ? "UP" : "DOWN") + Math.abs(n);
export const stepLabel = (n: number) => (n > 0 ? "🟢 +" : "🔴 ") + n + " %";

/**
 * Une carte en attente d'envoi peut-elle être remplacée par une carte plus
 * récente de la même position ? Seulement un palier : l'ouverture n'est jamais
 * remplacée (un palier attend qu'elle parte), la clôture non plus.
 */
export const canBeSuperseded = (stage: string) => stage !== "OPEN" && stage !== "CLOSE";

export function reachedOrPassed(stage: string, previous: string[]) {
  if (previous.includes("CLOSE")) return true;
  if (stage === "EXIT") return previous.includes("EXIT");
  if (previous.includes("EXIT")) return true;
  const side = stage.startsWith("UP") ? "UP" : "DOWN";
  const level = Number(stage.slice(side.length));
  return previous.some(s => s.startsWith(side) && Number(s.slice(side.length)) >= level);
}
