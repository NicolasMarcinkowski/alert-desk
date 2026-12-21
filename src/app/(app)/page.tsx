import { prisma } from "@/lib/db/client";
import { STRATEGY_LABELS } from "@/lib/setups/strategies";
import Link from "next/link";
import { auth } from "@/lib/auth";
import { getDashboard, getHeaderStats } from "@/lib/db/queries";
import { LiveIntradayTile } from "@/components/dashboard/LiveIntradayTile";
import { AddOrderButton } from "@/components/orders/AddOrderButton";
import { Card } from "@/components/ui/Card";
import { KpiTile } from "@/components/ui/KpiTile";
import { EquityCurve } from "@/components/ui/EquityCurve";
import { Suspense } from "react";
import { LiveMarket } from "@/components/dashboard/LiveMarket";
import { MarketOverview } from "@/components/dashboard/MarketOverview";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  formatPct,
  formatPrice,
  formatQty,
  formatSignedMoney,
} from "@/lib/utils/format";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const session = await auth();
  const [data, headerStats, signals] = await Promise.all([
    getDashboard(session!.user.id),
    getHeaderStats(session!.user.id),
    prisma.setup.findMany({
      where: { state: "SIGNALED" },
      orderBy: { signaledAt: "desc" },
      take: 4,
      select: { id: true, symbol: true, strategy: true, direction: true, signaledAt: true },
    }),
  ]);
  const ccy = data.baseCurrency;
  const owner = process.env.IBKR_OWNER_EMAIL?.trim().toLowerCase();

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Ma séance</h1>
        <nav aria-label="Accès rapides" className="flex flex-wrap gap-2">
          {[
            ["/watchlist", "Watchlist"],
            ["/options", "Options"],
            ["/setups", "Setups"],
            ["/alertes", "Alertes"],
          ].map(([href, label]) => (
            <Link key={href} href={href} className="rounded-lg border border-edge bg-surface px-3 py-2 text-sm text-ink-soft hover:border-accent hover:text-accent">
              {label}
            </Link>
          ))}
        </nav>
      </div>
      {owner && session?.user.email?.toLowerCase() === owner && <LiveMarket />}
      <Suspense fallback={<p role="status" className="mb-4 rounded-xl border border-edge bg-surface p-5 text-sm text-ink-soft">Chargement des cours de SPY et QQQ…</p>}>
        <MarketOverview />
      </Suspense>

      {!data.hasAccounts && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/30 bg-accent/10 px-4 py-2.5 text-sm">
          <span>
            Aucun compte connecté. Ouvre les{" "}
            <Link
              href="/reglages?tab=connecteurs"
              className="font-medium text-accent underline"
            >
              Connecteurs
            </Link>{" "}
            pour saisir tes ordres à la main ou relier un courtier.
          </span>
          <AddOrderButton variant="ghost" />
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <Card
          title="Signaux en attente"
          subtitle="Jusqu’à 4 signaux, du plus récent au plus ancien"
          actions={<Link href="/setups" className="text-xs text-accent">Tous les setups →</Link>}
        >
          {signals.length === 0 ? (
            <p className="py-8 text-center text-sm text-ink-mute">
              Aucun signal en attente. <Link href="/watchlist" className="text-accent">Voir ma watchlist</Link>
            </p>
          ) : (
            <ul className="divide-y divide-edge-soft">
              {signals.map((signal) => (
                <li key={signal.id} className="flex items-center justify-between gap-3 py-2">
                  <div>
                    <strong className="font-mono text-sm">{signal.symbol}</strong>
                    <span className="ml-2 rounded bg-accent/10 px-2 py-1 text-[10px] text-accent">{signal.direction}</span>
                    <p className="mt-1 text-xs text-ink-soft">{STRATEGY_LABELS[signal.strategy] ?? signal.strategy}</p>
                  </div>
                  <span className="text-xs text-ink-mute">{formatDate(signal.signaledAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Échéances ≤ 7 j" subtitle="Options du portefeuille" actions={<Link className="text-xs text-accent" href="/positions">Positions →</Link>}>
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
        <Card title="Alertes récentes" subtitle="Derniers déclenchements" actions={<Link className="text-xs text-accent" href="/alertes">Gérer →</Link>}>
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

      <h2 className="mb-3 mt-6 text-lg font-semibold">Performance du portefeuille</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <KpiTile
          label="NAV"
          value={data.nav !== null ? formatMoney(data.nav, ccy, 0) : "—"}
          sub={data.navDate ? `clôture ${formatDate(data.navDate)}` : "aucun snapshot"}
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
          label="Réalisé MTD"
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
        <KpiTile
          label="Win rate"
          value={data.mtdWinRate !== null ? formatPct(data.mtdWinRate) : "—"}
          sub="MTD · trades clôturés seulement"
        />
        <KpiTile
          label="Frais MTD"
          value={data.feesMtdBase > 0 ? formatMoney(data.feesMtdBase, ccy) : "—"}
          sub="commissions"
        />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card
          title="Courbe d'equity — NAV"
          subtitle="Snapshot quotidien du courtier · devise de base"
        >
          <EquityCurve points={data.equityCurve} currency={ccy} />
        </Card>

        <Card
          title="Dernières exécutions"
          subtitle="Saisies manuellement ou importées du broker (~10 min après le fill)"
        >
          {data.recentExecutions.length === 0 ? (
            <p className="py-8 text-center text-sm text-ink-mute">
              Aucune exécution importée pour l&apos;instant.
            </p>
          ) : (
            <ul className="divide-y divide-edge-soft">
              {data.recentExecutions.map((e) => (
                <li
                  key={e.id}
                  className="flex items-center justify-between py-2 text-sm"
                >
                  <div className="flex items-center gap-3">
                    <span className="w-12 rounded bg-surface-2 px-1.5 py-px text-center text-[10px] font-semibold text-ink-soft">
                      {e.side === "BUY" ? "ACHAT" : "VENTE"}
                    </span>
                    <span className="font-mono text-[13px]">{e.symbol}</span>
                    <span className="font-mono tabular-nums text-ink-soft">
                      {formatQty(e.quantity)} @ {formatPrice(e.price, e.currency)}
                    </span>
                  </div>
                  <span className="text-xs text-ink-mute">
                    {formatDateTime(e.tradeTime)} · frais{" "}
                    {formatMoney(e.commission, e.currency)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

      </div>
    </div>
  );
}
