/**
 * Idées IA — contrôle des propositions du modèle (fonctions PURES).
 *
 * Le modèle propose, l'app dispose : chaque idée est vérifiée contre la photo
 * du marché avant d'exister. Règles FIGÉES avec `PROMPT_VERSION` (invariant 9 :
 * les retoucher, c'est ouvrir une nouvelle version, jugée depuis zéro).
 *
 * L'entrée se fait au franchissement d'un niveau DANS LE SENS de l'idée
 * (au-dessus pour un call, en dessous pour un put) : c'est la seule règle que
 * la mesure d'issue commune (`level_cross`) sait dater.
 */

import { isTradingDay } from "./calendar";
import type { SymbolSnapshot } from "./snapshot";

export const IDEA_RULES = {
  maxIdeas: 3,
  /** Distance de l'entrée à la dernière clôture, en ATR */
  minEntryAtr: 0.1,
  maxEntryAtr: 2,
  /** Distance du stop à l'entrée, en ATR */
  minStopAtr: 0.5,
  maxStopAtr: 3,
  /** Gain visé rapporté au risque, au minimum */
  minRewardRisk: 1,
  /** Séances pendant lesquelles l'entrée est surveillée */
  minValidDays: 1,
  maxValidDays: 5,
  /** Pas d'idée sur un titre qui publie dans ce délai (jours calendaires) */
  earningsBufferDays: 21,
  minThesisLength: 20,
  maxThesisLength: 300,
} as const;

export interface ProposedIdea {
  symbol: string;
  direction: "CALL" | "PUT";
  entryLevel: number;
  targetSpot: number;
  stopSpot: number;
  validDays: number;
  thesis: string;
}

export interface ValidIdea extends ProposedIdea {
  /** Dernier jour de bourse où l'entrée est surveillée (yyyy-mm-dd) */
  validUntil: string;
  spotAtCreation: number;
}

const DAY_MS = 86_400_000;
const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** `n` séances après `day`, selon le calendrier NYSE. */
export function addSessions(day: string, n: number): string {
  let ms = utc(day);
  for (let left = n; left > 0; ) {
    ms += DAY_MS;
    if (isTradingDay(new Date(ms).toISOString().slice(0, 10))) left--;
  }
  return new Date(ms).toISOString().slice(0, 10);
}

/** États du suivi (`idea_tracking`) qui ne sont pas encore une issue. */
export const UNRESOLVED_TRACKING = ["WAITING", "OPEN"] as const;

/**
 * Une idée tient-elle encore son titre pour son auteur ? Oui tant que son
 * entrée est surveillée (jusqu'à `validUntil`), et au-delà tant que le suivi
 * en direct n'est pas soldé : la position simulée peut être tenue jusqu'à cinq
 * séances après l'entrée, et l'option attendre sa revente. Une nouvelle idée
 * sur le même titre se superposerait à celle-là. (PROMPT_VERSION 5)
 */
export function ideaHoldsSymbol(
  idea: {
    validUntil: string;
    tracking: { origin: string; state: string; optionState: string } | null;
  },
  today: string
): boolean {
  if (idea.validUntil >= today) return true;
  const t = idea.tracking;
  if (!t || t.origin !== "LIVE") return false;
  const unresolved = (s: string) => (UNRESOLVED_TRACKING as readonly string[]).includes(s);
  return unresolved(t.state) || unresolved(t.optionState);
}

/** Raison du refus d'une idée, ou null si elle passe tous les contrôles. */
function refusal(idea: ProposedIdea, snap: SymbolSnapshot | undefined, today: string): string | null {
  const R = IDEA_RULES;
  if (!snap) return "titre hors de l'univers suivi";
  const { entryLevel: entry, targetSpot: target, stopSpot: stop } = idea;
  if (![entry, target, stop].every((v) => Number.isFinite(v) && v > 0)) return "niveaux invalides";
  if (!Number.isInteger(idea.validDays) || idea.validDays < R.minValidDays || idea.validDays > R.maxValidDays) {
    return `validité hors de ${R.minValidDays} à ${R.maxValidDays} séances`;
  }
  const up = idea.direction === "CALL";
  // Vrai si `a` est du côté favorable de `b` (au-dessus pour un call)
  const beyond = (a: number, b: number) => (up ? a > b : a < b);
  if (!beyond(entry, snap.close)) return "niveau d'entrée déjà franchi";
  const entryAtr = Math.abs(entry - snap.close) / snap.atr;
  if (entryAtr < R.minEntryAtr || entryAtr > R.maxEntryAtr) {
    return `entrée à ${entryAtr.toFixed(1)} ATR de la clôture (${R.minEntryAtr} à ${R.maxEntryAtr} attendus)`;
  }
  if (!beyond(entry, stop)) return "stop du mauvais côté de l'entrée";
  const stopAtr = Math.abs(entry - stop) / snap.atr;
  if (stopAtr < R.minStopAtr || stopAtr > R.maxStopAtr) {
    return `stop à ${stopAtr.toFixed(1)} ATR de l'entrée (${R.minStopAtr} à ${R.maxStopAtr} attendus)`;
  }
  if (!beyond(target, entry)) return "objectif du mauvais côté de l'entrée";
  const rewardRisk = Math.abs(target - entry) / Math.abs(entry - stop);
  if (rewardRisk < R.minRewardRisk) return `gain visé de ${rewardRisk.toFixed(1)} fois le risque (au moins ${R.minRewardRisk})`;
  if (!snap.etf) {
    if (snap.earnings === "inconnue") return "date de résultats inconnue";
    if (snap.earnings !== "aucune" && utc(snap.earnings) - utc(today) <= R.earningsBufferDays * DAY_MS) {
      return `résultats dans les ${R.earningsBufferDays} jours`;
    }
  }
  const thesis = idea.thesis.trim();
  if (thesis.length < R.minThesisLength || thesis.length > R.maxThesisLength) return "thèse trop courte ou trop longue";
  if (/https?:|www\./i.test(thesis)) return "thèse contenant un lien";
  return null;
}

/**
 * Trie les propositions : au plus `maxIdeas` idées, une par titre, aucune sur
 * un titre qui a déjà une idée ouverte (`ideaHoldsSymbol`). `today` = jour de bourse du passage,
 * compté comme première séance de validité.
 */
export function validateIdeas(
  proposed: readonly ProposedIdea[],
  ctx: { today: string; snapshots: ReadonlyMap<string, SymbolSnapshot>; openSymbols: ReadonlySet<string> }
): { kept: ValidIdea[]; rejected: { symbol: string; reason: string }[] } {
  const kept: ValidIdea[] = [];
  const rejected: { symbol: string; reason: string }[] = [];
  const taken = new Set(ctx.openSymbols);
  for (const raw of proposed) {
    const symbol = String(raw.symbol).trim().toUpperCase();
    const idea = { ...raw, symbol };
    const snap = ctx.snapshots.get(symbol);
    const reason =
      refusal(idea, snap, ctx.today) ??
      (taken.has(symbol) ? "idée déjà ouverte ou encore suivie sur ce titre" : null) ??
      (kept.length >= IDEA_RULES.maxIdeas ? `au-delà de ${IDEA_RULES.maxIdeas} idées` : null);
    if (reason) {
      rejected.push({ symbol, reason });
      continue;
    }
    taken.add(symbol);
    kept.push({
      ...idea,
      thesis: idea.thesis.trim(),
      validUntil: addSessions(ctx.today, idea.validDays - 1),
      spotAtCreation: snap!.close,
    });
  }
  return { kept, rejected };
}
