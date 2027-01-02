/**
 * Plans suivis — entretien, lancé par le moteur à chaque rafraîchissement
 * (60 s). Idempotent : rattache l'ordre réel importé, ferme le plan quand ce
 * trade se clôt et le rouvre s'il se rouvre, expire les plans échus, prévient
 * une fois à la date limite. Le résultat du trade se lit dans le journal, pas ici.
 */

import { prisma } from "@/lib/db/client";
import { nyDay } from "@/lib/marketdata/ny-time";
import { dispatchToUser } from "@/lib/notify/dispatch";
import { daysBetween, MATCH_WINDOW_MS, pickRoundTrip, planLabel } from "./plan";
import { sendReminder } from "./reminder";
import { closePlan, reopenPlan } from "./store";

/** Au-delà, un plan CLOS sans ordre rattaché n'est plus rapproché des imports (un plan ouvert l'est toujours). */
const MATCH_FOR_MS = 7 * 86_400_000;

const day = (d: Date) => d.toISOString().slice(0, 10);

const tripSelect = { id: true, status: true, closedAt: true } as const;

export async function runPlanUpkeep(now = Date.now()): Promise<void> {
  const found = await prisma.tradePlan.findMany({
    where: {
      OR: [
        { state: "OPEN" },
        { roundTripId: null, declaredAt: { gte: new Date(now - MATCH_FOR_MS) } },
        // Fermé avec son trade, lequel s'est rouvert depuis
        { state: "CLOSED", closedWithTrip: true, roundTrip: { is: { status: "OPEN" } } },
      ],
    },
    include: { roundTrip: { select: tripSelect } },
  });
  // Ordre déterministe : les plans ouverts d'abord, du plus ancien au plus
  // récent — un plan clos sans trade ne prend jamais le trade d'un plan ouvert.
  const plans = found.sort(
    (a, b) =>
      Number(a.state !== "OPEN") - Number(b.state !== "OPEN") ||
      a.declaredAt.getTime() - b.declaredAt.getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
  const waiting = plans.filter((p) => p.state === "OPEN" && !p.roundTripId);
  const linkedNow = new Set<string>();
  const today = nyDay(now);

  for (const plan of plans) {
    // Un plan en échec (conflit de rattachement, erreur passagère) ne prive
    // pas les suivants de leur entretien : il est repris au passage suivant.
    try {
      let trip = plan.roundTrip;

      if (!plan.roundTripId) {
        const open = plan.state === "OPEN";
        const declaredAt = plan.declaredAt.getTime();
        // Trades du contrat encore ouverts à la déclaration : dans la fenêtre,
        // et, pour un plan ouvert, la position détenue depuis plus longtemps
        // (renforcement, voir `pickRoundTrip`).
        const rows = await prisma.roundTrip.findMany({
          where: {
            account: { userId: plan.userId },
            instrument: { occSymbol: plan.occSymbol },
            direction: "LONG",
            openedAt: {
              ...(open ? {} : { gte: new Date(declaredAt - MATCH_WINDOW_MS) }),
              lte: new Date(declaredAt + MATCH_WINDOW_MS),
            },
            OR: [{ closedAt: null }, { closedAt: { gte: plan.declaredAt } }],
          },
          select: { ...tripSelect, openedAt: true, tradePlan: { select: { id: true } } },
          orderBy: { id: "asc" },
        });
        const candidates = rows.map((c) => ({
          id: c.id,
          openedAt: c.openedAt.getTime(),
          closedAt: c.closedAt?.getTime() ?? null,
          taken: c.tradePlan !== null,
        }));
        const free = candidates.filter((c) => !c.taken);
        const picked = pickRoundTrip(declaredAt, free, open ? now : undefined);
        // Un plan clos ne rattache pas un trade qu'un plan ouvert du même
        // contrat, encore sans trade, prendra (maintenant ou la fenêtre passée).
        const reserved =
          !open &&
          picked !== null &&
          waiting.some(
            (o) =>
              !linkedNow.has(o.id) &&
              o.userId === plan.userId &&
              o.occSymbol === plan.occSymbol &&
              pickRoundTrip(
                o.declaredAt.getTime(),
                free.filter((c) => c.id === picked),
                Number.POSITIVE_INFINITY
              ) === picked
          );
        if (picked && !reserved) {
          // Rattachement conditionnel : deux passes peuvent se chevaucher
          // (minuterie et rafraîchissement demandé), un plan déjà relié par
          // l'autre n'est pas déplacé vers un second trade.
          const linked = await prisma.tradePlan.updateMany({
            where: { id: plan.id, roundTripId: null },
            data: { roundTripId: picked },
          });
          if (linked.count === 0) continue;
          linkedNow.add(plan.id);
          trip = rows.find((r) => r.id === picked) ?? null;
        } else if (!picked && open && now >= declaredAt + MATCH_WINDOW_MS) {
          // Position partagée : le trade qui la portait à la déclaration est
          // relié à un autre plan (deux plans sur un même contrat, ou plan
          // détaché par le report des round-trips quand l'héritier avait déjà
          // le sien). Le plan n'a pas de trade propre, mais sa position s'est
          // close avec ce trade : il ne reste pas ouvert jusqu'à l'échéance.
          const shared = rows.find((r) => r.id === pickRoundTrip(declaredAt, candidates, now));
          if (shared?.status === "CLOSED") {
            await closePlan({ id: plan.id }, "CLOSED", shared.closedAt ?? new Date(now));
            continue;
          }
        }
      }

      if (plan.state === "CLOSED" && plan.closedWithTrip && plan.roundTripId && trip?.status === "OPEN") {
        // Trade rouvert (vente supprimée, exécution purgée par le relevé
        // Activity) : le plan reprend, avec ses sorties, sauf s'il est échu.
        if (day(plan.expiry) >= today && (await reopenPlan(plan.id, plan.roundTripId, new Date(now)))) {
          console.info(`[plans] plan ${plan.id} rouvert avec son trade`);
        }
        continue;
      }

      if (plan.state !== "OPEN") continue;

      if (trip?.status === "CLOSED") {
        if (trip.closedAt && trip.closedAt < plan.declaredAt) {
          // Un trade clos avant la déclaration n'est pas la position déclarée
          // (vente importée après coup, report des round-trips) : le plan est
          // détaché et redevient candidat au rattachement.
          await prisma.tradePlan.updateMany({
            where: { id: plan.id, roundTripId: trip.id },
            data: { roundTripId: null },
          });
          continue;
        }
        await closePlan({ id: plan.id }, "CLOSED", trip.closedAt ?? new Date(now), true);
        continue;
      }

      const expiry = day(plan.expiry);
      if (expiry < today) {
        await closePlan({ id: plan.id }, "EXPIRED", new Date(now));
        continue;
      }

      if (plan.exitBy && day(plan.exitBy) <= today && !plan.exitByNotifiedAt) {
        const where = { id: plan.id, state: "OPEN" as const, exitBy: plan.exitBy, exitByNotifiedAt: null };
        const label = planLabel({
          symbol: plan.symbol, expiry, strike: Number(plan.strike), putCall: plan.putCall,
        });
        const left = daysBetween(today, expiry);
        void sendReminder(
          plan.id,
          async () => (await prisma.tradePlan.count({ where })) > 0,
          () => dispatchToUser(
            plan.userId,
            { telegram: true, discord: true },
            `ALERT DESK — Plan ${label} : date limite atteinte, sortir ou rouler (échéance dans ${left} j)`,
            "alerts"
          ),
          () => prisma.tradePlan.updateMany({ where, data: { exitByNotifiedAt: new Date() } })
        ).catch((e) => console.error(`[plans] notification ${plan.id}:`, e));
      }
    } catch (e) {
      console.error(`[plans] entretien ${plan.id}:`, e);
    }
  }
}
