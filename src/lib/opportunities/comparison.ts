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
