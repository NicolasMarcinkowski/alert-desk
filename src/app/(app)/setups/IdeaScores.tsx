import { signalCode } from "@/lib/notify/reference";
import { ideaScores } from "@/lib/ideas/score-query";
import { formatPrice } from "@/lib/utils/format";

type Scores = Awaited<ReturnType<typeof ideaScores>>["summary"];
const author = (s: string) => s === "codex" ? "Codex" : s === "claude" ? "Claude" : s;
const regime: Record<string, string> = {
  BULL_LOW_VOL: "Hausse · vol. basse", BULL_HIGH_VOL: "Hausse · vol. haute",
  BEAR_LOW_VOL: "Baisse · vol. basse", BEAR_HIGH_VOL: "Baisse · vol. haute", UNKNOWN: "Indéterminé",
};
const states: Record<string, string> = {
  WAITING: "En attente", OPEN: "En cours", EXPIRED: "Expirée sans entrée", GAP: "Ouverture au-delà de la cible",
  MISSING: "Données incomplètes", TARGET: "Objectif", STOPPED: "Stop", TIME_STOP: "Fin des 5 séances",
  HISTORICAL: "Pas de prime historique", NO_ENTRY: "Sans entrée", MISSED: "Sortie avant achat",
  NO_ASK: "Achat non coté à temps", NO_BID: "Revente non cotée à temps", CLOSED: "Clôturée",
};
const pct = (n: number) => (100 * n).toFixed(1).replace(".", ",") + " %";
const cash = (n: number) => n.toFixed(2).replace(".", ",") + " $";

function Rate({ stats }: { stats: Scores[number]["title"] }) {
  if (!stats) return <>—</>;
  return <span title="Intervalle de Wilson à 95 %, indicatif pour des signaux corrélés">
    <strong>{pct(stats.rate)}</strong> ({stats.wins}/{stats.n})
    <span className={stats.n < 30 ? "block text-warn" : "block text-ink-mute"}>
      {pct(stats.low)} – {pct(stats.high)}
    </span>
  </span>;
}

function Table({ data, split }: { data: Scores; split?: "regime" | "symbol" }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-left text-xs tabular-nums">
        <thead className="text-ink-soft">
          <tr>{["Auteur", "Émises / entrées", "Cibles / stops / délai", "Réussite titre", "Moy. / recul", "Réussite option", "Moy. / recul"].map((h,i) =>
            <th key={i} className="py-2 pr-4 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>{data.map((r,i) => (
          <tr key={i} className="border-t border-edge-soft">
            <td className="py-3 pr-4">{author(r.provider)} v{r.prompt} · suivi {r.version}
              {split && <span className="block text-ink-soft">{split === "symbol" ? r.symbol : regime[r.regime]}</span>}
            </td>
            <td>{r.total} / {r.entered}</td>
            <td>{r.targets} / {r.stops} / {r.timed}</td>
            <td className="pr-3"><Rate stats={r.title} /></td>
            <td className="pr-3">{r.title ? cash(r.title.mean) + " / " + cash(r.title.drawdown) : "—"}</td>
            <td className="pr-3"><Rate stats={r.options} /></td>
            <td>{r.options ? cash(r.options.mean) + " / " + cash(r.options.drawdown) : "—"}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Diagnostics({data}: {data: Scores}) {
  const ratio = (x: number | null) => x == null ? "—" : x.toFixed(2).replace(".", ",");
  return <details>
    <summary className="cursor-pointer text-accent">Pertes, objectifs manqués et comparaison au SPY</summary>
    {data.map(r => <div key={[r.provider,r.prompt,r.version].join("-")} className="mt-3 space-y-1 text-xs">
      <strong>{author(r.provider)} v{r.prompt} · suivi {r.version}</strong>
      {([["Titre",r.title],["Option",r.options]] as const).map(([label,s]) => s &&
        <p key={label}>{label} · {s.n} clôtures · Net {cash(s.balance)} · Espérance observée {cash(s.mean)}
          {" · "}Profit factor {ratio(s.factor)} · Gain moyen / perte moyenne {ratio(s.payoff)}
          {s.n < 30 && <span className="text-warn"> · moins de 30 clôtures : chiffres instables, rien à conclure</span>}</p>)}
      <p>Pertes sur le titre · {r.lossesAtStop} au stop · {r.lossesAtTime} à la date limite</p>
      {r.misses > 0 && <p>Objectif manqué de peu dans {r.near} cas sur {r.misses} sorties sans cible mesurables.</p>}
      {r.paired > 0 && <p>Option perdante malgré un titre gagnant dans {r.divergence} cas sur {r.paired} comparables.</p>}
      {r.excess && <p>Écart brut moyen au SPY à 1 h · {ratio(r.excess.mean)} points sur {r.excess.n} mesures du labo.</p>}
    </div>)}
    <p className="mt-2 text-xs text-ink-soft">Le profit factor divise les gains cumulés par les pertes cumulées en valeur absolue.
      Un objectif manqué de peu suppose au moins 90 % du trajet parcouru avant la sortie, hors bougie du stop.
      Le labo mesure séparément la performance à une heure dans le sens de l’idée.
      Une perte sur option peut aussi venir du spread, du délai ou de la volatilité. Ces chiffres ne permettent pas d’isoler la perte de valeur temps.</p>
  </details>;
}

export async function IdeaScores() {
  const { summary, bySymbol, byRegime, recent } = await ideaScores();
  return (
    <section className="space-y-3 rounded-xl border border-edge bg-surface p-4 text-sm">
      <h2 className="font-semibold">Qualité des idées IA · à l’essai</h2>
      <p className="text-ink-soft">Chaque idée retenue est suivie, même sans abonnement ou achat.
        Le taux de réussite compte les positions clôturées en gain net, y compris les sorties à la date limite.
        Une absence de résultat s’affiche par un tiret.</p>
      {["LIVE", "BACKFILL"].map(origin => {
        const data = summary.filter(r => r.origin === origin);
        if (!data.length && origin === "BACKFILL") return null;
        return (
          <div key={origin} className="space-y-2 border-t border-edge-soft pt-3">
            <h3 className="font-medium">{origin === "LIVE" ? "Suivi prospectif" : "Idées antérieures rejouées · titre seul"}</h3>
            {!data.length ? <p className="text-xs text-ink-soft">En attente des prochaines idées.</p> : <>
              <Table data={data} />
              <Diagnostics data={data} />
              {data.map(r => <p key={[r.provider,r.prompt,r.version].join("-")} className="text-xs text-ink-soft">
                {author(r.provider)} v{r.prompt} · suivi {r.version} · {r.waiting} en attente · {r.open} en position · {r.expired} expirées
                {" · "}{r.gap} ouvertures au-delà de la cible · {r.missing} historiques incomplets
                {origin === "LIVE" && <> · {r.optionMissing} options non mesurables</>}
              </p>)}
              <details><summary className="cursor-pointer text-accent">Par titre et régime de marché</summary>
                <Table split="symbol" data={bySymbol.filter(r => r.origin === origin)} />
                <Table split="regime" data={byRegime.filter(r => r.origin === origin)} />
              </details>
            </>}
          </div>
        );
      })}
      <p className="text-xs text-ink-soft">Intervalles indicatifs à 95 % · ambre sous 30 clôtures. Moyenne nette par clôture et recul maximal des gains cumulés en dollars, pour 1 000 $ par titre ou un contrat par idée.</p>
      <details>
        <summary className="cursor-pointer text-accent">Journal des 60 dernières idées et règles de calcul</summary>
        <p className="my-2 text-xs text-ink-soft">Suivi sur bougies de 5 min. Stop prioritaire sur une même bougie. Sortie à la clôture de la cinquième séance, entrée comprise. Coût du titre de 0,10 %.
          Option simulée. Suivi 1 à la monnaie à 30 jours minimum. Suivi 2 sur les trois premières échéances de 30 à 60 jours, delta absolu de 0,45 à 0,75.
          Le classement compare le gain à la cible à la perte au stop après sept jours (ESTIMÉ, volatilité implicite constante, taux nul, demi-fourchette à la sortie). Achat au vendeur, revente à l’acheteur, 1 $ de frais par ordre.
          Chaîne Yahoo différée, datée par le titre. Cotation recherchée 20 à 45 min après chaque constat. Une sortie trop tardive est reportée à la prochaine ouverture.
          Le recul porte sur les résultats réalisés, hors positions ouvertes.</p>
        <div className="divide-y divide-edge-soft">
          {recent.map(r => <div key={r.ideaId} className="py-2 text-xs">
            <strong>{signalCode("idea:"+r.ideaId)} · {r.idea.runDay} · {author(r.idea.provider)} v{r.idea.run.promptVersion} · suivi {r.version} · {r.idea.symbol} {r.idea.direction === "CALL" ? "↑" : "↓"}</strong>
            {r.origin === "BACKFILL" && " · Rejoué"}
            <p>Titre · {states[r.state]} {r.entryPrice && formatPrice(Number(r.entryPrice))}
              {r.exitPrice && <> → {formatPrice(Number(r.exitPrice))} · {pct(Number(r.netPct) / 100)}</>}</p>
            <p>Option · {states[r.optionState]} {r.contract}
              {r.buyAsk && <> · {formatPrice(Number(r.buyAsk))}</>}
              {r.sellBid && <> → {formatPrice(Number(r.sellBid))} · net {cash(Number(r.optionNet))}</>}</p>
          </div>)}
        </div>
      </details>
    </section>
  );
}
