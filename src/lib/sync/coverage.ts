/**
 * Périodes couvertes par les relevés Activity importés — fonctions pures.
 *
 * Un relevé est autoritaire sur sa fenêtre [fromDate, toDate]. Si deux relevés
 * successifs ne se touchent pas, les trades de l'intervalle n'ont jamais été
 * importés : le journal a un trou, que rien d'autre ne signale (la dérive de
 * quantité ne voit pas un aller-retour fait dans l'intervalle).
 *
 * Dates au format yyyy-mm-dd, bornes incluses.
 */

export interface CoveragePeriod {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;
const isoDay = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

/** Par défaut : lundi à vendredi. Un jour férié isolé compte donc comme un jour de bourse. */
export function isWeekday(iso: string): boolean {
  const d = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return d !== 0 && d !== 6;
}

/** Lecture tolérante de la colonne JSON `activity_coverage`. */
export function parseCoverage(value: unknown): CoveragePeriod[] {
  if (!Array.isArray(value)) return [];
  const periods: CoveragePeriod[] = [];
  for (const item of value) {
    const from = (item as { from?: unknown } | null)?.from;
    const to = (item as { to?: unknown } | null)?.to;
    if (
      typeof from === "string" &&
      typeof to === "string" &&
      ISO_DAY.test(from) &&
      ISO_DAY.test(to) &&
      from <= to
    ) {
      periods.push({ from, to });
    }
  }
  return mergeCoverage(periods);
}

/** Trie et fusionne les périodes qui se chevauchent ou se suivent au jour près. */
export function mergeCoverage(periods: CoveragePeriod[]): CoveragePeriod[] {
  const sorted = [...periods].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const merged: CoveragePeriod[] = [];
  for (const p of sorted) {
    const last = merged[merged.length - 1];
    if (last && dayNumber(p.from) <= dayNumber(last.to) + 1) {
      if (p.to > last.to) last.to = p.to;
    } else {
      merged.push({ from: p.from, to: p.to });
    }
  }
  return merged;
}

export function addCoverage(
  periods: CoveragePeriod[],
  added: CoveragePeriod
): CoveragePeriod[] {
  return mergeCoverage([...periods, added]);
}

/**
 * Intervalles non couverts entre deux périodes, quand ils contiennent au moins
 * un jour de bourse (un week-end entre deux relevés n'est pas un trou).
 */
export function coverageGaps(
  periods: CoveragePeriod[],
  isTradingDay: (iso: string) => boolean = isWeekday
): CoveragePeriod[] {
  const merged = mergeCoverage(periods);
  const gaps: CoveragePeriod[] = [];
  for (let i = 1; i < merged.length; i++) {
    const start = dayNumber(merged[i - 1].to) + 1;
    const end = dayNumber(merged[i].from) - 1;
    for (let d = start; d <= end; d++) {
      if (isTradingDay(isoDay(d))) {
        gaps.push({ from: isoDay(start), to: isoDay(end) });
        break;
      }
    }
  }
  return gaps;
}

/** « du 18 au 22 déc. 2026 » / « le 18 déc. 2026 » — pour les avertissements. */
export function describePeriod(period: CoveragePeriod): string {
  const fmt = (iso: string, withYear: boolean) =>
    new Intl.DateTimeFormat("fr-FR", {
      day: "numeric",
      month: "short",
      ...(withYear ? { year: "numeric" } : {}),
      timeZone: "UTC",
    }).format(new Date(`${iso}T00:00:00Z`));
  if (period.from === period.to) return `le ${fmt(period.from, true)}`;
  const sameYear = period.from.slice(0, 4) === period.to.slice(0, 4);
  return `du ${fmt(period.from, !sameYear)} au ${fmt(period.to, true)}`;
}
