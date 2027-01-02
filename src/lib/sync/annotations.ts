/**
 * Annotations du journal (stratégie, tags, notes, note sur 5) — fonctions
 * pures. Elles appartiennent à l'utilisateur : quand un trip est remplacé par
 * un autre au rebuild, elles suivent les exécutions (invariant 2).
 */

export interface Annotations {
  strategy: string | null;
  tags: string[];
  notes: string | null;
  rating: number | null;
}

/**
 * Plafond de tags de l'API du journal (`PATCH /api/round-trips/[id]`).
 * L'éditeur renvoie tous les tags à chaque enregistrement : un trip qui en
 * porterait davantage ne pourrait plus être annoté.
 */
export const MAX_TAGS = 10;

/**
 * Ce que l'héritier doit recevoir du trip qu'il remplace, ou `null` s'il n'y a
 * rien à reporter. Les annotations déjà posées sur l'héritier priment ; les
 * notes s'ajoutent, les tags s'unissent (ceux de l'héritier d'abord, dans la
 * limite de `MAX_TAGS`).
 */
export function inheritAnnotations(
  heir: Annotations,
  donor: Annotations
): Annotations | null {
  const notes =
    heir.notes && donor.notes && heir.notes !== donor.notes
      ? `${heir.notes}\n${donor.notes}`
      : (heir.notes ?? donor.notes);
  const merged: Annotations = {
    strategy: heir.strategy ?? donor.strategy,
    tags: [...new Set([...heir.tags, ...donor.tags])].slice(0, MAX_TAGS),
    notes,
    rating: heir.rating ?? donor.rating,
  };
  const unchanged =
    merged.strategy === heir.strategy &&
    merged.notes === heir.notes &&
    merged.rating === heir.rating &&
    merged.tags.length === heir.tags.length;
  return unchanged ? null : merged;
}

/** Écart maximal d'ouverture entre un trip vidé et celui qui en reprend la place. */
export const ORPHAN_HEIR_WINDOW_MS = 3 * 86_400_000;

/**
 * Héritier d'un trip annoté qui a perdu TOUTES ses exécutions sans qu'aucune ne
 * passe à un autre trip — cas d'un relevé Activity qui remplace les exécutions
 * intraday d'une fenêtre par les siennes, sous d'autres identifiants : le trip
 * du même sens ouvert le plus près, à trois jours au plus. `null` sinon : les
 * annotations ne sont jamais posées sur un trade sans rapport.
 */
export function nearestHeir(
  donor: { openedAt: number; direction: string },
  candidates: readonly { id: string; openedAt: number; direction: string }[],
  windowMs = ORPHAN_HEIR_WINDOW_MS
): string | null {
  let best: { id: string; gap: number } | null = null;
  for (const c of candidates) {
    if (c.direction !== donor.direction) continue;
    const gap = Math.abs(c.openedAt - donor.openedAt);
    if (gap > windowMs) continue;
    if (!best || gap < best.gap || (gap === best.gap && c.id < best.id)) best = { id: c.id, gap };
  }
  return best?.id ?? null;
}
