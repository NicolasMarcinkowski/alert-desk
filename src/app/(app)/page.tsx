import { getRecommendations } from "@/lib/rules/queries";
import { FreshnessBadge } from "@/components/ui/FreshnessBadge";
import Link from "next/link";
import { auth } from "@/lib/auth";
import { getDashboard, getHeaderStats } from "@/lib/db/queries";
import { LiveIntradayTile } from "@/components/dashboard/LiveIntradayTile";
import { AddOrderButton } from "@/components/orders/AddOrderButton";
import { Card } from "@/components/ui/Card";
import { KpiTile } from "@/components/ui/KpiTile";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatPrice,
  formatQty,
  formatSignedMoney,
} from "@/lib/utils/format";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const session = await auth();
  const [data, headerStats, ideas] = await Promise.all([
    getDashboard(session!.user.id),
    getHeaderStats(session!.user.id),
    getRecommendations(),
  ]);
  const ccy = data.baseCurrency;
  const sorted = [...ideas].sort(
    (a, b) =>
      Number(a.state === "ACTIVE") - Number(b.state === "ACTIVE") ||
      Number(a.direction === "PUT") - Number(b.direction === "PUT"),
  );
  return (
    <main>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold tracking-tight">Recommandations</h1>
        <Link href="/setups" className="text-sm text-accent">
          Tout voir →
        </Link>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {!ideas.length && (
          <p className="col-span-full rounded-xl border border-edge bg-surface p-5 text-sm text-ink-soft">
            Aucune recommandation en cours.
          </p>
        )}
        {sorted.slice(0, 4).map((r) => (
          <article
            key={r.id}
            className="rounded-xl border border-edge bg-surface p-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Link href="/setups" className="text-lg font-bold">
                {r.symbol}
              </Link>
              <span
                className={r.direction === "CALL" ? "text-accent" : "text-warn"}
              >
                {r.direction === "CALL" ? "Hausse" : "Baisse"}
              </span>
              <span className="ml-auto text-xs text-ink-soft">
                {r.state === "ACTIVE" ? "En suivi" : "Signal"} · {r.signalDay}
              </span>
              <FreshnessBadge kind="stale" />
            </div>
            <dl className="my-3 grid grid-cols-3 gap-2 text-sm tabular-nums">
              {(
                [
                  ["Entrée", r.entry],
                  ["Stop", r.stop],
                  ["Objectif", r.target1],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-ink-soft">{label}</dt>
                  <dd>{formatPrice(value)}</dd>
                </div>
              ))}
            </dl>
            <Link
              className="text-xs text-ink-soft hover:text-accent"
              href={
                r.evidence ? "/classement#" + r.evidence.ruleKey : "/classement"
              }
            >
              {r.evidence ? (
                <>
                  {r.evidence.label} · {r.evidence.n} cas · Avantage{" "}
                  {r.evidence.edgeR === null
                    ? "—"
                    : r.evidence.edgeR.toLocaleString("fr-FR", {
                        signDisplay: "exceptZero",
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      }) + " R"}
                </>
              ) : (
                "Étude indisponible"
              )}
            </Link>
          </article>
        ))}
      </div>
      <div className="mb-3 mt-6 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Portefeuille</h2>
        <AddOrderButton variant="ghost" />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiTile
          label="Valeur du portefeuille"
          value={data.nav !== null ? formatMoney(data.nav, ccy, 0) : "—"}
          sub={
            data.navDate
              ? `clôture ${formatDate(data.navDate)}`
              : "aucun snapshot"
          }
          freshness="eod"
        />
        <LiveIntradayTile positions={headerStats.positions} currency={ccy} />
        <KpiTile
          label="Réalisé jour"
          value={
            data.todayExecutionCount > 0
              ? formatSignedMoney(data.realizedTodayBase, ccy)
              : "—"
          }
          sub={`${data.todayExecutionCount} exécution${data.todayExecutionCount > 1 ? "s" : ""} aujourd'hui`}
          tone={
            data.todayExecutionCount === 0
              ? "neutral"
              : data.realizedTodayBase >= 0
                ? "gain"
                : "loss"
          }
        />
        <KpiTile
          label="Réalisé ce mois"
          value={
            data.mtdClosedCount > 0
              ? formatSignedMoney(data.realizedMtdBase, ccy)
              : "—"
          }
          sub={`${data.mtdClosedCount} trade${data.mtdClosedCount > 1 ? "s" : ""} clôturé${data.mtdClosedCount > 1 ? "s" : ""}`}
          tone={
            data.mtdClosedCount === 0
              ? "neutral"
              : data.realizedMtdBase >= 0
                ? "gain"
                : "loss"
          }
        />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card
          title="Échéances ≤ 7 j"
          subtitle="Options du portefeuille"
          actions={
            <Link className="text-xs text-accent" href="/positions">
              Positions →
            </Link>
          }
        >
          {data.upcomingExpirations.length === 0 ? (
            <p className="py-12 text-center text-sm text-ink-mute">
              Aucune option n&apos;expire dans les 7 prochains jours.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {data.upcomingExpirations.map((o) => (
                <li
                  key={o.label}
                  className="flex items-center justify-between rounded-lg border border-edge-soft bg-surface-2/40 px-3 py-2"
                >
                  <div>
                    <p className="font-mono text-[13px]">{o.label}</p>
                    <p className="text-xs text-ink-mute">
                      {formatQty(Math.abs(o.quantity))} ct
                      {Math.abs(o.quantity) > 1 ? "s" : ""} × {o.multiplier}
                    </p>
                  </div>
                  <span
                    className={`font-mono text-sm font-semibold tabular-nums ${
                      o.dte <= 2 ? "text-warn" : ""
                    }`}
                  >
                    {o.dte} j
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card
          title="Alertes récentes"
          subtitle="Derniers déclenchements"
          actions={
            <Link className="text-xs text-accent" href="/alertes">
              Gérer →
            </Link>
          }
        >
          {data.recentAlerts.length === 0 ? (
            <p className="py-8 text-center text-sm text-ink-mute">
              Aucune alerte déclenchée pour l&apos;instant.
            </p>
          ) : (
            <ul className="divide-y divide-edge-soft">
              {data.recentAlerts.map((a) => (
                <li
                  key={a.id}
                  className="flex items-center justify-between py-2 text-sm"
                >
                  <span>{a.message.replace(/^ALERT DESK — /, "")}</span>
                  <span className="shrink-0 pl-3 text-xs text-ink-mute">
                    {formatDateTime(a.triggeredAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </main>
  );
}
