import Link from "next/link";
import { prisma } from "@/lib/db/client";
import { EXECUTION_VERSION } from "@/lib/outcomes/types";
import { VERSION } from "@/lib/opportunities/detector";
import { compare } from "@/lib/opportunities/comparison";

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
  const groups = compare(outcomes.flatMap((row) => {
    const review = byId.get(row.signalId);
    return review && row.entryAt && row.netReturnPct !== null
      ? [{ ...review, entryAt: row.entryAt, net: Number(row.netReturnPct) }] : [];
  }));
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Résultats simulés à 1 h · 90 jours</h2>
        <Link className="text-sm text-accent" href="/labo?source=OPPORTUNITY">Laboratoire →</Link>
      </div>
      <div className="overflow-x-auto rounded-xl border border-edge">
        <table className="w-full whitespace-nowrap text-right text-sm tabular-nums [&_td]:px-4 [&_td]:py-3 [&_th]:px-4 [&_th]:py-3">
          <thead className="bg-surface text-xs text-ink-soft">
            <tr><th className="text-left">Groupe</th><th>Mesurés</th><th>Moyenne nette</th><th>Médiane nette</th></tr>
          </thead>
          <tbody>
            {groups.map(({ label, stats }) => (
              <tr key={label} className="border-t border-edge">
                <td className="text-left">{label}</td>
                <td className={stats && stats.n < 30 ? "text-warn" : ""}>{stats?.n ?? 0}</td>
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
    </section>
  );
}
