import Image from "next/image";
import { signOut } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { getHeaderStats } from "@/lib/db/queries";
import { SyncButton } from "./SyncButton";
import { LivePnlChip } from "./LivePnlChip";
import { SessionTape } from "./SessionTape";
import { getBars } from "@/lib/marketdata/bar-cache";
import { classifyRegime, type Regime } from "@/lib/marketdata/regime";

const REGIME_LABELS: Record<Regime, string | null> = {
  BULL_LOW_VOL: "hausse · volatilité basse",
  BULL_HIGH_VOL: "hausse · volatilité haute",
  BEAR_LOW_VOL: "baisse · volatilité basse",
  BEAR_HIGH_VOL: "baisse · volatilité haute",
  UNKNOWN: null,
};

type HeaderUser = {
  id: string;
  name?: string | null;
  email?: string | null;
  image?: string | null;
};

export async function Header({ user }: { user: HeaderUser }) {
  const [linkedAccountCount, lastSuccess, stats] = await Promise.all([
    prisma.brokerAccount.count({ where: { userId: user.id, broker: "IBKR" } }),
    prisma.syncRun.findFirst({
      where: { status: "SUCCESS", account: { userId: user.id } },
      orderBy: { finishedAt: "desc" },
      select: { finishedAt: true },
    }),
    getHeaderStats(user.id),
  ]);

  // Régime lu sur les bougies SPY déjà en cache (jamais d'appel réseau au
  // rendu) : absent tant que le cache est froid.
  const spy = getBars("SPY");
  const regime = spy ? REGIME_LABELS[classifyRegime(spy, new Date().getTime())] : null;

  return (
    <>
    <header className="sticky top-0 z-10 flex h-14 items-center justify-between gap-4 border-b border-edge bg-bg/90 px-4 backdrop-blur lg:px-6">
      {/* Le bandeau prend la place restante ; sur mobile il passe sous l'en-tête */}
      <div className="hidden min-w-0 flex-1 md:flex">
        <SessionTape regime={regime} />
      </div>

      <div className="ml-auto flex items-center gap-4">
        <LivePnlChip
          realizedToday={stats.realizedTodayBase}
          executionsToday={stats.executionsToday}
          positions={stats.positions}
          currency={stats.baseCurrency}
        />

        <SyncButton
          disabled={linkedAccountCount === 0}
          lastSync={
            lastSuccess?.finishedAt
              ? new Intl.DateTimeFormat("fr-FR", {
                  timeStyle: "short",
                  timeZone: "Europe/Paris",
                }).format(lastSuccess.finishedAt)
              : null
          }
        />

        <div className="flex items-center gap-2.5 border-l border-edge pl-4">
          {user.image ? (
            <Image
              src={user.image}
              alt=""
              width={26}
              height={26}
              className="rounded-full"
            />
          ) : (
            <div className="flex size-6.5 items-center justify-center rounded-full bg-surface-2 text-xs font-semibold text-ink-soft">
              {(user.name ?? user.email ?? "?").charAt(0).toUpperCase()}
            </div>
          )}
          <span className="hidden max-w-40 truncate text-xs text-ink-soft sm:inline">
            {user.email}
          </span>
          <form
            action={async () => {
              "use server";
              await signOut({ redirectTo: "/login" });
            }}
          >
            <button
              type="submit"
              title="Déconnexion"
              className="cursor-pointer rounded-md p-1 text-ink-mute transition-colors hover:bg-surface-2 hover:text-ink"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4" />
                <path d="M16 17l5-5-5-5M21 12H9" />
              </svg>
            </button>
          </form>
        </div>
      </div>
    </header>
    <div className="flex border-b border-edge px-4 py-2 md:hidden">
      <SessionTape regime={regime} />
    </div>
    </>
  );
}
