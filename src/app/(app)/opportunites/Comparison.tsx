import Link from "next/link";
import { VERSION } from "@/lib/opportunities/detector";
import { PROTOCOL } from "@/lib/opportunities/comparison";
import { readComparison } from "@/lib/opportunities/study-query";

const signed = (value: number) => value.toLocaleString("fr-FR", {
  maximumFractionDigits: 2, signDisplay: "exceptZero",
});
const pct = (value: number) => signed(value) + " %";
const rate = (value: number) => value.toLocaleString("fr-FR", {
  style: "percent", maximumFractionDigits: 1,
});

type Study = NonNullable<Awaited<ReturnType<typeof readComparison>>["study"]>;

function PairResults({ result: r, labels }: { result: Study["local"]; labels: [string, string] }) {
  return (
    <article className="space-y-3 rounded-xl border border-edge bg-surface p-4 text-sm tabular-nums">
      <h4 className="font-semibold">{labels.join(" ou ")} ?</h4>
      <p className="font-medium text-accent">{r.verdict}</p>
      <p className="text-xs leading-relaxed text-ink-soft">
        {r.n}/{r.eligible} paires exploitables {r.eligible > 0 && <>({rate(r.coverage)})</>}
        {" · "}{r.sessions} séances · {r.changed} décisions différentes
        {r.n > 0 && <> · premier titre {rate(r.share)} des paires</>}
      </p>
      {r.mean !== null && <>
        <p>Écart net par paire · {signed(r.mean)} pt
          <span className="mt-1 block text-xs text-ink-soft">
            {r.interval ? <>Intervalle par séance [{signed(r.interval.low)} à {signed(r.interval.high)}] pts</>
              : "Une seule séance, intervalle indisponible"}
          </span>
        </p>
        {[r.primary, r.baseline].map(({ perEvent, retained }, i) => (
          <div className="border-l-2 border-edge pl-3" key={labels[i]}>
            <p>{labels[i]} · {perEvent === null ? "—" : pct(perEvent)} par événement</p>
            <p className="text-xs text-ink-soft">{retained
              ? <>{rate(retained.rate)} positifs sur {retained.n} retenus</>
              : "Aucun signal retenu"}</p>
          </div>
        ))}
      </>}
    </article>
  );
}

function Experiment({ study }: { study: Study }) {
  const x = study.excluded;
  return (
    <div className="mt-3 space-y-3">
      <p className="text-xs text-ink-soft">
        Du {study.start} au {study.end} exclu, jours de New York · {study.complete ? "Fenêtre terminée" : "Étude en cours"}.
        {" "}Avant toute conclusion, il faut {PROTOCOL.minPairs} paires sur {PROTOCOL.minSessions} séances,
        au moins {rate(PROTOCOL.minCoverage)} de couverture et au plus {rate(PROTOCOL.maxShare)} par titre.
      </p>
      <div className="grid gap-3 lg:grid-cols-2">
        <PairResults result={study.local} labels={["Filtre avec IA", "Filtre seul"]} />
        <PairResults result={study.news} labels={["IA avec actualités", "IA sans actualités"]} />
      </div>
      <p className="text-xs leading-relaxed text-ink-soft">
        Écart entre la première et la seconde décision sur les mêmes événements. Une abstention vaut zéro.
        Le second test se limite aux relevés contenant une actualité. Seuls les avis reçus en moins de 8 s
        et avant l’entrée comptent. Les intervalles approximatifs regroupent les observations par séance
        et tiennent compte des deux tests. Aucun résultat ne valide une règle.
      </p>
      <details className="rounded-lg border border-edge p-3 text-xs leading-relaxed text-ink-soft">
        <summary className="cursor-pointer">Motifs d’exclusion cumulables</summary>
        <p className="mt-2">Issues en attente {x.pending} · données manquantes {x.missing}</p>
        <p>Hors mode comparaison {x.off} · quota atteint {x.limit} · avis indisponibles {x.failed}
          {" · "}délai dépassé {x.late} · à partir de l’entrée {x.afterEntry}</p>
        <p>Témoin sans actualités · indisponible {x.controlFailed} · délai dépassé {x.controlLate}
          {" · "}à partir de l’entrée {x.controlAfterEntry}</p>
      </details>
    </div>
  );
}

export async function Comparison({ now }: { now: number }) {
  const since = new Date(now - 90 * 86_400_000);
  const { groups, study } = await readComparison(since, now);
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Résultats simulés à 1 h · 90 derniers jours</h2>
        <Link className="text-sm text-accent" href="/labo?source=OPPORTUNITY">Laboratoire →</Link>
      </div>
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
        Cassures publiques observées · v{VERSION} · sous-jacent uniquement · entrée à la prochaine ouverture de bougie de 5 min · coût de 0,10 %.
        Les deux dernières lignes répartissent les avis reçus avant cette entrée parmi les cassures retenues par le filtre local.
        Groupes imbriqués, effectifs inférieurs à 30 en ambre. Les alertes privées sont exclues.
      </p>
      <h3 className="mt-6 font-semibold">Apport de l’IA et des actualités · étude exploratoire</h3>
      {study ? <Experiment study={study} /> : (
        <p className="mt-2 text-sm text-ink-soft">
          Étude non démarrée. Les {PROTOCOL.days} jours de suivi commenceront à la première cassure
          publique favorable en mode comparaison.
        </p>
      )}
    </section>
  );
}
