import { prisma } from "@/lib/db/client";
import { FreshnessBadge } from "@/components/ui/FreshnessBadge";
import { HORIZONS } from "@/lib/outcomes/types";
import { groupOutcomes } from "@/lib/outcomes/statistics";

export const dynamic = "force-dynamic";
const regimes = {
  BULL_LOW_VOL: "Hausse · vol. basse",
  BULL_HIGH_VOL: "Hausse · vol. haute",
  BEAR_LOW_VOL: "Baisse · vol. basse",
  BEAR_HIGH_VOL: "Baisse · vol. haute",
  UNKNOWN: "Inconnu",
};
const labels = {
  origin: "Origine",
  source: "Source",
  horizon: "Horizon",
  regime: "Régime SPY",
  period: "Détection",
  split: "Détail",
};
const options = {
  origin: { LIVE: "Observé", BACKFILL: "Rejoué" },
  source: { all: "Toutes", RADAR: "Radar", SETUPS: "Setups", IDEAS: "Idées IA", OPPORTUNITY: "Opportunités" },
  horizon: Object.fromEntries(
    HORIZONS.map((h, i) => [
      h,
      ["15 min", "1 heure", "Clôture", "1 séance", "5 séances", "20 séances"][
        i
      ],
    ]),
  ),
  regime: { all: "Tous", ...regimes },
  period: {
    "30": "30 jours",
    "90": "90 jours",
    "365": "1 an",
    all: "Tout l’historique",
  },
  split: {
    hour: "Par heure NY",
    none: "Par stratégie",
    symbol: "Par titre",
    regime: "Par régime",
  },
};
const pct = (v: number) =>
  v.toLocaleString("fr-FR", { style: "percent", maximumFractionDigits: 1 });
function net(value: number) {
  return (
    <td className={value > 0 ? "text-gain" : value < 0 ? "text-loss" : ""}>
      {value.toLocaleString("fr-FR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        signDisplay: "exceptZero",
      })}{" "}
      %
    </td>
  );
}

export default async function Lab({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const q = await searchParams;
  function pick<K extends keyof typeof options>(k: K, fallback: string) {
    const v = q[k];
    return typeof v === "string" && Object.hasOwn(options[k], v) ? v : fallback;
  }
  const filters = {
    origin: pick("origin", "LIVE"),
    source: pick("source", "all"),
    regime: pick("regime", "all"),
    period: pick("period", "90"),
    horizon: pick("horizon", "1h"),
    split: pick("split", "none"),
  };
  const { source, regime, period, horizon, split } = filters;
  const data = await prisma.signalOutcome.findMany({
    where: {
      origin: filters.origin === "BACKFILL" ? "BACKFILL" : "LIVE",
      source:
        source === "RADAR" || source === "SETUPS" || source === "IDEAS" || source === "OPPORTUNITY" ? source : undefined,
      regime: regime === "all" ? undefined : (regime as keyof typeof regimes),
      horizon,
      detectedAt:
        period === "all"
          ? undefined
          : { gte: new Date(new Date().getTime() - Number(period) * 86400000) },
    },
    select: {
      origin: true,
      detectedAt: true,
      direction: true,
      source: true,
      grossReturnPct: true,
      benchmarkReturnPct: true,
      mfePct: true,
      maePct: true,
      strategyKey: true,
      strategyVersion: true,
      executionVersion: true,
      symbol: true,
      horizon: true,
      regime: true,
      status: true,
      netReturnPct: true,
    },
  });
  const groups = groupOutcomes(
    data.map((r) => ({
      ...r,
      grossReturnPct:
        r.grossReturnPct === null ? null : Number(r.grossReturnPct),
      benchmarkReturnPct:
        r.benchmarkReturnPct === null ? null : Number(r.benchmarkReturnPct),
      mfePct: r.mfePct === null ? null : Number(r.mfePct),
      maePct: r.maePct === null ? null : Number(r.maePct),
      netReturnPct: r.netReturnPct === null ? null : Number(r.netReturnPct),
    })),
    split === "hour" || split === "symbol" || split === "regime"
      ? split
      : "none",
  );
  const counts = {
    RESOLVED: 0,
    PENDING: 0,
    INSUFFICIENT_DATA: 0,
    NOT_TRIGGERED: 0,
  };
  for (const row of data) counts[row.status]++;
  return (
    <main className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold">Laboratoire</h1>
        <p className="mt-2 text-sm text-ink-soft">
          {filters.origin === "BACKFILL"
            ? "Rejeu historique · détection simulée 15 s après clôture"
            : "Signaux observés"}{" "}
          · Rendements simulés du sous-jacent après frais ·{" "}
          {options.horizon[horizon]}{" "}
          {horizon === "15m" || horizon === "1h" ? (
            "· Bougies de 5 min terminées"
          ) : (
            <FreshnessBadge kind="eod" />
          )}
        </p>
      </header>
      <form className="flex flex-wrap items-end gap-3">
        {(Object.keys(labels) as (keyof typeof labels)[]).map((k) => (
          <label key={k} className="grid gap-1 text-xs text-ink-soft">
            {labels[k]}
            <select
              name={k}
              defaultValue={filters[k]}
              className="rounded-lg border border-edge bg-surface p-2 text-sm text-ink"
            >
              {Object.entries(options[k]).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ))}
        <button className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-bg">
          Appliquer
        </button>
      </form>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ["Mesurés", counts.RESOLVED],
          ["En attente", counts.PENDING],
          ["Données insuffisantes", counts.INSUFFICIENT_DATA],
          ["Non déclenchés", counts.NOT_TRIGGERED],
        ].map(([label, n], i) => (
          <div
            key={label}
            className="rounded-xl border border-edge bg-surface p-4 text-sm text-ink-soft"
          >
            {label}
            <strong
              className={`mt-1 block text-2xl ${i === 2 ? "text-warn" : "text-accent"}`}
            >
              {n}
            </strong>
          </div>
        ))}
      </div>
      <section className="overflow-x-auto rounded-xl border border-edge bg-surface p-4">
        <h2 className="font-semibold">Résultats par stratégie</h2>
        {!groups.length ? (
          <p className="py-6 text-sm text-ink-soft">
            Aucun signal mesuré pour ces filtres. Essaie une période plus longue
            ou un horizon plus court.
          </p>
        ) : (
          <table className="mt-4 w-full whitespace-nowrap text-right text-sm tabular-nums [&_td]:p-3 [&_th]:p-3">
            <thead className="text-ink-soft">
              <tr>
                <th className="text-left">Stratégie</th>
                <th>Cas</th>
                <th>Séances NY</th>
                <th>Positifs</th>
                <th>IC à 95 %</th>
                <th>Moyenne nette</th>
                <th>Médiane nette</th>
                <th>Excès brut vs SPY</th>
                <th>MFE moyenne</th>
                <th>MAE moyenne</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(
                ({
                  key,
                  row: r,
                  n,
                  rate,
                  low,
                  high,
                  mean,
                  median,
                  hour,
                  sessions,
                  excess,
                  mfe,
                  mae,
                }) => (
                  <tr key={key} className="border-t border-edge">
                    <td className="text-left">
                      {r.strategyKey}
                      {split === "hour" && " · " + hour + " h NY"}
                      {split === "symbol"
                        ? " · " + r.symbol
                        : split === "regime"
                          ? " · " + regimes[r.regime as keyof typeof regimes]
                          : ""}
                      <div className="text-xs text-ink-soft">
                        {r.source} · v{r.strategyVersion} · mesure v
                        {r.executionVersion}
                      </div>
                    </td>
                    <td className={n < 30 ? "text-warn" : ""}>
                      {n}
                      {n < 30 ? " *" : ""}
                    </td>
                    <td>{sessions}</td>
                    <td>{pct(rate)}</td>
                    <td>
                      {pct(low)} – {pct(high)}
                    </td>
                    {net(mean)}
                    {net(median)}
                    {[excess, mfe, mae].map((stat, i) => (
                      <td key={i}>
                        {stat ? (
                          <>
                            {stat.mean.toLocaleString("fr-FR", {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}{" "}
                            %{" "}
                            <span className="text-xs text-ink-soft">
                              (n={stat.n})
                            </span>
                          </>
                        ) : (
                          "— (n=0)"
                        )}
                      </td>
                    ))}
                  </tr>
                ),
              )}
            </tbody>
          </table>
        )}
      </section>
      <p className="text-xs leading-5 text-ink-soft">
        Le découpage horaire et les séances utilisent la détection à New York.
        L’excès soustrait au rendement brut celui du SPY orienté dans le sens du
        signal. MFE et MAE indiquent les excursions maximales favorable et
        défavorable. Chaque moyenne précise son nombre de valeurs disponibles.{" "}
        <br />* Moins de 30 cas mesurés. Seuls les rendements nets strictement
        positifs comptent comme gains. L’intervalle de Wilson estime
        l’incertitude du taux de gains. Des signaux simultanés ou corrélés
        peuvent le rendre trop optimiste. Les résultats excluent les signaux
        sans mesure et ne représentent pas la performance des options.
      </p>
    </main>
  );
}
