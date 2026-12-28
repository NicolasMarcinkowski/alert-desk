/**
 * Message d'un signal du radar (PUR) — court, dans le format d'un appel
 * d'option : « QQQ 12/29 678C @ 1.85 », la raison en clair, puis ce qu'il
 * faudrait pour un multiple et ce qui invalide l'idée.
 * Toujours marqué « à l'essai » : aucune figure du radar n'a fait ses preuves.
 */

import type { ContractIdea } from "@/lib/options/contract-idea";

/** Ce que chaque figure veut dire, sans jargon. `up` : signal haussier. */
function plain(pattern: string, up: boolean, minutes: number): string {
  switch (pattern) {
    case "Cassure 20 bougies":
      return `casse son plus ${up ? "haut" : "bas"} des 20 dernières bougies de ${minutes} min`;
    case "Cassure ouverture":
      return `casse le plus ${up ? "haut" : "bas"} des 30 premières minutes`;
    case "Franchissement VWAP":
      return `repasse ${up ? "au-dessus de" : "sous"} son prix moyen du jour`;
    case "Sortie de compression":
      return `sort par le ${up ? "haut" : "bas"} d'une fourchette étroite`;
    case "Drapeau haussier":
      return "repart après une courte pause dans sa hausse";
    case "Double sommet":
      return "bute deux fois sur le même niveau";
    case "Englobante":
      return "bougie qui efface la précédente";
    case "Marteau":
      return "rejette ses plus bas (longue mèche basse)";
    case "Étoile filante":
      return "rejette ses plus hauts (longue mèche haute)";
    case "Étoile du matin":
      return "se retourne en trois bougies après une baisse";
    default:
      return pattern.toLowerCase();
  }
}

const fr = (n: number, digits: number) =>
  n.toLocaleString("fr-FR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** « 12/29 » : mois/jour, comme sur les tickets d'options américains. */
const shortExpiry = (expiry: string) => `${expiry.slice(5, 7)}/${expiry.slice(8, 10)}`;

export function radarMessage(input: {
  symbol: string;
  direction: number;
  patterns: readonly string[];
  minutes: number;
  price: number;
  volume: number;
  /** Niveau du titre qui invalide l'idée (bas de la bougie du signal pour une hausse) */
  invalid: number | null;
  contract: ContractIdea | null;
}): string {
  const up = input.direction > 0;
  const { contract } = input;
  const head = contract
    ? `${input.symbol} ${shortExpiry(contract.expiry)} ${contract.strike}${contract.right === "CALL" ? "C" : "P"} @ ${contract.ask.toFixed(2)} (~15 min)`
    : `${input.symbol} ${up ? "hausse" : "baisse"} à ${fr(input.price, 2)} $ (contrat non coté)`;
  const why = `${capital(input.patterns.map((p) => plain(p, up, input.minutes)).join(" et "))}, volume ×${fr(input.volume, 1)}`;
  // « ×2 si QQQ +0,6 %, ×3 si +1,1 % dans l'heure » : le titre n'est nommé qu'une fois
  const reachable = (contract?.moves ?? []).filter((m) => m.pct !== null);
  const moves = reachable.length
    ? [
        reachable
          .map(
            (m, i) =>
              `×${m.multiple} si ${i === 0 ? `${input.symbol} ` : ""}${m.pct! > 0 ? "+" : "−"}${fr(Math.abs(m.pct!), 1)} %`
          )
          .join(", ") + " dans l'heure",
      ]
    : [];
  const invalid =
    input.invalid === null ? [] : [`invalide ${up ? "sous" : "au-dessus de"} ${fr(input.invalid, 2)}`];
  return [`${head} · à l'essai`, why, capital([...moves, ...invalid].join(" · "))]
    .filter(Boolean)
    .join("\n");
}
