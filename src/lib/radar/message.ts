/** Radar · mouvement du titre et scénario de prime distincts. */
import { contractLabel, movesLabel, type ContractIdea } from "@/lib/options/contract-idea";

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
    ? contractLabel(input.symbol, contract) + " (~15 min)"
    : `${input.symbol} · ${up ? "Hausse" : "Baisse"} du titre · à l’essai · Aucun contrat coté`;
  const why = capital(input.patterns.map(p => plain(p, up, input.minutes)).join(" et "));
  const volume = input.volume > 0 ? ` · Volume ${fr(input.volume, 1)} fois la moyenne à cette heure` : "";
  return [
    head,
    `${input.symbol} à ${fr(input.price, 2)} $ (FIGÉ) · ${why}${volume}`,
    input.invalid === null ? "" : `Scénario invalidé si ${input.symbol} passe ${up ? "sous" : "au-dessus de"} ${fr(input.invalid, 2)} $`,
    contract ? movesLabel(input.symbol, contract.moves) : "",
  ].filter(Boolean).join("\n");
}

/** Un signal par carte Discord. La prime est indicative, aucun ordre exécuté. */
export function radarCard(input: Parameters<typeof radarMessage>[0], detected: Date) {
  const { symbol, contract, price, invalid, minutes, patterns, volume } = input;
  const up = input.direction > 0;
  const side = up ? "Hausse" : "Baisse";
  const title = contract
    ? `${symbol} · ${contract.right} ${fr(contract.strike, 2)} $ · ${contract.expiry.split("-").reverse().join("/")} @ ${fr(contract.ask, 2)} $`
    : `${symbol} · ${side} du titre`;
  const premium = contract
    ? `Vendeur ~15 min · ${fr(contract.ask * 100, 0)} $ par contrat hors frais`
    : "Aucun contrat coté";
  const stop = invalid === null ? "" : ` · Invalide ${up ? "sous" : "au-dessus de"} **${fr(invalid, 2)} $**`;
  const why = [...patterns, volume > 0 ? `Volume ×${fr(volume, 1)}` : ""].filter(Boolean).join(" · ");
  return {
    title,
    description: [premium, `${symbol} ${fr(price, 2)} $ (FIGÉ)${stop}`, why].filter(Boolean).join("\n"),
    color: up ? 0x4299ed : 0xe9a33b,
    footer: { text: `Signal Radar · ${side} · ${minutes} min · À l’essai` },
    timestamp: detected.toISOString(),
  };
}
