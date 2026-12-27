import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { Opportunity, OpportunityDelivery } from "@/generated/prisma";
import { FreshnessBadge } from "@/components/ui/FreshnessBadge";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { symbols } from "@/lib/radar/patterns";
import { coverage, enabled } from "@/lib/opportunities/worker";
import { CHECK_DELAY, CHECK_GRACE, type Detection } from "@/lib/opportunities/detector";
import { MAX_CALLS, MODEL, parseReview } from "@/lib/opportunities/analysis";
import { STATUS_LABELS, type DeliveryStatus } from "@/lib/opportunities/delivery";
import { Comparison } from "./Comparison";
import { Delays } from "./Delays";
import { Preferences } from "./Preferences";
import { Refresh } from "./Refresh";

export const dynamic = "force-dynamic";
const clock = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "America/New_York", day: "2-digit", month: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const pct = (n: number | null) => n === null ? "—" :
  n.toLocaleString("fr-FR", { maximumFractionDigits: 2, signDisplay: "exceptZero" }) + " %";

async function preferences(form: FormData) {
  "use server";
  const userId = (await auth())?.user.id;
  if (!userId) redirect("/login");
  await prisma.user.update({
    where: { id: userId },
    data: {
      opportunityAlerts: form.has("personal"),
      opportunityTelegram: form.has("telegram"),
      opportunityDiscord: form.has("discord"),
    },
  });
  revalidatePath("/opportunites");
}

const CHANNEL_NAMES: Record<string, string> = { telegram: "Telegram", discord: "Discord" };

// Mes envois pour cette cassure : acceptation par le service, pas réception sur le téléphone
function sent(d: OpportunityDelivery, tickAt: Date) {
  const name = CHANNEL_NAMES[d.channel] ?? d.channel;
  if (d.status !== "ACCEPTED" || !d.acceptedAt) return `${name} · ${STATUS_LABELS[d.status as DeliveryStatus] ?? d.status}`;
  const seconds = (d.acceptedAt.getTime() - tickAt.getTime()) / 1000;
  return `${name} · accepté ${seconds.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} s après la transaction`;
}

function EventCard({ row, now, deliveries }: { row: Opportunity; now: number; deliveries: OpportunityDelivery[] }) {
  const age = now - row.detectedAt.getTime();
  const context = row.context as Detection["context"];
  const ai = parseReview(row.analysis);
  const review = ai ? { WATCH: "À surveiller", WAIT: "Attendre", DISCARD: "Écartée" }[ai.verdict] :
    row.analysisState === "OFF" ? "Désactivée" : row.analysisState === "LIMIT" ? "Quota atteint" :
    row.analysisState === "PENDING" && age < 20_000 ? "En cours…" : "Indisponible";
  const checking = !row.checkedAt && age < CHECK_DELAY + CHECK_GRACE;
  return (
    <article className="space-y-3 rounded-xl border border-edge bg-surface p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-semibold">{row.symbol}</h3>
        <span className={row.direction === 1 ? "text-accent" : "text-warn"}>{row.direction === 1 ? "Hausse" : "Baisse"}</span>
        <span className="ml-auto font-mono text-xs text-ink-soft">{clock.format(row.detectedAt)} NY</span>
      </div>
      <p className="text-ink-soft">
        {row.userId ? "Alerte privée" : "Cassure d’ouverture"} · seuil {Number(row.level).toLocaleString("fr-FR", { maximumFractionDigits: 6 })} $
      </p>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-mono text-xl">{Number(row.price).toFixed(2)} $</span>
        <FreshnessBadge kind="stale" />
        <span className="text-xs text-ink-soft">Délai du flux {row.detectedAt.getTime() - row.tickAt.getTime()} ms</span>
      </div>
      <div className="grid grid-cols-2 gap-3 border-y border-edge py-3 text-xs">
        <div>
          <div className="mb-1 text-ink-soft">Filtre local</div>
          {row.filterPassed === null ? "Incomplet" : row.filterPassed ? "Favorable" : "Non retenu"}
        </div>
        <div>
          <div className="mb-1 text-ink-soft">Contrôle à +1 min</div>
          {checking ? "En attente" : row.held === null ? "Sans cotation" : row.held ? "Niveau tenu" : "Niveau reperdu"}
          {row.checkedPrice && <div className="mt-1">{Number(row.checkedPrice).toFixed(2)} $ <FreshnessBadge kind="stale" /></div>}
        </div>
      </div>
      <p className="text-xs text-ink-soft">
        5 min · {pct(context.movePct)} · {context.benchmark} {pct(context.benchmarkPct)} · amplitude habituelle {pct(context.typicalPct)} <FreshnessBadge kind="stale" />
      </p>
      {deliveries.length > 0 && (
        <p className="text-xs text-ink-soft">
          {"Notification · "}
          {deliveries.map((d) => sent(d, row.tickAt)).join(" · ")}
        </p>
      )}
      <p className="font-medium">IA à l’essai · {review}
        {ai && row.analyzedAt && <span className="ml-2 text-xs text-ink-soft">+{((row.analyzedAt.getTime() - row.detectedAt.getTime()) / 1000).toFixed(1)} s</span>}
      </p>
      {ai && <div className="space-y-1 break-words leading-relaxed text-ink-soft">
        <p>{ai.reason}</p><p><span className="text-warn">Risque · </span>{ai.risk}</p>
      </div>}
    </article>
  );
}

export default async function Opportunities() {
  const userId = (await auth())?.user.id;
  if (!userId) redirect("/login");
  const now = new Date();
  const [user, rows, budget, channels] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { opportunityAlerts: true, opportunityTelegram: true, opportunityDiscord: true },
    }),
    prisma.opportunity.findMany({
      where: { OR: [{ userId: null }, { userId }] },
      orderBy: { detectedAt: "desc" }, take: 30,
    }),
    prisma.opportunityBudget.findUnique({ where: { month: now.toISOString().slice(0, 7) } }),
    prisma.notificationChannel.findMany({ where: { userId, enabled: true }, select: { type: true } }),
  ]);
  // Chacun ne lit que ses propres envois
  const deliveries = await prisma.opportunityDelivery.findMany({
    where: { userId, opportunityId: { in: rows.map((row) => row.id) } },
    orderBy: { channel: "asc" },
  });
  const active = enabled() && Boolean(process.env.FINNHUB_API_KEY);
  const live = coverage(now.getTime());
  return (
    <div className="space-y-8">
      <Refresh />
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">Opportunités</h1>
          <span className="rounded border border-warn px-2 py-1 text-xs text-warn">À l’essai</span>
        </div>
        <p className="max-w-3xl text-sm leading-relaxed text-ink-soft">
          Première sortie du plus haut ou du plus bas des 30 premières minutes à New York.
          Le filtre compare le mouvement sur 5 minutes à son amplitude médiane et à celui du marché.
          Chaque scénario est daté et simulé sur le sous-jacent. Aucun ordre ni recommandation.
        </p>
        <div className="flex flex-wrap gap-3 font-mono text-xs">
          <span className={active ? "text-accent" : "text-warn"}>
            {!enabled() ? "Détection désactivée" : !active ? "Finnhub non configuré" :
              `Finnhub · ${live.length}/${symbols.length} titres reçus depuis moins de 5 s`}
          </span>
          <span className="text-ink-soft">{process.env.OPPORTUNITIES_OPENAI_KEY ?
            `${MODEL} · ${budget?.calls ?? 0}/${MAX_CALLS} appels ce mois UTC` : "IA désactivée · analyse locale"}</span>
        </div>
        <details className="rounded-xl border border-edge bg-surface p-4 text-sm">
          <summary className="cursor-pointer font-medium">Titres, alertes personnelles et notifications</summary>
          <p className="mt-4 text-xs leading-relaxed text-ink-soft">{symbols.join(" · ")}</p>
          <p className="mt-2 text-xs text-ink-soft">
            Transactions récentes · {live.join(", ") || "aucune"}. La surveillance nécessite une place WebSocket disponible.
            Après un démarrage tardif, les cassures attendent la prochaine ouverture complète.
          </p>
          <Preferences
            values={{ personal: user.opportunityAlerts, telegram: user.opportunityTelegram, discord: user.opportunityDiscord }}
            configured={{
              telegram: channels.some((c) => c.type === "TELEGRAM"),
              discord: channels.some((c) => c.type === "DISCORD"),
            }}
            saveAction={preferences}
          />
        </details>
      </header>
      <section>
        <h2 className="mb-3 text-lg font-semibold">Dernières détections</h2>
        {rows.length ? (
          <div className="grid gap-3 lg:grid-cols-2">
            {rows.map((row) => (
              <EventCard
                key={row.id}
                row={row}
                now={now.getTime()}
                deliveries={deliveries.filter((d) => d.opportunityId === row.id)}
              />
            ))}
          </div>
        ) : (
          <p className="rounded-xl border border-dashed border-edge p-6 text-sm text-ink-soft">
            Aucune détection enregistrée. Les premières cassures sont observées à partir de 10 h à New York.
          </p>
        )}
      </section>
      <Delays userId={userId} since={new Date(now.getTime() - 90 * 86_400_000)} />
      <Comparison since={new Date(now.getTime() - 90 * 86_400_000)} />
    </div>
  );
}
