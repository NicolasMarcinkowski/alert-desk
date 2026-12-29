/**
 * Plans suivis — entretien, lancé par le moteur à chaque rafraîchissement
 * (60 s). Idempotent : rattache l'ordre réel importé, ferme le plan quand ce
 * trade se clôt, expire les plans échus, prévient une fois à la date limite.
 * Le résultat du trade se lit dans le journal, pas ici.
 */

import { prisma } from "@/lib/db/client";
import { nyDay } from "@/lib/marketdata/ny-time";
import { dispatchToUser } from "@/lib/notify/dispatch";
import { daysBetween, MATCH_WINDOW_MS, pickRoundTrip, planLabel } from "./plan";
import { sendReminder } from "./reminder";
import { closePlan } from "./store";

/** Au-delà, un plan CLOS sans ordre rattaché n'est plus rapproché des imports (un plan ouvert l'est toujours). */
const MATCH_FOR_MS = 7 * 86_400_000;

const day = (d: Date) => d.toISOString().slice(0, 10);

const tripSelect = { status: true, closedAt: true } as const;

export async function runPlanUpkeep(now = Date.now()): Promise<void> {
  const plans = await prisma.tradePlan.findMany({
    where: {
      OR: [
        { state: "OPEN" },
        { roundTripId: null, declaredAt: { gte: new Date(now - MATCH_FOR_MS) } },
      ],
    },
    include: { roundTrip: { select: tripSelect } },
  });
  const today = nyDay(now);

  for (const plan of plans) {
    // Un plan en échec (conflit de rattachement, erreur passagère) ne prive
    // pas les suivants de leur entretien : il est repris au passage suivant.
    try {
      let trip = plan.roundTrip;

      if (!plan.roundTripId) {
        const declaredAt = plan.declaredAt.getTime();
        const candidates = await prisma.roundTrip.findMany({
          where: {
            account: { userId: plan.userId },
            instrument: { occSymbol: plan.occSymbol },
            direction: "LONG",
            tradePlan: null,
            openedAt: {
              gte: new Date(declaredAt - MATCH_WINDOW_MS),
              lte: new Date(declaredAt + MATCH_WINDOW_MS),
            },
          },
          select: { id: true, openedAt: true, closedAt: true },
        });
        const picked = pickRoundTrip(
          declaredAt,
          candidates.map((c) => ({
            id: c.id,
            openedAt: c.openedAt.getTime(),
            closedAt: c.closedAt?.getTime() ?? null,
          }))
        );
        if (picked) {
          // Rattachement conditionnel : deux passes peuvent se chevaucher
          // (minuterie et rafraîchissement demandé), un plan déjà relié par
          // l'autre n'est pas déplacé vers un second trade.
          const linked = await prisma.tradePlan.updateMany({
            where: { id: plan.id, roundTripId: null },
            data: { roundTripId: picked },
          });
          if (linked.count === 0) continue;
          trip = await prisma.roundTrip.findUnique({
            where: { id: picked },
            select: tripSelect,
          });
        }
      }

      if (plan.state !== "OPEN") continue;

      if (trip?.status === "CLOSED") {
        await closePlan({ id: plan.id }, "CLOSED", trip.closedAt ?? new Date(now));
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
