import Link from "next/link";
import { auth } from "@/lib/auth";
import { getJournal } from "@/lib/db/queries";
import { PageTitle } from "@/components/ui/PagePlaceholder";
import { Card } from "@/components/ui/Card";
import {
  JournalTable,
  type JournalTripView,
} from "@/components/journal/JournalTable";
import { AddOrderButton } from "@/components/orders/AddOrderButton";
import { JournalExport } from "@/components/journal/JournalExport";
import { PerformanceTab } from "@/components/analytics/PerformanceTab";
import { Tabs } from "@/components/ui/Tabs";

export const dynamic = "force-dynamic";

const TABS = [
  { key: "trades", label: "Trades", href: "/journal" },
  { key: "performance", label: "Performance", href: "/journal?tab=performance" },
] as const;

export default async function JournalPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; period?: string }>;
}) {
  const session = await auth();
  const userId = session!.user.id;
  const { tab: tabParam, period } = await searchParams;
  const tab = tabParam === "performance" ? "performance" : "trades";
  const currentYear = new Date().getUTCFullYear();
  const exportYears = Array.from({ length: 5 }, (_, i) => currentYear - i);

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle
          title="Journal"
          subtitle="Trades reconstruits depuis tes exécutions — clique sur un trade pour le détail et les annotations"
        />
        <div className="flex flex-wrap items-center gap-2">
          <JournalExport years={exportYears} />
          <AddOrderButton />
        </div>
      </div>

      <Tabs tabs={TABS} active={tab} />

      {tab === "performance" ? (
        <PerformanceTab userId={userId} period={period} />
      ) : (
        <TradesTab userId={userId} />
      )}
    </div>
  );
}

async function TradesTab({ userId }: { userId: string }) {
  const trips = await getJournal(userId);
  if (trips.length === 0) {
    return (
      <Card>
        <p className="py-10 text-center text-sm text-ink-mute">
          Aucun trade pour l&apos;instant. Ajoute un ordre avec le bouton
          ci-dessus, ou connecte un compte depuis les{" "}
          <Link href="/reglages?tab=connecteurs" className="text-accent underline">
            Connecteurs
          </Link>
          .
        </p>
      </Card>
    );
  }

  const tripViews: JournalTripView[] = trips.map((t) => ({
    id: t.id,
    symbol: t.symbol,
    optionLabel: t.optionLabel,
    secType: t.secType,
    direction: t.direction,
    status: t.status,
    openedAt: t.openedAt.toISOString(),
    closedAt: t.closedAt?.toISOString() ?? null,
    maxQuantity: t.maxQuantity,
    realizedPnl: t.realizedPnl,
    currency: t.currency,
    commissions: t.commissions,
    pnlConfirmed: t.pnlConfirmed,
    strategy: t.strategy,
    tags: t.tags,
    rating: t.rating,
  }));
  return <JournalTable trips={tripViews} />;
}
