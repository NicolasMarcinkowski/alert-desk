import Link from "next/link";
import { prisma } from "@/lib/db/client";
import { EXECUTION_VERSION } from "@/lib/outcomes/types";
import { VERSION } from "@/lib/opportunities/detector";
import { aiSettings } from "@/lib/opportunities/advice";
import { compare, compareNews } from "@/lib/opportunities/comparison";
import { SectionTitle } from "@/components/ui/SectionTitle";

const pct = (value: number) => value.toLocaleString("fr-FR", {
  maximumFractionDigits: 2, signDisplay: "exceptZero",
}) + " %";

export async function Comparison({ since }: { since: Date }) {
  const outcomes = await prisma.signalOutcome.findMany({
    where: {
      source: "OPPORTUNITY", origin: "LIVE", horizon: "1h",
      strategyVersion: VERSION, executionVersion: EXECUTION_VERSION,
      detectedAt: { gte: since }, status: "RESOLVED",
    },
    select: { signalId: true, entryAt: true, netReturnPct: true },
  });
  const reviews = await prisma.opportunity.findMany({
    where: { userId: null, id: { in: outcomes.map((r) => r.signalId) } },
    select: { id: true, filterPassed: true, analyzedAt: true, analysis: true },
  });
  const byId = new Map(reviews.map((row) => [row.id, row]));
  const samples = outcomes.flatMap((row) => {
    const review = byId.get(row.signalId);
    return review && row.entryAt && row.netReturnPct !== null
      ? [{ ...review, entryAt: row.entryAt, net: Number(row.netReturnPct) }] : [];
  });
  const groups = compare(samples);
  const paired = compareNews(samples);
  const active = aiSettings(process.env).mode === "experience";
  return (
    <section>
      <SectionTitle n="02" title="Résultats simulés à 1 h · 90 jours"
        actions={<Link className="text-sm text-accent" href="/labo?source=OPPORTUNITY">Laboratoire →</Link>} />
      <div className="overflow-x-auto rounded-xl border border-edge">
        <table className="w-full whitespace-nowrap text-right text-sm tabular-nums [&_td]:px-4 [&_td]:py-3 [&_th]:px-4 [&_th]:py-3">
          <thead className="bg-surface text-xs text-ink-soft">
            <tr><th className="text-left">Groupe</th><th>Mesurés</th><th>Positifs</th><th>Moyenne nette</th><th>Médiane nette</th></tr>
          </thead>
          <tbody>
            {groups.map(({ label, stats }) => (
              <tr key={label} className="border-t border-edge">
                <td className="text-left">{label}</td>
                <td className={stats && stats.n < 30 ? "text-warn" : ""}>{stats?.n ?? 0}</td>
                <td>{stats ? (100 * stats.rate).toFixed(1) + " %" : "—"}</td>
                <td>{stats ? pct(stats.mean) : "—"}</td>
                <td>{stats ? pct(stats.median) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-ink-soft">
        Sous-jacent uniquement · entrée à la prochaine ouverture de bougie de 5 min · coût de 0,10 %.
        Les deux dernières lignes répartissent les avis reçus avant cette entrée parmi les cassures retenues par le filtre local.
        Groupes imbriqués, effectifs inférieurs à 30 en ambre. Les alertes privées sont exclues.
      </p>
      <div className="mt-6 rounded-xl border border-edge bg-surface p-4 text-sm">
        <h3 className="font-semibold">Les actualités améliorent-elles la sélection ?</h3>
        <p className="mt-1 text-xs text-ink-soft">
          Version {VERSION} · {active ? "Comparaison activée" : "Comparaison désactivée"} ·
          {" "}{paired.n} signaux avec deux avis avant l’entrée · {paired.changed} décisions de suivi différentes
        </p>
        {paired.n > 0 && (
          <>
            <div className="my-4 grid gap-3 sm:grid-cols-2">
              {[paired.withoutNews, paired.withNews].map((stats, i) => (
                <div key={i} className="border-l-2 border-edge pl-3">
                  <p className="font-medium">{i ? "Avec actualités" : "Sans actualités"}</p>
                  <p className="mt-1 text-xs text-ink-soft">{stats
                    ? `${stats.n} retenus · ${(stats.rate * 100).toFixed(1)} % positifs · moyenne nette ${pct(stats.mean)}`
                    : "Aucun signal retenu"}</p>
                </div>
              ))}
            </div>
            <p>Écart net moyen par signal · {paired.difference ? pct(paired.difference.mean) : "—"}</p>
          </>
        )}
        <p className="mt-2 text-xs leading-relaxed text-ink-soft">
          Même modèle, mêmes cassures publiques filtrées, seul le contexte d’actualité change.
          Les taux portent sur les signaux retenus. Pour l’écart, une abstention vaut zéro.
          Ces résultats descriptifs ne valident aucune stratégie.
        </p>
      </div>
    </section>
  );
}
