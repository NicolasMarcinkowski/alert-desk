import { summarize } from "../outcomes/statistics";
import { nyDay } from "../marketdata/ny-time";
import { REVIEW_MS } from "./pilot";
import { storedNews } from "./news";
import { MODEL, parseReview } from "./analysis";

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

// Protocole gelé dans docs/opportunites-protocole-v3.md.
// Les deux comparaisons portent sur des décisions prises AVANT l'entrée.
export const PROTOCOL = {
  days: 90, minPairs: 100, minSessions: 30, minCoverage: 0.8, maxShare: 0.25, z: 2.242,
} as const;

export function studyEnd(first: Date) {
  const day = nyDay(first.getTime());
  return new Date(Date.parse(day + "T00:00:00Z") + PROTOCOL.days * 86_400_000).toISOString().slice(0, 10);
}

export type Trial = {
  symbol: string;
  detectedAt: Date;
  filterPassed: boolean | null;
  analysisState: string;
  analysis: unknown;
  analyzedAt: Date | null;
  status: string;
  entryAt: Date | null;
  net: number | null;
};

type Pair = { session: string; symbol: string; net: number; primary: boolean; baseline: boolean };
type RecordData = {
  mode?: string; model?: string; newsUsed?: number; controlAt?: string;
  controlState?: string; withoutNews?: unknown;
};

function estimates(pairs: Pair[], eligible: number, complete: boolean) {
  const sessions = new Map<string, number>();
  const titles = new Map<string, number>();
  const n = pairs.length;
  const coverage = eligible ? n / eligible : 0;
  // Une abstention explicite donne 0. Aucune panne ni lacune n'entre ici.
  const differences = pairs.map(p => (Number(p.primary) - Number(p.baseline)) * p.net);
  const mean = summarize(differences)?.mean ?? null;
  pairs.forEach((p, i) => {
    sessions.set(p.session, (sessions.get(p.session) ?? 0) + differences[i] - (mean ?? 0));
    titles.set(p.symbol, (titles.get(p.symbol) ?? 0) + 1);
  });
  const g = sessions.size;
  const ss = [...sessions.values()].reduce((sum, v) => sum + v * v, 0);
  const radius = g > 1 ? PROTOCOL.z * Math.sqrt(g / (g - 1) * ss) / n : null;
  const interval = radius !== null && mean !== null ? { low: mean - radius, high: mean + radius } : null;
  const share = n ? Math.max(...titles.values()) / n : 0;
  const arm = (key: "primary" | "baseline") => ({
    perEvent: summarize(pairs.map(p => p[key] ? p.net : 0))?.mean ?? null,
    retained: summarize(pairs.filter(p => p[key]).map(p => p.net)),
  });
  const primary = arm("primary");
  let verdict = "Non concluant";
  if (complete && n >= PROTOCOL.minPairs && g >= PROTOCOL.minSessions && interval &&
      coverage >= PROTOCOL.minCoverage && share <= PROTOCOL.maxShare && primary.perEvent !== null) {
    if (interval.high <= 0 || primary.perEvent <= 0) verdict = "Critère non atteint";
    else if (interval.low > 0) verdict = "Gain exploratoire";
  }
  return {
    n, eligible, coverage, sessions: g, share, mean, interval, verdict, primary,
    baseline: arm("baseline"), changed: pairs.filter(p => p.primary !== p.baseline).length,
  };
}

export function pairedStudy(rows: Trial[], first: Date, now: number) {
  const end = studyEnd(first);
  const eligible = rows.filter(r => r.filterPassed === true && r.detectedAt >= first &&
    r.detectedAt.getTime() <= now && nyDay(r.detectedAt.getTime()) < end);
  const local: Pair[] = [], news: Pair[] = [];
  const excluded = { pending: 0, missing: 0, off: 0, limit: 0, failed: 0, late: 0, afterEntry: 0, controlFailed: 0, controlLate: 0, controlAfterEntry: 0 };
  let newsEligible = 0;
  for (const row of eligible) {
    const data = row.analysis as RecordData | null;
    const available = storedNews(data).length > 0;
    if (available) newsEligible++;
    const time = row.detectedAt.getTime();
    const beforeDeadline = (ms: number) => ms >= time && ms < time + REVIEW_MS;
    const afterEntry = (ms: number) => row.entryAt !== null && ms >= row.entryAt.getTime();
    const measured = row.status === "RESOLVED" && row.entryAt !== null && Number.isFinite(row.net);
    if (row.status === "PENDING") excluded.pending++;
    else if (!measured) excluded.missing++;

    const primary = parseReview(data);
    if (data?.mode !== "compare" || row.analysisState === "OFF") { excluded.off++; continue; }
    if (row.analysisState === "LIMIT") { excluded.limit++; continue; }
    if (row.analysisState === "LATE" || (row.analyzedAt && !beforeDeadline(row.analyzedAt.getTime()))) {
      excluded.late++;
      continue;
    }
    if (row.analysisState !== "DONE" || data.model !== MODEL || !primary || !row.analyzedAt) {
      excluded.failed++;
      continue;
    }
    if (afterEntry(row.analyzedAt.getTime())) { excluded.afterEntry++; continue; }
    const control = parseReview(data.withoutNews);
    const received = data.controlAt ? Date.parse(data.controlAt) : NaN;
    let validControl = false;
    if (available) {
      if (data.controlState === "LATE") excluded.controlLate++;
      else if (data.controlState !== "DONE" || !control || !(Number(data.newsUsed) > 0) ||
          !Number.isFinite(received)) excluded.controlFailed++;
      else if (!beforeDeadline(received)) excluded.controlLate++;
      else if (afterEntry(received)) excluded.controlAfterEntry++;
      else validControl = true;
    }
    if (!measured || row.net === null) continue;
    const pair = {
      session: nyDay(time), symbol: row.symbol, net: row.net,
      primary: primary.verdict === "WATCH", baseline: true,
    };
    local.push(pair);
    if (validControl && control) news.push({ ...pair, baseline: control.verdict === "WATCH" });
  }
  const complete = nyDay(now) >= end && excluded.pending === 0;
  return {
    start: nyDay(first.getTime()), end, complete, excluded,
    local: estimates(local, eligible.length, complete),
    news: estimates(news, newsEligible, complete),
  };
}
