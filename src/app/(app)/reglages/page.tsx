import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { PageTitle } from "@/components/ui/PagePlaceholder";
import { Tabs } from "@/components/ui/Tabs";
import {
  ConnectorsPanel,
  type ConnectorAccountView,
} from "@/components/settings/ConnectorsPanel";
import {
  NotificationsPanel,
  type ChannelsState,
} from "@/components/settings/NotificationsPanel";
import { TradingPanel } from "@/components/settings/TradingPanel";
import { HealthPanel } from "@/components/settings/HealthPanel";
import { getHealthSnapshot } from "@/lib/ops/health";
import { getIdeasProviders } from "@/lib/ideas/provider-status";
import { getDiscordSettings } from "@/lib/notify/destinations";
import { DiscordRoutingPanel } from "@/components/settings/DiscordRoutingPanel";

export const dynamic = "force-dynamic";

const TABS = [
  { key: "connecteurs", label: "Connecteurs", href: "/reglages?tab=connecteurs" },
  { key: "notifs", label: "Notifications", href: "/reglages?tab=notifs" },
  { key: "trading", label: "Trading", href: "/reglages?tab=trading" },
  { key: "sante", label: "Santé", href: "/reglages?tab=sante" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

export default async function ReglagesPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const session = await auth();
  const { tab: tabParam } = await searchParams;
  const tab: TabKey =
    tabParam === "notifs" ||
    tabParam === "trading" ||
    tabParam === "sante"
      ? tabParam
      : "connecteurs";

  return (
    <div>
      <PageTitle
        title="Réglages"
        subtitle="Connecteurs · notifications · trading · santé"
      />

      <Tabs tabs={TABS} active={tab} />

      {tab === "connecteurs" ? (
        <ConnectorsTab userId={session!.user.id} />
      ) : null}
      {tab === "notifs" ? <NotifsTab userId={session!.user.id} /> : null}
      {tab === "trading" ? <TradingTab userId={session!.user.id} /> : null}
      {tab === "sante" ? <HealthTab /> : null}
    </div>
  );
}

async function ConnectorsTab({ userId }: { userId: string }) {
  const accounts = await prisma.brokerAccount.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    include: { flexQueries: true },
  });

  const view: ConnectorAccountView[] = accounts.map((a) => ({
    id: a.id,
    label: a.label,
    broker: a.broker,
    externalAccountId: a.externalAccountId,
    baseCurrency: a.baseCurrency,
    status: a.status,
    queries: a.flexQueries.map((q) => ({
      type: q.type,
      queryId: q.queryId,
      lastSuccessAt: q.lastSuccessAt?.toISOString() ?? null,
    })),
  }));

  return <ConnectorsPanel accounts={view} />;
}

async function NotifsTab({ userId }: { userId: string }) {
  const dbChannels = await prisma.notificationChannel.findMany({
    where: { userId },
    select: { type: true },
  });
  const channels: ChannelsState = {
    telegram: {
      configured: dbChannels.some((c) => c.type === "TELEGRAM"),
      botConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    },
    discord: { configured: dbChannels.some((c) => c.type === "DISCORD") },
  };
  const [user, ideas, discord] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { morningBrief: true, aiIdeas: true, ideaDigest: true },
    }),
    getIdeasProviders(),
    getDiscordSettings(userId),
  ]);
  return (
    <NotificationsPanel
      channels={channels}
      morningBrief={user?.morningBrief ?? true}
      ideaDigest={user?.ideaDigest ?? false}
      aiIdeas={user?.aiIdeas ?? false}
      ideasProviders={ideas.providers.map(({ label, routeLabel, solicited, title }) => ({
        label,
        routeLabel,
        solicited,
        title,
      }))}
    >
      <DiscordRoutingPanel settings={discord} />
    </NotificationsPanel>
  );
}

async function TradingTab({ userId }: { userId: string }) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { capital: true, riskPerTradePct: true, maxOpenPlans: true },
  });
  return (
    <TradingPanel
      capital={user?.capital?.toString() ?? null}
      riskPerTradePct={user?.riskPerTradePct.toString() ?? "2"}
      maxOpenPlans={user?.maxOpenPlans ?? 3}
    />
  );
}

async function HealthTab() {
  const snapshot = await getHealthSnapshot();
  return <HealthPanel snapshot={snapshot} />;
}
