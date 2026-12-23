import { getRuleStudies } from "@/lib/rules/queries";
export const dynamic = "force-dynamic";
const verdicts = {
  VALIDEE: "Validée historiquement",
  EN_OBSERVATION: "En observation",
  NON_CONCLUANTE: "Non concluante",
};
const directions = { CALL: "Hausse", PUT: "Baisse", MIXTE: "Deux sens" };
const rate = (v: number | null) =>
  v === null
    ? "—"
    : v.toLocaleString("fr-FR", { style: "percent", maximumFractionDigits: 1 });
function result(v: number | null, unit = "R") {
  if (v === null) return "—";
  return (
    <span className={v > 0 ? "text-gain" : v < 0 ? "text-loss" : ""}>
      {v.toLocaleString("fr-FR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        signDisplay: "exceptZero",
      })}{" "}
      {unit}
    </span>
  );
}
export default async function Classement() {
  const studies = await getRuleStudies();
  return (
    <main className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">Ce qui marche</h1>
      {!studies.length ? (
        <p className="rounded-xl border border-edge bg-surface p-6 text-ink-soft">
          La première étude est en attente. Le classement apparaîtra ici dès la
          fin des calculs.
        </p>
      ) : (
        <>
          <aside className="rounded-xl bg-accent/5 p-4 text-sm text-ink-soft">
            <strong className="text-ink">Comment lire</strong> · 1 R correspond
            au risque initial.
            <br />
            L’avantage compare la règle à une entrée quelconque à titre, sens,
            régime et plan identiques.
            <br />
            Les deux dernières années servent de test séparé.
          </aside>
          {studies.map((s) => {
            const a = s.overall;
            return (
              <article
                id={s.key}
                key={s.key}
                className="rounded-xl border border-edge bg-surface p-5 text-sm tabular-nums"
              >
                <header className="flex flex-wrap items-center gap-3">
                  <span className="font-mono text-lg text-ink-mute">
                    {s.rank === null ? "—" : "#" + s.rank}
                  </span>
                  <h2 className="text-lg font-semibold">{s.label}</h2>
                  <span
                    className={
                      s.direction === "PUT"
                        ? "text-warn"
                        : s.direction === "CALL"
                          ? "text-accent"
                          : "text-ink-soft"
                    }
                  >
                    {directions[s.direction]}
                  </span>
                  <strong
                    className={
                      "ml-auto text-xs " +
                      (s.verdict === "VALIDEE"
                        ? "text-accent"
                        : s.verdict === "EN_OBSERVATION"
                          ? "text-warn"
                          : "text-ink-mute")
                    }
                  >
                    {verdicts[s.verdict]}
                  </strong>
                </header>
                <p className="mt-2 text-ink-soft">{s.theorem}</p>
                <dl className="my-4 grid grid-cols-2 gap-4 border-y border-edge py-4 lg:grid-cols-5">
                  <div>
                    <dt>Historique</dt>
                    <dd>
                      {a.n} cas · {a.sessions} séances
                    </dd>
                  </div>
                  <div>
                    <dt>Espérance nette</dt>
                    <dd>{result(a.expectancyR)}</dd>
                  </div>
                  <div>
                    <dt>Avantage</dt>
                    <dd>{result(a.edgeR)}</dd>
                  </div>
                  <div>
                    <dt>Réussite</dt>
                    <dd>{rate(a.winRate)}</dd>
                    <dd className="text-xs text-ink-soft">
                      IC 95 % · {rate(a.wilsonLow)} – {rate(a.wilsonHigh)}
                    </dd>
                  </div>
                  <div>
                    <dt>Test sur 2 ans</dt>
                    <dd>
                      {result(s.holdout.expectancyR)} · {s.holdout.n} cas
                    </dd>
                    <dd className="text-xs text-ink-soft">
                      Avantage {result(s.holdout.edgeR)}
                    </dd>
                  </div>
                </dl>
                <div className="flex flex-wrap gap-x-6 gap-y-1">
                  <span className="text-ink-soft">Rendement net moyen</span>
                  {(["1d", "5d", "20d"] as const).map((h) => (
                    <span key={h}>
                      {h.slice(0, -1)} séance{h === "1d" ? "" : "s"} ·{" "}
                      {result(s.horizons[h].meanNetPct, "%")}
                    </span>
                  ))}
                </div>
                <p className="mt-3 text-xs text-ink-soft">
                  {s.plan.name} · {s.plan.description}
                </p>
                <p className="mt-1 text-xs text-ink-mute">
                  {s.from} → {s.to} · {s.symbols} titres · Test depuis le{" "}
                  {s.holdoutFrom}
                </p>
                {s.reasons.length > 0 && (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-accent">
                      Pourquoi ce verdict ?
                    </summary>
                    <ul className="mt-2 list-inside list-disc">
                      {s.reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </article>
            );
          })}
        </>
      )}
    </main>
  );
}
