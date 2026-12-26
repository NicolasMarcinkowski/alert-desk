import { getRecommendations } from "@/lib/rules/queries";
import { FreshnessBadge } from "@/components/ui/FreshnessBadge";
import Link from "next/link";
import { auth } from "@/lib/auth";
import { getDashboard, getHeaderStats } from "@/lib/db/queries";
import { LiveIntradayTile } from "@/components/dashboard/LiveIntradayTile";
import { AddOrderButton } from "@/components/orders/AddOrderButton";
import { KpiTile } from "@/components/ui/KpiTile";
import { SectionTitle } from "@/components/ui/SectionTitle";
import { FollowButton } from "@/components/plans/FollowButton";
import { PlansPanel } from "@/components/plans/PlansPanel";
import { prisma } from "@/lib/db/client";
import { nyDay } from "@/lib/marketdata/ny-time";
import { buildBrief } from "@/lib/plans/brief";
import { briefInput } from "@/lib/plans/context";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatPrice,
  formatSignedMoney,
} from "@/lib/utils/format";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const session = await auth();
  const userId = session!.user.id;
  const [data, headerStats, ideas, brief, user] = await Promise.all([
    getDashboard(userId),
    getHeaderStats(userId),
    getRecommendations(),
    briefInput(userId),
    prisma.user.findUnique({
      where: { id: userId },
      select: { morningBrief: true, briefSentDay: true },
    }),
  ]);
  const briefLines = buildBrief(brief.input);
  const briefStatus = !user?.morningBrief
    ? "Envoi désactivé dans Réglages › Notifications."
    : user.briefSentDay === nyDay(new Date().getTime())
      ? "Envoyé ce matin sur tes canaux de notification."
      : "Envoyé à 8 h 45, heure de New York, les jours de séance.";
  const ccy = data.baseCurrency;
  const sorted = [...ideas].sort(
    (a, b) =>
      Number(a.state === "ACTIVE") - Number(b.state === "ACTIVE") ||
      Number(a.direction === "PUT") - Number(b.direction === "PUT"),
  );
  return (
    <div className="flex flex-col gap-9">
      <h1 className="sr-only">Accueil</h1>
      {ideas.length > 0 && (
        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Recommandations</h2>
            <Link href="/setups" className="text-sm text-accent">
              Tout voir →
            </Link>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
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
                  <FreshnessBadge kind="eod" />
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
                    r.evidence
                      ? "/setups?tab=regles#" + r.evidence.ruleKey
                      : "/setups?tab=regles"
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
        </section>
      )}
      <section>
        <SectionTitle n="01" title="Portefeuille" actions={<AddOrderButton variant="ghost" />} />
        <div className="grid grid-cols-2 gap-x-5 border-y border-edge lg:grid-cols-4 lg:gap-x-0">
          <KpiTile
            variant="figure"
            label="Valeur du portefeuille"
            value={data.nav !== null ? formatMoney(data.nav, ccy, 0) : "—"}
            sub={
              data.navDate
                ? `clôture ${formatDate(data.navDate)}`
                : "aucun snapshot"
            }
            freshness="eod"
          />
          <LiveIntradayTile positions={headerStats.positions} currency={ccy} variant="figure" />
          <KpiTile
            variant="figure"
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
            variant="figure"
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
      </section>

      <section>
        <SectionTitle
          n="02"
          title="Plans suivis"
          actions={<FollowButton prefill={{ origin: "MANUAL" }} label="+ Suivre une option" />}
        />
        {brief.plans.length === 0 ? (
          <p className="border-y border-edge py-3 text-sm text-ink-soft">
            Aucun plan suivi. Déclare une option achetée : ses sorties seront
            surveillées à chaque cotation.
          </p>
        ) : (
          <PlansPanel plans={brief.plans} />
        )}
      </section>

      <div className="grid gap-9 lg:grid-cols-2 lg:gap-8">
        <section>
          <SectionTitle n="03" title="Brief du matin" />
          {briefLines.length === 0 ? (
            <p className="border-y border-edge py-3 text-sm text-ink-soft">
              Rien à signaler : aucun plan ouvert, aucune échéance sous 7 jours, aucune annonce macro proche.
            </p>
          ) : (
            <dl className="divide-y divide-edge-soft border-y border-edge">
              {briefLines.map((line) => (
                <div key={line.key} className="flex gap-3.5 py-2.5 text-sm">
                  <dt className="w-24 shrink-0 pt-0.5 font-mono text-[11px] uppercase tracking-[0.08em] text-ink-soft">
                    {line.label}
                  </dt>
                  <dd>{line.text}</dd>
                </div>
              ))}
            </dl>
          )}
          <p className="mt-2.5 text-xs text-ink-soft">{briefStatus}</p>
        </section>

        <section>
          <SectionTitle
            n="04"
            title="Alertes récentes"
            actions={
              <Link className="text-xs text-accent" href="/alertes">
                Gérer →
              </Link>
            }
          />
          {data.recentAlerts.length === 0 ? (
            <p className="border-y border-edge py-3 text-sm text-ink-soft">
              Aucune alerte déclenchée pour l&apos;instant.
            </p>
          ) : (
            <ul className="divide-y divide-edge-soft border-y border-edge">
              {data.recentAlerts.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <span>{a.message.replace(/^ALERT DESK — /, "")}</span>
                  <span className="shrink-0 font-mono text-[11px] text-ink-soft">
                    {formatDateTime(a.triggeredAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
