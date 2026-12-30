import type { Potential } from "./potential";

const usd = (n: number) => n.toFixed(2).replace(".", ",") + " $";

export function ideaNote(
  idea: { direction: "CALL" | "PUT"; symbol: string; targetSpot: number; stopSpot: number },
  author: string,
  study?: Potential | null
): string {
  const up = idea.direction === "CALL";
  const recent = study?.rows.find(r => r.recent.horizon === 5)?.recent;
  return [
    `${idea.symbol} · ${up ? "Hausse" : "Baisse"} du titre · ${author} à l’essai`,
    `Objectif ${usd(idea.targetSpot)} · Stop ${usd(idea.stopSpot)}`,
    study && recent?.n
      ? `${study.flag} · Sur 2 ans, objectif avant stop en 5 séances dans ${recent.first} cas sur ${recent.n}${recent.n < 30 ? " (peu de cas)" : ""}.`
      : "Historique insuffisant pour juger l’objectif.",
    "Aucun contrat d’option sélectionné. Aucun ordre passé.",
  ].join("\n");
}

export function ideaAlert(note: string, threshold: number, value: number, freshness: string) {
  const [title, ...details] = note.split("\n");
  return [title, `Seuil atteint ${usd(threshold)} · Cours ${usd(value)} (${freshness})`, ...details].join("\n");
}

/** Alertes déjà armées avant la v4. L'historique des idées reste intact. */
export function readableNote(note: string) {
  const match = /^Idée IA à l'essai \((Claude|Codex)\) : (call|put) ([A-Z.\-]+), objectif ([0-9]+(?:\.[0-9]+)?), stop ([0-9]+(?:\.[0-9]+)?)\. /.exec(note);
  if (!match) return note;
  return ideaNote({
    symbol: match[3], direction: match[2] === "call" ? "CALL" : "PUT",
    targetSpot: Number(match[4]), stopSpot: Number(match[5]),
  }, match[1]);
}
