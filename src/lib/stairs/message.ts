/**
 * Escalier intraday — texte du message (PUR). Un seul message par escalier,
 * réécrit à chaque marche : l'état et le contrat en tête, la raison, ce qu'il
 * faudrait pour un multiple, puis une ligne par constat.
 */

import { contractLabel, movesLabel, type ContractIdea } from "@/lib/options/contract-idea";
import type { CloseReason, LevelKind, Stage } from "./machine";

export interface StairView {
  symbol: string;
  kind: LevelKind;
  direction: 1 | -1;
  level: number;
  stage: Stage;
  /** Cours à la formation et au franchissement, quand ces marches ont eu lieu */
  formingPrice: number | null;
  triggerPrice: number | null;
  checks: { afterMinutes: number; held: boolean; price: number; early?: boolean; optionBid?: number | null }[];
  /** Pourquoi l'escalier s'est arrêté sans verdict (état CLOSED) ; « interrupted » : l'app a redémarré */
  closedReason: CloseReason | "interrupted" | null;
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
  CLOSED: "SANS SUITE",
};

const CLOSED: Record<CloseReason | "interrupted", string> = {
  unseen: "Franchissement non constaté : le flux de cours a sauté à ce moment-là.",
  stale: "Suivi interrompu : plus de cours récent à l'heure du constat.",
  untriggered: "Niveau non franchi avant la dernière heure de séance.",
  interrupted: "Suivi interrompu : l'app a redémarré, la suite n'a pas été observée.",
};

function levelName(kind: LevelKind, direction: 1 | -1): string {
  const side = direction > 0 ? "le plus haut" : "le plus bas";
  return kind === "OPENING" ? `${side} de l'ouverture` : `${side} de la veille`;
}

export function stairMessage(v: StairView): string {
  const { contract, symbol } = v;
  const head = contract
    ? `${contractLabel(symbol, contract)}${contract.live ? " (LIVE)" : " (~15 min)"}`
    : `${symbol} · Titre seul · à l’essai · Aucun contrat coté`;
  const name = `${levelName(v.kind, v.direction)} (${fr(v.level)})`;
  const side = v.direction > 0 ? "sous" : "au-dessus de";
  const sideOfLevel = v.direction > 0 ? "sous le niveau" : "au-dessus du niveau";
  const reason =
    v.triggerPrice === null
      ? `${symbol} approche ${name.replace(/^le /, "du ")}, cours ${fr(v.formingPrice ?? v.level)}`
      : `${symbol} casse ${name} à ${fr(v.triggerPrice)}`;
  const moves = contract ? movesLabel(symbol, contract.moves) : "";
  const invalid =
    v.triggerPrice === null ? "" : `Scénario invalidé si ${symbol} clôture une minute ${side} ${fr(v.level)} $`;
  const third = [invalid, moves].filter(Boolean).join("\n");
  const checks = v.checks.map((c) => {
    const option =
      contract && c.optionBid
        ? // Yahoo : la prime a environ 15 min de retard sur le cours constaté — le dire, elle n'est pas de cet instant
          ` · Prime acheteur ${fr(c.optionBid)} $ (${contract.live ? "hors frais" : "cotée avec ~15 min de retard, hors frais"})`
        : "";
    const verdict = c.held ? "tient" : c.early ? `échoué, une minute a fini ${sideOfLevel}` : "échoué";
    return `+${c.afterMinutes} min : ${verdict} (${fr(c.price)})${option}`;
  });
  const closed = v.stage === "CLOSED" && v.closedReason ? [CLOSED[v.closedReason]] : [];
  return [
    `${STATUS[v.stage]} · ${head}`,
    reason,
    third ? third.charAt(0).toUpperCase() + third.slice(1) : "",
    ...checks,
    ...closed,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Ce que l'abonné détient déjà sur le titre : position réelle ou plan suivi ouvert. */
export interface Holding {
  /** Libellé court, ex. « CALL 190 · 16/01 (plan suivi) » */
  label: string;
  /** Sens de l'exposition : +1 à la hausse, -1 à la baisse */
  direction: 1 | -1;
}

/**
 * Ligne ajoutée au message d'un abonné qui détient déjà quelque chose sur le
 * titre (vide sinon). Un sens contraire à l'escalier est signalé en tête.
 */
export function holdingsLine(symbol: string, direction: 1 | -1, holdings: readonly Holding[]): string {
  if (!holdings.length) return "";
  const against = holdings.some((h) => h.direction !== direction);
  const list = holdings.map((h) => h.label).join(", ");
  return `${against ? "⚠️ Sens contraire à ce que tu détiens" : "Déjà ouvert"} sur ${symbol} : ${list}`;
}
