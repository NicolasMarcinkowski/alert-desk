import { summarize } from "../outcomes/statistics";
import { parseReview } from "./analysis";

type Sample = {
  filterPassed: boolean | null;
  analysis: unknown;
  analyzedAt: Date | null;
  entryAt: Date;
  net: number;
};

// Même horizon et même prix d'entrée pour les sous-groupes. Un avis tardif
// reste consultable mais ne peut pas avoir servi à sélectionner le signal.
export function compare(rows: Sample[]) {
  const local = rows.filter((s) => s.filterPassed);
  const timely = local.filter((s) =>
    s.analyzedAt && s.analyzedAt < s.entryAt && parseReview(s.analysis)
  );
  const watch = timely.filter((s) => parseReview(s.analysis)?.verdict === "WATCH");
  const other = timely.filter((s) => parseReview(s.analysis)?.verdict !== "WATCH");
  return [
    { label: "Toutes les cassures", sample: rows },
    { label: "Filtre local favorable", sample: local },
    { label: "Dont avis IA à temps", sample: timely },
    { label: "IA · à surveiller", sample: watch },
    { label: "IA · attente ou écartées", sample: other },
  ].map(({ label, sample }) => ({ label, stats: summarize(sample.map((s) => s.net)) }));
}

// Chaque opportunité compte une fois, y compris si les deux variantes
// s'abstiennent. Les résultats proviennent tous du moteur commun.
export function compareNews(rows: Sample[]) {
  const pairs = rows.flatMap((row) => {
    if (!row.filterPassed || !row.analyzedAt || row.analyzedAt >= row.entryAt) return [];
    const data = row.analysis as { newsUsed?: number; withoutNews?: unknown; controlAt?: string } | null;
    if (!data?.newsUsed || !data.controlAt || !(Date.parse(data.controlAt) < row.entryAt.getTime())) return [];
    const primary = parseReview(data);
    const control = parseReview(data.withoutNews);
    if (!primary || !control) return [];
    return [{ withNews: primary.verdict === "WATCH", withoutNews: control.verdict === "WATCH", net: row.net }];
  });
  return {
    n: pairs.length,
    changed: pairs.filter((p) => p.withNews !== p.withoutNews).length,
    withNews: summarize(pairs.filter((p) => p.withNews).map((p) => p.net)),
    withoutNews: summarize(pairs.filter((p) => p.withoutNews).map((p) => p.net)),
    difference: summarize(pairs.map((p) => (Number(p.withNews) - Number(p.withoutNews)) * p.net)),
  };
}
