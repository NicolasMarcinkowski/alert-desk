/**
 * Construction des round-trips (cycles flat-to-flat par instrument).
 *
 * Identité stable = dedupeKey du fill d'ouverture → UPSERT UNIQUEMENT :
 * les champs journal (strategy/tags/notes/rating) appartiennent à
 * l'utilisateur et ne sont jamais touchés au rebuild. Si le fill d'ouverture
 * change (historique plus ancien importé, ordre antidaté), le trip remplacé
 * lègue ses annotations et son plan suivi à celui qui reprend ses exécutions.
 *
 * P&L réalisé = somme des fifoPnlRealized d'IBKR (jamais recalculé).
 * NB : fifoPnlRealized IBKR est hors commissions — le "net" s'obtient en
 * retranchant `commissions` (stockées positives).
 *
 * Exécutions MANUAL : pas de P&L broker — il est calculé en méthode PRU
 * moyen et matérialisé dans fifoPnlRealized (recalculé, ou remis à null si
 * le fill n'est plus réducteur après une suppression/insertion antidatée).
 *
 * Position antérieure à l'historique importé : la quantité détenue avant le
 * premier fill connu vient du plus ancien relevé de positions. Le trip part de
 * cette quantité (sens compris) et porte `openedBeforeHistory` — sinon la
 * première vente d'un titre déjà détenu ouvrait un faux trade SHORT.
 */

import { prisma } from "@/lib/db/client";
import { Prisma } from "@/generated/prisma";
import { nextAvgCost } from "./avg-cost";
import { inheritAnnotations, nearestHeir, ORPHAN_HEIR_WINDOW_MS } from "./annotations";
import { segmentTrips } from "./trip-segments";

const D = Prisma.Decimal;
type Decimal = InstanceType<typeof D>;

interface TripDraft {
  openExecutionKey: string;
  direction: "LONG" | "SHORT";
  openedAt: Date;
  closedAt: Date | null;
  maxQuantity: Decimal;
  realizedPnl: Decimal;
  realizedPnlBase: Decimal;
  commissions: Decimal;
  allClosesConfirmed: boolean;
  hasFifo: boolean;
  openedBeforeHistory: boolean;
  executionIds: string[];
}

const signedQuantity = (e: { side: "BUY" | "SELL"; quantity: Decimal }) =>
  e.side === "BUY" ? new D(e.quantity) : new D(e.quantity).neg();

/**
 * Quantité détenue avant le premier fill connu, par instrument : plus ancien
 * relevé de positions moins les fills jusqu'à sa date. Vide pour un compte
 * sans relevé (saisie manuelle) : tout part alors de zéro.
 */
async function quantitiesBeforeHistory(
  accountDbId: string,
  executions: {
    instrumentId: string;
    side: "BUY" | "SELL";
    quantity: Decimal;
    tradeDate: Date;
  }[]
): Promise<Map<string, Decimal>> {
  const held = new Map<string, Decimal>();
  const earliest = await prisma.positionSnapshot.findFirst({
    where: { brokerAccountId: accountDbId },
    orderBy: { date: "asc" },
    select: { date: true },
  });
  if (!earliest) return held;

  const rows = await prisma.positionSnapshot.findMany({
    where: { brokerAccountId: accountDbId, date: earliest.date },
    select: { instrumentId: true, quantity: true },
  });
  for (const r of rows) held.set(r.instrumentId, new D(r.quantity));
  for (const e of executions) {
    if (e.tradeDate.getTime() > earliest.date.getTime()) continue;
    held.set(
      e.instrumentId,
      (held.get(e.instrumentId) ?? new D(0)).minus(signedQuantity(e))
    );
  }
  return held;
}

/**
 * Reconstruit les round-trips d'un compte. Appelé après chaque import ou
 * saisie/suppression manuelle — les corrections tardives IBKR et les
 * modifications d'historique changent le P&L rétroactivement, on ne cache
 * jamais ces valeurs.
 */
export async function rebuildRoundTrips(accountDbId: string): Promise<void> {
  // Une seule requête pour tout le compte, groupée en mémoire par instrument
  const allExecutions = await prisma.execution.findMany({
    where: {
      brokerAccountId: accountDbId,
      instrument: { secType: { in: ["STK", "OPT"] } },
    },
    orderBy: [{ tradeTime: "asc" }, { createdAt: "asc" }],
    include: { instrument: { select: { multiplier: true } } },
  });
  const byInstrument = new Map<string, typeof allExecutions>();
  for (const e of allExecutions) {
    const list = byInstrument.get(e.instrumentId) ?? [];
    list.push(e);
    byInstrument.set(e.instrumentId, list);
  }
  const previousTrip = new Map(allExecutions.map((e) => [e.id, e.roundTripId]));
  // Ancien trip → premier trip qui reprend une de ses exécutions
  const heirs = new Map<string, string>();
  const heldBefore = await quantitiesBeforeHistory(accountDbId, allExecutions);

  for (const [instrumentId, executions] of byInstrument) {
    // Quel fill appartient à quel trip : décidé par les seules quantités
    const { trips: segments, placements } = segmentTrips(
      executions.map((e) => ({
        id: e.id,
        dedupeKey: e.dedupeKey,
        side: e.side,
        quantity: new D(e.quantity).toFixed(4),
        tradeTime: e.tradeTime,
      })),
      (heldBefore.get(instrumentId) ?? new D(0)).toFixed(4)
    );
    const trips: TripDraft[] = segments.map((s) => ({
      openExecutionKey: s.openExecutionKey,
      direction: s.direction,
      openedAt: s.openedAt,
      closedAt: s.closedAt,
      maxQuantity: new D(s.maxQuantity),
      realizedPnl: new D(0),
      realizedPnlBase: new D(0),
      commissions: new D(0),
      allClosesConfirmed: true,
      hasFifo: false,
      openedBeforeHistory: s.openedBeforeHistory,
      executionIds: s.fillIds,
    }));
    // PRU moyen — sert au P&L des exécutions MANUAL (même règle que la
    // réconciliation des positions, via nextAvgCost)
    let avgCost = new D(0);

    for (const [index, e] of executions.entries()) {
      const before = new D(placements[index].before);
      const runningQty = new D(placements[index].after);
      const signed = runningQty.minus(before);
      const current = trips[placements[index].trip];
      const price = new D(e.price);
      const multiplier = new D(e.instrument.multiplier);

      const reducing =
        !before.isZero() && before.isNegative() !== signed.isNegative();

      if (e.source === "MANUAL") {
        if (reducing) {
          const reduced = D.min(before.abs(), signed.abs());
          const dirSign = before.isNegative() ? new D(-1) : new D(1);
          const pnl = price
            .minus(avgCost)
            .times(reduced)
            .times(multiplier)
            .times(dirSign);
          if (
            e.fifoPnlRealized === null ||
            !new D(e.fifoPnlRealized).equals(pnl)
          ) {
            await prisma.execution.update({
              where: { id: e.id },
              data: { fifoPnlRealized: pnl },
            });
          }
          e.fifoPnlRealized = pnl;
        } else if (e.fifoPnlRealized !== null) {
          // Le fill n'est plus réducteur (fill d'ouverture après une
          // suppression/insertion antidatée) : purger le P&L matérialisé,
          // sinon il fuit dans le trip comme un P&L fantôme
          await prisma.execution.update({
            where: { id: e.id },
            data: { fifoPnlRealized: null },
          });
          e.fifoPnlRealized = null;
        }
      }

      avgCost = nextAvgCost(before, avgCost, signed, price);

      current.commissions = current.commissions.plus(new D(e.commission).abs());

      const isReducing =
        !before.isZero() && runningQty.abs().lessThan(before.abs());
      if (e.fifoPnlRealized !== null) {
        const fifo = new D(e.fifoPnlRealized);
        if (!fifo.isZero() || isReducing) {
          current.realizedPnl = current.realizedPnl.plus(fifo);
          current.realizedPnlBase = current.realizedPnlBase.plus(
            fifo.times(new D(e.fxRateToBase))
          );
          current.hasFifo = true;
        }
      }
      if (isReducing && !e.confirmedByActivity) {
        current.allClosesConfirmed = false;
      }
    }

    for (const trip of trips) {
      const status = trip.closedAt ? "CLOSED" : "OPEN";
      const computed = {
        status,
        direction: trip.direction,
        openedAt: trip.openedAt,
        closedAt: trip.closedAt,
        maxQuantity: trip.maxQuantity,
        realizedPnl: trip.hasFifo ? trip.realizedPnl : null,
        realizedPnlBase: trip.hasFifo ? trip.realizedPnlBase : null,
        commissions: trip.commissions,
        pnlConfirmed:
          status === "CLOSED" && trip.allClosesConfirmed && trip.hasFifo,
        openedBeforeHistory: trip.openedBeforeHistory,
      } as const;

      const saved = await prisma.roundTrip.upsert({
        where: {
          brokerAccountId_openExecutionKey: {
            brokerAccountId: accountDbId,
            openExecutionKey: trip.openExecutionKey,
          },
        },
        // Jamais de delete-and-recreate : les annotations journal survivent
        create: {
          brokerAccountId: accountDbId,
          instrumentId,
          openExecutionKey: trip.openExecutionKey,
          ...computed,
        },
        update: computed,
      });

      for (const id of trip.executionIds) {
        const previous = previousTrip.get(id);
        if (previous && previous !== saved.id && !heirs.has(previous)) {
          heirs.set(previous, saved.id);
        }
      }
      await prisma.execution.updateMany({
        where: { id: { in: trip.executionIds } },
        data: { roundTripId: saved.id },
      });
    }
  }

  // Annotations et plan suivi rattaché (au plus un : round_trip_id est unique)
  const legacy = {
    strategy: true,
    tags: true,
    notes: true,
    rating: true,
    tradePlan: { select: { id: true } },
  } as const;
  const replaced = await prisma.roundTrip.findMany({
    where: {
      id: { in: [...heirs.keys()] },
      brokerAccountId: accountDbId,
      executions: { none: {} },
    },
    select: { id: true, ...legacy },
  });
  // Trips annotés vidés sans qu'aucune de leurs exécutions ne passe ailleurs : un relevé Activity
  // a remplacé les exécutions intraday de sa fenêtre par les siennes (autres identifiants). Ils
  // lèguent au trip du même instrument et du même sens ouvert le plus près (trois jours au plus).
  const stranded = await prisma.roundTrip.findMany({
    where: {
      brokerAccountId: accountDbId,
      executions: { none: {} },
      id: { notIn: [...heirs.keys()] },
      OR: [
        { strategy: { not: null } },
        { notes: { not: null } },
        { rating: { not: null } },
        { tags: { isEmpty: false } },
        { tradePlan: { isNot: null } },
      ],
    },
    select: { id: true, instrumentId: true, openedAt: true, direction: true, ...legacy },
  });
  for (const donor of stranded) {
    const around = await prisma.roundTrip.findMany({
      where: {
        brokerAccountId: accountDbId,
        instrumentId: donor.instrumentId,
        executions: { some: {} },
        openedAt: {
          gte: new Date(donor.openedAt.getTime() - ORPHAN_HEIR_WINDOW_MS),
          lte: new Date(donor.openedAt.getTime() + ORPHAN_HEIR_WINDOW_MS),
        },
      },
      select: { id: true, openedAt: true, direction: true },
    });
    const heirId = nearestHeir(
      { openedAt: donor.openedAt.getTime(), direction: donor.direction },
      around.map((t) => ({ id: t.id, openedAt: t.openedAt.getTime(), direction: t.direction }))
    );
    if (heirId) {
      heirs.set(donor.id, heirId);
      replaced.push(donor);
    } else {
      console.warn(`[round-trips] trip annoté ${donor.id} sans successeur : annotations perdues`);
    }
  }
  for (const donor of replaced) {
    const heirId = heirs.get(donor.id)!;
    const heir = await prisma.roundTrip.findUnique({
      where: { id: heirId },
      select: legacy,
    });
    if (!heir) continue;
    const inherited = inheritAnnotations(heir, donor);
    if (inherited) {
      await prisma.roundTrip.update({ where: { id: heirId }, data: inherited });
    }
    // Le plan suivi rattaché suit lui aussi les exécutions : sans ce report,
    // la suppression de l'orphelin le détache (onDelete SetNull) et un trade
    // désormais ouvert plus tôt sort de la fenêtre de rattachement — le plan
    // ne se fermerait plus jamais avec lui. Un conflit (héritier relié entre
    // temps) ne doit pas faire échouer la reconstruction.
    if (donor.tradePlan && !heir.tradePlan) {
      await prisma.tradePlan
        .update({ where: { id: donor.tradePlan.id }, data: { roundTripId: heirId } })
        .catch((e) => console.error(`[round-trips] report du plan ${donor.tradePlan!.id}:`, e));
    } else if (donor.tradePlan) {
      // L'héritier porte déjà un plan (un trade = un plan au plus) : celui du
      // donneur est détaché à la suppression de l'orphelin. Ouvert, l'entretien
      // le rattache à un autre trade libre du contrat, ou le ferme quand la
      // position qu'il partage avec l'héritier se clôt (`plans/upkeep.ts`) ;
      // clos, il ne sera plus rouvert avec ce trade.
      console.warn(
        `[round-trips] plan ${donor.tradePlan.id} détaché : le trade ${heirId} porte déjà un plan`
      );
    }
  }

  // Trips orphelins (leur fill d'ouverture a été supprimé — saisie manuelle)
  await prisma.roundTrip.deleteMany({
    where: { brokerAccountId: accountDbId, executions: { none: {} } },
  });
}
