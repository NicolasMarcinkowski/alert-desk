/**
 * Escalier intraday — texte du message (PUR). Un seul message par escalier,
 * réécrit à chaque marche : l'état et le contrat en tête, la raison, ce qu'il
 * faudrait pour un multiple, puis une ligne par contrôle.
 */

import { contractLabel, movesLabel, type ContractIdea } from "@/lib/options/contract-idea";
import type { LevelKind, Stage } from "./machine";

export interface StairView {
  symbol: string;
  kind: LevelKind;
  direction: 1 | -1;
  level: number;
  stage: Stage;
  /** Cours à la formation et au franchissement, quand ces marches ont eu lieu */
  formingPrice: number | null;
  triggerPrice: number | null;
  checks: { afterMinutes: number; held: boolean; price: number; optionBid?: number | null }[];
  /** Contrat proposé ; `live` : prime reçue en direct (passerelle IBKR), sinon différée de 15 min */
  contract: (ContractIdea & { live: boolean }) | null;
}

const fr = (n: number) =>
  n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const STATUS: Record<Stage, string> = {
  FORMING: "EN FORMATION",
  TRIGGERED: "DÉCLENCHÉ",
  HELD: "TIENT",
  FAILED: "ÉCHOUÉ",
};

function levelName(kind: LevelKind, direction: 1 | -1): string {
  const side = direction > 0 ? "le plus haut" : "le plus bas";
  return kind === "OPENING" ? `${side} de l'ouverture` : `${side} de la veille`;
}

export function stairMessage(v: StairView): string {
  const { contract, symbol } = v;
  const head = contract
    ? `${contractLabel(symbol, contract)}${contract.live ? "" : " (~15 min)"}`
    : `${symbol} (contrat non coté)`;
  const name = `${levelName(v.kind, v.direction)} (${fr(v.level)})`;
  const reason =
    v.triggerPrice === null
      ? `${symbol} approche ${name.replace(/^le /, "du ")}, cours ${fr(v.formingPrice ?? v.level)}`
      : `${symbol} casse ${name} à ${fr(v.triggerPrice)}`;
  const moves = contract ? movesLabel(symbol, contract.moves) : "";
  const invalid =
    v.triggerPrice === null
      ? ""
      : `invalide si ${symbol} repasse ${v.direction > 0 ? "sous" : "au-dessus de"} ${fr(v.level)}`;
  const third = [moves, invalid].filter(Boolean).join(" · ");
  const checks = v.checks.map((c) => {
    const option =
      contract && c.optionBid
        ? ` · option ${c.optionBid.toFixed(2)}, soit ×${fr(c.optionBid / contract.ask)}`
        : "";
    return `+${c.afterMinutes} min : ${c.held ? "tient" : "échoué"} (${fr(c.price)})${option}`;
  });
  return [`${STATUS[v.stage]} · ${head} · à l'essai`, reason, third ? third.charAt(0).toUpperCase() + third.slice(1) : "", ...checks]
    .filter(Boolean)
    .join("\n");
}
