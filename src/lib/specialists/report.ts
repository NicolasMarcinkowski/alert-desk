/**
 * Spécialistes par titre — bilan du pilote (PUR).
 *
 * Hypothèse mesurée : sur les MÊMES événements, filtrer le Radar avec l'avis
 * d'un auteur améliore le rendement net moyen à une heure par événement.
 *
 * La référence est l'issue Radar en direct à 1 h du même signal, telle que la
 * mesure le laboratoire (`signal_outcomes`) : aucun second calcul de prix
 * n'existe ici. Pour chaque avis reçu à temps, le filtre vaut le net du Radar
 * si l'auteur dit SUIVRE et zéro s'il dit PASSER ; l'écart apparié est donc
 * nul pour SUIVRE et l'opposé du net du Radar pour PASSER. Les pannes sortent
 * du calcul principal — leur fréquence est publiée, avec un second bilan où un
 * avis manquant laisse passer le Radar.
 *
 * Aucun classement n'est lisible sur quelques cas : tant que les effectifs du
 * protocole ne sont pas atteints, le verdict reste « effectif insuffisant ».
 */

import { summarize } from "@/lib/outcomes/statistics";
import type { Decision } from "./answer";
import { PROTOCOL } from "./protocol";
import type { TaskState } from "./queue";

export interface ReportRow {
  eventId: string;
  day: string;
  symbol: string;
  provider: string;
  promptVersion: number;
  state: TaskState;
  decision: Decision | null;
  /** Net du Radar en direct à 1 h sur ce signal (%), null tant qu'il n'est pas mesuré */
  radarNetPct: number | null;
}

export interface Interval {
  mean: number;
  /** Bornes à 95 % par rééchantillonnage des séances ; null avec moins de deux séances */
  low: number | null;
  high: number | null;
}

export type Verdict =
  | "effectif_insuffisant"
  | "couverture_insuffisante"
  | "incertain"
  | "defavorable"
  | "favorable";

export const VERDICT_LABELS: Record<Verdict, string> = {
  effectif_insuffisant: "effectif insuffisant, rien à conclure",
  couverture_insuffisante: "trop d'avis manquants : régler d'abord la technique",
  incertain: "résultat incertain, l'écart peut être nul",
  defavorable: "écart défavorable : suspendre cette version",
  favorable: "écart favorable : à confirmer sur de nouvelles séances",
};

export interface GroupReport {
  provider: string;
  promptVersion: number;
  /** null : tous titres confondus */
  symbol: string | null;
  /** Événements admis où cet auteur était attendu */
  candidates: number;
  /** Tâches encore en file ou en cours */
  pending: number;
  onTime: number;
  abstentions: number;
  positions: number;
  late: number;
  refused: number;
  unavailable: number;
  /** Avis à temps rapportés aux tâches closes */
  coverage: number | null;
  /** Avis à temps dont l'issue Radar est mesurée */
  measurable: number;
  sessions: number;
  /** Positions simulées (SUIVRE) mesurées */
  followed: {
    n: number;
    wins: number;
    rate: number;
    low: number;
    high: number;
    mean: number;
    median: number;
    worst: number;
  } | null;
  /** Net moyen par événement, sur les mêmes événements mesurés */
  radarMean: number | null;
  filterMean: number | null;
  /** Écart apparié filtre − Radar */
  gap: Interval | null;
  /** Second bilan : un avis manquant laisse passer le Radar */
  gapIfMissingFollows: Interval | null;
}

const LATE: readonly TaskState[] = ["LATE", "EXPIRED", "LOST"];
const UNAVAILABLE: readonly TaskState[] = ["FAILED", "UNAVAILABLE", "BUDGET", "CANCELLED"];
const OPEN: readonly TaskState[] = ["QUEUED", "RUNNING"];

/** Générateur déterministe : le même bilan donne les mêmes bornes à chaque lecture. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BOOTSTRAP_DRAWS = 2000;
const BOOTSTRAP_SEED = 20270101;

/**
 * Moyenne et intervalle à 95 % par rééchantillonnage des SÉANCES (les signaux
 * d'une même séance ne sont pas indépendants : on tire des séances entières).
 */
export function sessionInterval(values: readonly { day: string; value: number }[]): Interval | null {
  if (!values.length) return null;
  // Lignes triées avant toute somme : ni le tirage ni les arrondis ne dépendent de l'ordre de lecture
  const ordered = [...values].sort((a, b) => a.day.localeCompare(b.day) || a.value - b.value);
  const days = new Map<string, { sum: number; n: number }>();
  for (const { day, value } of ordered) {
    const d = days.get(day) ?? { sum: 0, n: 0 };
    d.sum += value;
    d.n += 1;
    days.set(day, d);
  }
  const sessions = [...days.values()];
  const mean = sessions.reduce((s, d) => s + d.sum, 0) / ordered.length;
  if (sessions.length < 2) return { mean, low: null, high: null };
  const random = mulberry32(BOOTSTRAP_SEED);
  const means: number[] = [];
  for (let draw = 0; draw < BOOTSTRAP_DRAWS; draw++) {
    let sum = 0;
    let n = 0;
    for (let i = 0; i < sessions.length; i++) {
      const pick = sessions[Math.floor(random() * sessions.length)];
      sum += pick.sum;
      n += pick.n;
    }
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  const at = (q: number) => means[Math.min(means.length - 1, Math.max(0, Math.ceil(q * means.length) - 1))];
  return { mean, low: at(0.025), high: at(0.975) };
}

function group(
  rows: readonly ReportRow[],
  provider: string,
  promptVersion: number,
  symbol: string | null
): GroupReport {
  const answered = rows.filter((r) => r.state === "ANSWERED" && r.decision !== null);
  const measured = answered.filter(
    (r): r is ReportRow & { radarNetPct: number } => r.radarNetPct !== null && Number.isFinite(r.radarNetPct)
  );
  const followed = measured.filter((r) => r.decision === "SUIVRE").map((r) => r.radarNetPct);
  const stats = summarize(followed);
  const pending = rows.filter((r) => OPEN.includes(r.state)).length;
  const closed = rows.length - pending;
  const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
  // Tout événement dont le Radar est mesuré, avis reçu ou non : sans avis, on suit le Radar (écart nul)
  const all = rows.filter(
    (r): r is ReportRow & { radarNetPct: number } =>
      !OPEN.includes(r.state) && r.radarNetPct !== null && Number.isFinite(r.radarNetPct)
  );
  return {
    provider,
    promptVersion,
    symbol,
    candidates: rows.length,
    pending,
    onTime: answered.length,
    abstentions: answered.filter((r) => r.decision === "PASSER").length,
    positions: answered.filter((r) => r.decision === "SUIVRE").length,
    late: rows.filter((r) => LATE.includes(r.state)).length,
    refused: rows.filter((r) => r.state === "REFUSED").length,
    unavailable: rows.filter((r) => UNAVAILABLE.includes(r.state)).length,
    coverage: closed ? answered.length / closed : null,
    measurable: measured.length,
    sessions: new Set(measured.map((r) => r.day)).size,
    followed: stats && {
      n: stats.n,
      wins: followed.filter((v) => v > 0).length,
      rate: stats.rate,
      low: stats.low,
      high: stats.high,
      mean: stats.mean,
      median: stats.median,
      worst: Math.min(...followed),
    },
    radarMean: mean(measured.map((r) => r.radarNetPct)),
    filterMean: mean(measured.map((r) => (r.decision === "SUIVRE" ? r.radarNetPct : 0))),
    gap: sessionInterval(
      measured.map((r) => ({ day: r.day, value: r.decision === "SUIVRE" ? 0 : -r.radarNetPct }))
    ),
    gapIfMissingFollows: sessionInterval(
      all.map((r) => ({
        day: r.day,
        value: r.state === "ANSWERED" && r.decision === "PASSER" ? -r.radarNetPct : 0,
      }))
    ),
  };
}

export interface AuthorsComparison {
  first: string;
  second: string;
  /** Événements où les deux ont rendu un avis à temps et où le Radar est mesuré */
  events: number;
  sessions: number;
  /** Part des événements communs où les deux disent la même chose */
  agreement: number | null;
  firstMean: number | null;
  secondMean: number | null;
  /** Écart apparié premier − second, net moyen par événement */
  gap: Interval | null;
}

export interface PilotReport {
  groups: GroupReport[];
  bySymbol: GroupReport[];
  comparison: AuthorsComparison | null;
  verdicts: { provider: string; promptVersion: number; verdict: Verdict }[];
}

/**
 * Verdict d'un auteur, dans l'ordre du protocole : effectifs d'abord (30
 * séances et 60 événements communs mesurables de SA version de consigne), puis
 * couverture (90 % des tâches admises), puis le signe de l'intervalle.
 */
export function verdictOf(g: GroupReport, commonEvents: number): Verdict {
  const { sessions, commonEvents: needed, coverage } = PROTOCOL.review;
  if (g.sessions < sessions || commonEvents < needed) return "effectif_insuffisant";
  if (g.coverage === null || g.coverage < coverage) return "couverture_insuffisante";
  if (!g.gap || g.gap.low === null || g.gap.high === null) return "effectif_insuffisant";
  if (g.gap.low > 0) return "favorable";
  if (g.gap.high < 0) return "defavorable";
  return "incertain";
}

export function buildReport(rows: readonly ReportRow[]): PilotReport {
  const keys = new Map<string, { provider: string; promptVersion: number }>();
  for (const r of rows) keys.set(`${r.provider}#${r.promptVersion}`, r);
  const ordered = [...keys.values()].sort(
    (a, b) => a.provider.localeCompare(b.provider) || a.promptVersion - b.promptVersion
  );
  const groups: GroupReport[] = [];
  const bySymbol: GroupReport[] = [];
  for (const { provider, promptVersion } of ordered) {
    const own = rows.filter((r) => r.provider === provider && r.promptVersion === promptVersion);
    groups.push(group(own, provider, promptVersion, null));
    for (const symbol of [...new Set(own.map((r) => r.symbol))].sort()) {
      bySymbol.push(group(own.filter((r) => r.symbol === symbol), provider, promptVersion, symbol));
    }
  }

  // Événements COMMUNS d'une version de consigne : les deux auteurs ont rendu un avis à temps
  // et le Radar est mesuré. Chaque version se juge sur ses propres effectifs.
  const usable = (provider: string, version: number) =>
    new Map(
      rows
        .filter(
          (r) =>
            r.provider === provider &&
            r.promptVersion === version &&
            r.state === "ANSWERED" &&
            r.decision !== null &&
            r.radarNetPct !== null &&
            Number.isFinite(r.radarNetPct)
        )
        .map((r) => [r.eventId, r])
    );
  const pairsOf = (version: number) => {
    const authors = [...new Set(rows.filter((r) => r.promptVersion === version).map((r) => r.provider))].sort();
    if (authors.length !== 2) return null;
    const [first, second] = authors;
    const b = usable(second, version);
    const pairs = [...usable(first, version).values()].flatMap((ra) => {
      const rb = b.get(ra.eventId);
      return rb ? [{ ra, rb }] : [];
    });
    return { first, second, pairs };
  };
  const value = (r: ReportRow) => (r.decision === "SUIVRE" ? (r.radarNetPct as number) : 0);
  const mean = (values: number[]) => (values.length ? values.reduce((x, y) => x + y, 0) / values.length : null);
  let comparison: AuthorsComparison | null = null;
  const latest = rows.length ? pairsOf(Math.max(...rows.map((r) => r.promptVersion))) : null;
  if (latest) {
    const { first, second, pairs } = latest;
    comparison = {
      first,
      second,
      events: pairs.length,
      sessions: new Set(pairs.map((p) => p.ra.day)).size,
      agreement: pairs.length ? pairs.filter((p) => p.ra.decision === p.rb.decision).length / pairs.length : null,
      firstMean: mean(pairs.map((p) => value(p.ra))),
      secondMean: mean(pairs.map((p) => value(p.rb))),
      gap: sessionInterval(pairs.map((p) => ({ day: p.ra.day, value: value(p.ra) - value(p.rb) }))),
    };
  }
  return {
    groups,
    bySymbol,
    comparison,
    verdicts: groups.map((g) => ({
      provider: g.provider,
      promptVersion: g.promptVersion,
      // Un auteur seul en lice se juge sur ses propres signaux mesurés
      verdict: verdictOf(g, pairsOf(g.promptVersion)?.pairs.length ?? g.measurable),
    })),
  };
}
