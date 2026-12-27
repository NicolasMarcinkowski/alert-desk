import { SectionTitle } from "@/components/ui/SectionTitle";
import { Stamp } from "@/components/ui/Stamp";
import { prisma } from "@/lib/db/client";
import {
  EXCLUSION_LABELS, evaluateQ1, evaluateQ2, PROTOCOL, VERDICT_LABELS,
  type ClusteredMean, type Decision, type EvaluationRow, type HitRate,
} from "@/lib/opportunities/protocol";
import { formatDate } from "@/lib/utils/format";

const pct = (n: number | null | undefined) =>
  n === null || n === undefined
    ? "—"
    : `${n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero" })} %`;
const share = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)} %`);
const rate = (h: HitRate) => (h.retained ? `${h.positive} positif(s) sur ${h.retained} retenu(s)` : "aucun retenu");
const interval = (d: ClusteredMean | null) =>
  !d ? "—" : d.low === null || d.high === null ? `${pct(d.mean)} (intervalle : une seule séance)` : `${pct(d.mean)} [${pct(d.low)} ; ${pct(d.high)}]`;
const TONE = { NOT_STARTED: "mute", UNKNOWN: "mute", GAIN: "accent", NO_GAIN: "warn" } as const;

function Verdict({ decision }: { decision: Decision }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Stamp tone={TONE[decision.verdict]}>{VERDICT_LABELS[decision.verdict]}</Stamp>
      <span className="text-xs text-ink-soft">{decision.reasons.join(" · ")}</span>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-ink-soft">{label}</dt>
      <dd className="font-mono tabular-nums">{children}</dd>
    </>
  );
}

/**
 * Protocole gelé d'évaluation de l'avis IA et des actualités (docs/protocole-ia-opportunites.md).
 * Lecture seule : aucun verdict ne modifie une règle, un score ou une recommandation.
 */
export async function Protocol({ exploratorySince }: { exploratorySince: Date }) {
  // Échantillon ouvert : tout depuis son premier jour. Sinon, les 90 derniers jours, exploratoires
  const since = PROTOCOL.startDay ? new Date(`${PROTOCOL.startDay}T00:00:00Z`) : exploratorySince;
  const fiches = await prisma.opportunity.findMany({
    // Les fiches privées n'entrent jamais dans une vue commune
    where: { userId: null, filterPassed: true, detectedAt: { gte: since } },
    select: { id: true, symbol: true, detectedAt: true, strategyVersion: true, filterPassed: true, analysisState: true, analysis: true, analyzedAt: true },
  });
  const outcomes = await prisma.signalOutcome.findMany({
    where: { source: "OPPORTUNITY", origin: "LIVE", horizon: "1h", signalId: { in: fiches.map((f) => f.id) } },
    select: { signalId: true, origin: true, horizon: true, executionVersion: true, status: true, entryAt: true, netReturnPct: true },
  });
  const outcomeOf = new Map(outcomes.map((o) => [o.signalId, o]));
  const rows: EvaluationRow[] = fiches.map((f) => {
    const o = outcomeOf.get(f.id);
    return {
      symbol: f.symbol, detectedAt: f.detectedAt.getTime(), userId: null, strategyVersion: f.strategyVersion,
      filterPassed: f.filterPassed, analysisState: f.analysisState, analysis: f.analysis, analyzedAt: f.analyzedAt?.getTime() ?? null,
      outcome: o ? {
        origin: o.origin, horizon: o.horizon, executionVersion: o.executionVersion, status: o.status,
        entryAt: o.entryAt?.getTime() ?? null, netReturnPct: o.netReturnPct === null ? null : Number(o.netReturnPct),
      } : null,
    };
  });
  const q1 = evaluateQ1(rows);
  const q2 = evaluateQ2(rows);
  const excluded = (counts: Record<string, number>, labels: Record<string, string>) =>
    Object.entries(counts).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${labels[k] ?? k}`).join(" · ") || "aucune";
  const pairLabels: Record<string, string> = { ...EXCLUSION_LABELS, witnessMissing: "avis témoin manquant", witnessLate: "avis témoin après l'entrée" };

  return (
    <section>
      <SectionTitle n="05" title={`Protocole IA · gelé le ${formatDate(new Date(PROTOCOL.frozenAt))}`} />
      <div className="grid gap-3 lg:grid-cols-2">
        <article className="rounded-xl border border-edge bg-surface p-4 text-sm">
          <h3 className="font-semibold">Q1 · L’avis IA apporte-t-il quelque chose au filtre local ?</h3>
          <div className="mt-2"><Verdict decision={q1.decision} /></div>
          <dl className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 text-xs">
            <Row label="Événements valides">{q1.valid} / {PROTOCOL.minEvents}</Row>
            <Row label="Séances distinctes">{q1.sessions} / {PROTOCOL.minSessions}</Row>
            <Row label="Couverture">{share(q1.coverage)} (≥ {PROTOCOL.minCoverage * 100} %)</Row>
            <Row label="Titre le plus présent">{q1.topSymbol ? `${q1.topSymbol.symbol} ${share(q1.topSymbol.share)}` : "—"}</Row>
            <Row label="Filtre seul, par événement">{pct(q1.localMean)}</Row>
            <Row label="Sélection IA, abstention = 0">{pct(q1.aiMean)}</Row>
            <Row label="Écart IA − filtre [IC 95 % par séance]">{interval(q1.difference)}</Row>
            <Row label="Réussite · filtre">{rate(q1.localHit)}</Row>
            <Row label="Réussite · retenus par l’IA">{rate(q1.aiHit)}</Row>
          </dl>
          <p className="mt-3 text-xs text-ink-soft">
            Exclus, ni pertes ni abstentions : {excluded(q1.excluded, EXCLUSION_LABELS)}
            {q1.lateAnswers > 0 && ` (dont ${q1.lateAnswers} réponse(s) tardive(s))`}. Exploratoires, hors jugement : {q1.exploratory}.
          </p>
        </article>
        <article className="rounded-xl border border-edge bg-surface p-4 text-sm">
          <h3 className="font-semibold">Q2 · Les actualités changent-elles les décisions et leur résultat ?</h3>
          <div className="mt-2"><Verdict decision={q2.decision} /></div>
          <dl className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 text-xs">
            <Row label="Paires valides">{q2.validPairs} / {PROTOCOL.minPairs}</Row>
            <Row label="Séances distinctes">{q2.sessions} / {PROTOCOL.minSessions}</Row>
            <Row label="Couverture du groupe">{share(q2.coverage)} (≥ {PROTOCOL.minCoverage * 100} %)</Row>
            <Row label="Décisions différentes">{q2.disagreements} sur {q2.validPairs}</Row>
            <Row label="Avec actualités, par événement">{pct(q2.withNewsMean)}</Row>
            <Row label="Sans actualités, par événement">{pct(q2.withoutNewsMean)}</Row>
            <Row label="Écart [IC 95 % par séance]">{interval(q2.difference)}</Row>
            <Row label="Réussite · avec">{rate(q2.withNewsHit)}</Row>
            <Row label="Réussite · sans">{rate(q2.withoutNewsHit)}</Row>
            <Row label="Coût des paires">{q2.calls} appels · {q2.costUsd.toLocaleString("fr-FR", { maximumFractionDigits: 4 })} $ au plus</Row>
          </dl>
          <p className="mt-3 text-xs text-ink-soft">Exclus : {excluded(q2.excluded, pairLabels)}.</p>
        </article>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-ink-soft">
        Cassures communes au filtre favorable seulement, mesure LIVE du sous-jacent à 1 h (pas de prime d’option, pas de rejeu).
        Questions, seuils et versions sont fixés d’avance dans docs/protocole-ia-opportunites.md ; un résultat s’affiche ici et ne modifie
        jamais une règle, un score ou une recommandation. Les idées du matin de Claude et de Codex sont mesurées à part dans le Laboratoire,
        sans comparaison brute entre les deux : leurs sélections diffèrent.
      </p>
    </section>
  );
}
