/** Mise en forme de la preuve d'une règle — PUR, partagé notification et pages. */

import type { Evidence } from "./types";

const r = (v: number | null): string =>
  v === null
    ? "—"
    : v.toLocaleString("fr-FR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        signDisplay: "exceptZero",
      }) + " R";

/** « Règle n° 1 du classement · 1 278 cas sur dix ans · 57 % de gagnants · +0,20 R par trade, +0,11 R de mieux qu'une entrée quelconque ». */
export function formatEvidence(ev: Evidence): string {
  const parts = [
    ev.rank !== null ? `Règle n° ${ev.rank} du classement` : ev.label,
    `${ev.n.toLocaleString("fr-FR")} cas sur dix ans`,
  ];
  if (ev.winRate !== null) parts.push(`${Math.round(ev.winRate * 100)} % de gagnants`);
  if (ev.expectancyR !== null) {
    parts.push(
      `${r(ev.expectancyR)} par trade` +
        (ev.edgeR !== null ? `, ${r(ev.edgeR)} de mieux qu'une entrée quelconque` : "")
    );
  }
  return parts.join(" · ");
}
