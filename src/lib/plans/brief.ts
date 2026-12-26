/**
 * Brief du matin — construction PURE du résumé envoyé avant l'ouverture US et
 * affiché sur l'accueil : annonces macro proches, plans ouverts, échéances
 * proches, dates limites, risque engagé. Aucune ligne s'il n'y a rien à dire.
 */

import { formatPct } from "@/lib/utils/format";
import { BROKER_ORDERS_BELOW_DTE } from "./plan";
import { CONTRACT_SIZE } from "./risk";

export interface BriefPlan {
  label: string;
  symbol: string;
  quantity: number;
  /** Prime payée, par action */
  entryPremium: number;
  targetSpot: number | null;
  stopSpot: number | null;
  /** Dernier cours du sous-jacent, null si inconnu */
  last: number | null;
  /** Jours calendaires avant l'échéance */
  dte: number;
  exitByDue: boolean;
}

export interface BriefInput {
  plans: BriefPlan[];
  /** Options du portefeuille (positions importées ou saisies) */
  positions: { label: string; dte: number }[];
  /** Capital de référence en devise de base, null si non renseigné */
  capital: number | null;
  /** Taux devise des options → devise de base */
  fxToBase: number;
  maxOpenPlans: number;
  /** Annonces macro à venir d'ici la fin de la prochaine séance, heure de Paris (« inflation US jeu. 14:30 ») */
  macro: string[];
}

export interface BriefLine {
  key: "macro" | "plans" | "expirations" | "deadlines" | "risk";
  /** Libellé court (Telegram et accueil) */
  label: string;
  text: string;
}

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;

/** Niveau de sortie le plus proche du cours, tous plans confondus. */
function nearestLevel(plans: BriefPlan[]): string | null {
  let best: { symbol: string; pct: number; name: string } | null = null;
  for (const p of plans) {
    if (p.last === null || p.last <= 0) continue;
    for (const [level, name] of [
      [p.targetSpot, "objectif"],
      [p.stopSpot, "stop"],
    ] as const) {
      if (level === null) continue;
      const pct = Math.abs((level - p.last) / p.last) * 100;
      if (!best || pct < best.pct) best = { symbol: p.symbol, pct, name };
    }
  }
  return best ? `${best.symbol} à ${formatPct(best.pct)} de son ${best.name}` : null;
}

export function buildBrief(input: BriefInput): BriefLine[] {
  const { plans } = input;
  const lines: BriefLine[] = [];

  if (input.macro.length > 0) {
    lines.push({
      key: "macro",
      label: "Macro",
      text: `${input.macro.join(" · ")} (heure de Paris)`,
    });
  }

  if (plans.length > 0) {
    const nearest = nearestLevel(plans);
    lines.push({
      key: "plans",
      label: "Plans",
      text: `${plural(plans.length, "ouvert")}${nearest ? ` · ${nearest}` : ""}`,
    });
  }

  // Un plan et sa position importée désignent le même contrat : un seul libellé
  const soon = new Map<string, number>();
  for (const e of [...plans, ...input.positions]) {
    if (e.dte >= 0 && e.dte < BROKER_ORDERS_BELOW_DTE) soon.set(e.label, e.dte);
  }
  if (soon.size > 0) {
    const [first, ...rest] = [...soon.entries()].sort((a, b) => a[1] - b[1]);
    lines.push({
      key: "expirations",
      label: "Échéances",
      text: `${soon.size} sous ${BROKER_ORDERS_BELOW_DTE} jours · ${first[0]}${
        rest.length ? ` et ${plural(rest.length, "autre")}` : ""
      }`,
    });
  }

  const due = plans.filter((p) => p.exitByDue);
  if (due.length > 0) {
    lines.push({
      key: "deadlines",
      label: "Limites",
      text: `date limite atteinte · ${due.map((p) => p.label).join(", ")}`,
    });
  }

  if (plans.length > 0) {
    const outlay = plans.reduce(
      (sum, p) => sum + p.entryPremium * CONTRACT_SIZE * p.quantity,
      0
    );
    const engaged =
      input.capital !== null && input.capital > 0
        ? ` · ${formatPct(((outlay * input.fxToBase) / input.capital) * 100)} du capital engagé`
        : "";
    lines.push({
      key: "risk",
      label: "Risque",
      text: `${plural(plans.length, "plan")} sur ${input.maxOpenPlans} autorisés${engaged}`,
    });
  }

  return lines;
}

/** Texte du message de notification. */
export function briefMessage(lines: BriefLine[]): string {
  return ["ALERT DESK — Brief du matin", ...lines.map((l) => `${l.label} : ${l.text}`)].join("\n");
}
