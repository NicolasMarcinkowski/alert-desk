import type { Potential } from "@/lib/ideas/potential";
import { formatPrice } from "@/lib/utils/format";

type Row = Potential["rows"][number]["early"];
const pct = (n: number) => n.toFixed(2).replace(".", ",") + " %";
const ratio = (hits: number, total: number) =>
  total ? Math.round(hits / total * 100) + " % (" + hits + "/" + total + ")" : "—";

function Results({ rows }: { rows: Row[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-left text-xs tabular-nums">
        <thead className="text-ink-mute">
          <tr>{["Séances", "Cas", "Objectif touché", "Avant le stop", "Stop en premier", "Net moyen"].map(h =>
            <th key={h} className="py-2 pr-4 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>{rows.map(r => (
          <tr key={r.horizon} className="border-t border-edge-soft">
            <td className="py-2">{r.horizon}</td>
            <td className={r.n < 30 ? "text-warn" : ""}>{r.n}</td>
            <td>{ratio(r.touched, r.n)}</td>
            <td>{ratio(r.first, r.n)}</td>
            <td>{ratio(r.stopped, r.n)}</td>
            <td>{r.mean == null ? "—" : pct(r.mean)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function IdeaPotential({ study }: { study: Potential | null }) {
  if (!study) return <p className="text-xs text-ink-mute">Pas d’étude historique enregistrée pour cette idée.</p>;
  const { early, recent } = study.rows[2];
  const option = study.option;
  return (
    <details className="rounded-lg border border-edge-soft p-3 text-sm">
      <summary className="cursor-pointer">
        <strong>{study.flag}</strong> · Objectif avant stop sur 5 séances, deux dernières années
        {" · "}{ratio(recent.first, recent.n)}
        {recent.n < 30 && <span className="text-warn"> · Peu de cas</span>}
      </summary>
      <div className="mt-3 space-y-3 text-ink-soft">
        <p>Franchissements comparables sur ce titre, à même distance relative
          {study.breakout ? " de l’extrême des 20 séances précédentes" : " de la clôture précédente"}.
          {" "}Entrées hors gaps, périodes sans chevauchement pour chaque horizon.</p>
        {recent.comparable != null && <p>
          {study.obstacle != null ? (study.breakout ? "Niveau" : "Extrême à 20 séances") + " à franchir à " + formatPrice(study.obstacle) + " (EOD)." : "Pas d’extrême à 20 séances entre entrée et objectif."}
          {" "}Sur deux ans, avec la même présence ou absence d’obstacle et une volatilité similaire
          (ATR sur 14 séances rapporté au cours, à ±25 %), objectif avant stop en cinq séances dans
          {" "}{recent.successes} cas sur {recent.comparable}.
          {recent.comparable < 30 && <span className="text-warn"> Trop peu de cas pour conclure.</span>}
        </p>}
        <h4 className="font-semibold text-ink">Repères à 5 séances · EOD</h4>
        {early.levels.length ? (
          <div className="grid gap-2 sm:grid-cols-3">
            {["Prudent", "Médian", "Ambitieux"].map((label, i) => (
              <div key={label} className="rounded bg-accent/5 p-2">
                {label} · {formatPrice(early.levels[i])}
                <p className="text-xs">Atteint dans environ {[75, 50, 25][i]} % des cas, sans stop</p>
              </div>
            ))}
          </div>
        ) : <p>Moins de 30 cas anciens, repères indisponibles.</p>}
        <h4 className="font-semibold text-ink">Historique utilisé pour les repères · avant le {study.cutoff}</h4>
        <Results rows={study.rows.map(r => r.early)} />
        <h4 className="font-semibold text-ink">Vérification séparée · depuis le {study.cutoff}</h4>
        <Results rows={study.rows.map(r => r.recent)} />
        <p className="text-xs">Données disponibles du {study.from} au {study.to}. Les effectifs sous 30 sont fragiles.
          Le premier jour compte. Si les deux niveaux sont touchés le même jour, le stop prime.
          Sans sortie, le calcul utilise la dernière clôture. Coût simulé de 0,10 % sur le titre.
          Ces fréquences historiques ne prédisent pas le prochain mouvement.</p>
        {option ? (
          <div className="text-xs">
            <p className="font-semibold">Option fictive · ESTIMÉ · variation de prime après 7 jours</p>
            <p>Au stop {pct(option.stop)} · Cours inchangé {pct(option.flat)} · À l’objectif {pct(option.target)}</p>
            <p>Prix d’exercice égal au seuil d’entrée, 30 jours à l’achat. Black-Scholes à taux nul,
              volatilité constante de {pct(option.ivPct)} d’après la dernière photo à la monnaie.
              Hors spread et commissions. Aucun contrat coté sélectionné.</p>
          </div>
        ) : <p className="text-xs">Volatilité indisponible ou prime trop faible pour estimer une option.</p>}
      </div>
    </details>
  );
}
