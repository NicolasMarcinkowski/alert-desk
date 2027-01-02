import { Stamp } from "@/components/ui/Stamp";
import { FreshnessBadge } from "@/components/ui/FreshnessBadge";
import { getPaperViews, PAPER_START_EUR, type PaperJournalLine, type PaperView } from "@/lib/paper/queries";
import { PAPER_VERSION } from "@/lib/paper/rules";
import { formatDate, formatDateTime, formatSignedPct } from "@/lib/utils/format";

const usd = (v: number) =>
  `${v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
const pnlClass = (v: number) => (v > 0 ? "text-gain" : v < 0 ? "text-loss" : "text-ink-soft");
const day = (iso: string) => formatDate(new Date(`${iso.slice(0, 10)}T12:00:00Z`));
const START = `${PAPER_START_EUR.toLocaleString("fr-FR")} €`;

const ORIGINS: Record<string, string> = {
  AI: "décidé par l'IA",
  STOP: "stop touché",
  TARGET: "objectif atteint",
  DATE: "date limite",
  EXPIRY: "échéance",
};

/** Valeur du portefeuille et du même capital en SPY, relevé après relevé. */
function Curve({ view }: { view: PaperView }) {
  const points = view.marks;
  if (points.length < 2) return null;
  const values = points.flatMap((p) => (p.spyEquity === null ? [p.equity] : [p.equity, p.spyEquity]));
  const min = Math.min(...values, view.startCash);
  const max = Math.max(...values, view.startCash);
  const span = max - min || 1;
  const x = (i: number) => (i / (points.length - 1)) * 300;
  const y = (v: number) => 60 - ((v - min) / span) * 56 - 2;
  const line = (pick: (p: (typeof points)[number]) => number | null) =>
    points
      .map((p, i) => [x(i), pick(p)] as const)
      .filter((p): p is readonly [number, number] => p[1] !== null)
      .map(([px, v]) => `${px.toFixed(1)},${y(v).toFixed(1)}`)
      .join(" ");
  return (
    <figure className="mt-3">
      <svg viewBox="0 0 300 60" className="h-16 w-full" role="img" aria-label="Valeur du portefeuille et du SPY">
        <line x1="0" x2="300" y1={y(view.startCash)} y2={y(view.startCash)} className="stroke-edge" strokeDasharray="3 3" />
        <polyline points={line((p) => p.spyEquity)} fill="none" className="stroke-ink-mute" strokeWidth="1.2" />
        <polyline points={line((p) => p.equity)} fill="none" className="stroke-accent" strokeWidth="1.6" />
      </svg>
      <figcaption className="text-xs text-ink-mute">
        Trait plein : portefeuille · trait gris : même capital en SPY · pointillé : capital de départ
      </figcaption>
    </figure>
  );
}

function JournalRow({ line }: { line: PaperJournalLine }) {
  const verb = line.action === "OPEN" ? "Achat" : "Revente";
  return (
    <tr className="border-b border-edge-soft align-top last:border-0">
      <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-ink-soft">
        {formatDateTime(new Date(line.decidedAt))}
      </td>
      <td className="px-3 py-2">
        <span className="font-medium">{verb}</span>{" "}
        <span className="font-mono">{line.contract ?? line.symbol}</span>
        <span className="block text-xs text-ink-soft">
          {ORIGINS[line.origin] ?? line.origin}
          {line.wanted ? ` · demandé : ${line.wanted}` : ""}
        </span>
        {line.reason && <span className="block text-xs text-ink-mute">{line.reason}</span>}
      </td>
      <td className="px-3 py-2 text-xs">
        {line.status === "executed" && line.price !== null ? (
          <>
            <span className="font-mono">
              {line.contracts} × {usd(line.price)}
            </span>
            {line.cashDelta !== null && (
              <span className="block font-mono text-ink-soft">trésorerie {line.cashDelta > 0 ? "+" : ""}{usd(line.cashDelta)}</span>
            )}
            {line.quoteAt && (
              <span className="block text-ink-mute">cotation de {formatDateTime(new Date(line.quoteAt))}</span>
            )}
            {line.detail && <span className="block text-ink-mute">{line.detail}</span>}
          </>
        ) : line.status === "pending" ? (
          <span className="text-ink-soft">en attente d&apos;une cotation postérieure à la décision</span>
        ) : (
          <span className="text-warn">
            {line.status === "rejected" ? "Écarté : " : "Non exécuté : "}
            {line.detail}
          </span>
        )}
      </td>
    </tr>
  );
}

function PortfolioCard({ view }: { view: PaperView }) {
  const { closed, wins, losses, netCents } = view.realized;
  const valued = !!view.mark || view.positions.length === 0;
  const value = view.mark?.equity ?? view.cash;
  const change = view.startCash > 0 ? ((value - view.startCash) / view.startCash) * 100 : 0;
  const spy =
    view.mark?.spyEquity && view.startCash > 0
      ? ((view.mark.spyEquity - view.startCash) / view.startCash) * 100
      : null;
  return (
    <article className="rounded-xl border border-edge bg-surface p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{view.label}</h3>
        <Stamp tone="mute">Simulation à l&apos;essai</Stamp>
        {view.life !== null && (
          <span className="ml-auto text-xs text-ink-soft">
            vie n° {view.life}
            {view.bankruptcies > 0 ? ` · ${view.bankruptcies} faillite${view.bankruptcies > 1 ? "s" : ""}` : ""}
          </span>
        )}
      </div>

      {view.management.map(({ version, lives, stats }) => (
        <div key={version} className="mt-3 rounded-lg bg-accent/5 p-3">
          <div className="text-xs text-ink-soft">Gestion libre v{version} · {lives} portefeuille(s), faillites incluses{version < PAPER_VERSION ? " · règles remplacées" : ""}</div>
          Taux de réussite <strong>{stats.closed ? formatSignedPct(100 * stats.wins / stats.closed).replace("+", "") : "—"}</strong>
          {" · "}{stats.wins} gains sur {stats.closed} clôtures
          {stats.closed > 0 && <p>Net {usd(stats.netCents / 100)} · Moyenne {usd(stats.netCents / 100 / stats.closed)}</p>}
          {stats.closed < 30 && <p className="text-xs text-warn">Moins de 30 clôtures</p>}
        </div>
      ))}
      {view.retiring.map((r) => (
        <p key={r.life} className="mt-2 text-xs text-ink-soft">
          {`Vie n° ${r.life} (règles v${r.version}) en cours de solde : ${r.positions} position(s) et ${r.pending} ordre(s) en cours, revendus par leurs sorties automatiques. Aucun nouvel achat ; ses résultats restent comptés en v${r.version}.`}
        </p>
      ))}
      {view.life === null ? (
        <p className="mt-3 text-ink-soft">
          {`En attente d’initialisation · ${START} convertis en dollars dès qu’un abonnement aux idées IA est actif.`}
        </p>
      ) : (
        <>
          <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <dt className="text-xs text-ink-soft">Valeur{view.mark ? ` au ${day(view.mark.day)}` : ""}</dt>
              <dd className="font-mono text-lg font-semibold">{valued ? usd(value) : "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-soft">Depuis le départ</dt>
              <dd className={`font-mono text-lg font-semibold ${valued ? pnlClass(change) : "text-ink-soft"}`}>{valued ? formatSignedPct(change) : "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-soft">Même capital en SPY</dt>
              <dd className={`font-mono text-lg ${spy === null ? "text-ink-soft" : pnlClass(spy)}`}>
                {spy === null ? "—" : formatSignedPct(spy)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-ink-soft">Trésorerie</dt>
              <dd className="font-mono text-lg">{usd(view.cash)}</dd>
            </div>
          </dl>
          <p className="mt-1 text-xs text-ink-mute">
            {`Départ : ${usd(view.startCash)} (${START}) le ${view.startedAt ? day(view.startedAt) : "—"}.`}
            {view.mark ? "" : " Premier relevé après la prochaine clôture."}
          </p>
          <div className="mt-3 border-t border-edge-soft pt-2 text-xs">
            <p className="font-medium">Vie en cours · {closed} positions clôturées</p>
            {closed > 0 && (
              <p className="mt-1">
                {wins} gagnantes · {losses} perdantes · {closed - wins - losses} à l’équilibre
                {" · Net réalisé "}<span className={pnlClass(netCents)}>{usd(netCents / 100)}</span>
                {" · Moyenne "}{usd(netCents / 100 / closed)}
              </p>
            )}
            <p className="mt-1 text-ink-soft">
              Baisse maximale depuis un sommet sur les relevés du soir
              {" "}{view.drawdown === null ? "—" : view.drawdown.toFixed(2) + " %"}
              {closed < 30 && <span className="text-warn"> · Moins de 30 clôtures</span>}
            </p>
          </div>
          {valued && view.pastLives.length + view.retiring.length > 0 && (
            <div className="mt-2 rounded-lg border border-edge-soft px-3 py-2 text-xs">
              <p className="text-ink-soft">
                {"Toutes vies confondues : "}
                <span className="font-mono">{usd(view.allLives.invested)}</span>
                {" engagés, qui valent "}
                <span className="font-mono">{usd(view.allLives.value)}</span>
                {" · "}
                <span className={`font-mono ${pnlClass(view.allLives.value - view.allLives.invested)}`}>
                  {formatSignedPct(((view.allLives.value - view.allLives.invested) / view.allLives.invested) * 100)}
                </span>
              </p>
              <ul className="mt-1 text-ink-mute">
                {view.pastLives.map((l) => (
                  <li key={l.life}>
                    {`Vie n° ${l.life} (v${l.version}), du ${day(l.startedAt)} au ${day(l.endedAt)} : partie de ${usd(l.startCash)}, finie à ${usd(l.lastEquity)} (${l.endReason ?? "close"}).`}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Curve view={view} />

          <h4 className="mt-4 text-xs font-semibold text-ink-soft">Positions ({view.positions.length})</h4>
          {view.positions.length === 0 ? (
            <p className="mt-1 text-ink-soft">Aucune position.</p>
          ) : (
            <ul className="mt-1 space-y-1.5">
              {view.positions.map((p) => (
                <li key={p.ref} className="rounded-lg border border-edge-soft px-3 py-2">
                  <span className="font-mono font-medium">
                    {p.ref} · {p.contracts} × {p.label}
                  </span>
                  <span className="block text-xs text-ink-soft">
                    payé {usd(p.price)} par action ({usd(p.cost)} frais compris) le {day(p.openedAt)} · stop {p.stopSpot} ·
                    objectif {p.targetSpot} · revente au plus tard le {day(p.exitBy)}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {view.journal.length > 0 && (
            <details className="mt-4">
              <summary className="cursor-pointer text-accent">Journal des ordres ({view.journal.length} derniers)</summary>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-edge text-left text-xs text-ink-mute">
                      <th className="px-3 py-2 font-medium">Décision</th>
                      <th className="px-3 py-2 font-medium">Ordre</th>
                      <th className="px-3 py-2 font-medium">Exécution</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.journal.map((line) => (
                      <JournalRow key={line.id} line={line} />
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}
    </article>
  );
}

/** Portefeuilles simulés des auteurs d'idées IA : options achetées et revendues sur cotations réelles différées. */
export async function PaperPortfolios() {
  const views = await getPaperViews();
  return (
    <section>
      <h2 className="mb-1 flex flex-wrap items-center gap-2 text-sm font-semibold">
        Gestion libre des portefeuilles simulés <FreshnessBadge kind="delayed" />
      </h2>
      <p className="mb-3 text-sm text-ink-soft">
        {`Chaque IA gère ${START} fictifs en options. Ses ordres sont distincts des idées conditionnelles. La simulation utilise une chaîne Yahoo différée datée par le sous-jacent, sans horodatage individuel des fourchettes : achat au prix vendeur, revente au prix acheteur, frais déduits. Rien ne peut être modifié après coup, et une faillite reste comptée. Ce n'est pas une recommandation.`}
      </p>
      <div className="grid gap-3 lg:grid-cols-2">
        {views.map((view) => (
          <PortfolioCard key={view.provider} view={view} />
        ))}
      </div>
    </section>
  );
}
