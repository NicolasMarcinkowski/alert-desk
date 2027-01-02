/**
 * Plans suivis — écritures. Les alertes de sortie d'un plan sont des règles
 * de prix natives marquées `managedBy: "plans"` dans params (même convention
 * que les alertes de niveaux des setups) : le moteur les évalue à chaque tick.
 */

import { prisma } from "@/lib/db/client";
import type { Prisma } from "@/generated/prisma";
import { buildOccSymbol } from "@/lib/occ";
import { lastEstimateDay, premiumExitAlerts } from "./estimate";
import { alertExpiry, exitAlerts, type PlanDraft } from "./plan";

export function planAlertsWhere(planId: string): Prisma.AlertRuleWhereInput {
  return {
    AND: [
      { params: { path: ["managedBy"], equals: "plans" } },
      { params: { path: ["planId"], equals: planId } },
    ],
  };
}

/**
 * Message d'erreur si l'idée d'origine n'existe pas (ou n'est pas à
 * l'utilisateur), `null` sinon. Un signal doit porter le même titre.
 */
export async function originError(
  userId: string,
  draft: PlanDraft
): Promise<string | null> {
  if (draft.origin === "SETUP") {
    const setup = await prisma.setup.findUnique({
      where: { id: draft.originId! },
      select: { symbol: true },
    });
    return setup?.symbol === draft.symbol ? null : "signal introuvable";
  }
  if (draft.origin === "ALERT") {
    const event = await prisma.alertEvent.findFirst({
      where: { id: draft.originId!, rule: { userId } },
      select: { id: true },
    });
    return event ? null : "alerte introuvable";
  }
  return null;
}

type Tx = Prisma.TransactionClient;

/**
 * Règles de sortie d'un plan : niveaux du sous-jacent, puis sorties sur la
 * prime estimée avec la volatilité `iv` (null : aucune). `after` écarte les
 * règles déjà échues à la réouverture d'un plan (une sortie sur prime cesse
 * sept jours avant l'échéance).
 */
async function createExitRules(
  tx: Tx,
  userId: string,
  planId: string,
  draft: PlanDraft,
  iv: number | null,
  after?: Date
): Promise<void> {
  const live = (expiresAt: Date) => !after || expiresAt > after;
  for (const alert of exitAlerts(draft)) {
    const expiresAt = alertExpiry(draft.expiry);
    if (!live(expiresAt)) continue;
    await tx.alertRule.create({
      data: {
        userId,
        type: alert.type,
        symbol: draft.symbol,
        threshold: alert.threshold.toFixed(6),
        rearmMode: "MANUAL", // un franchissement = une notification
        notifyTelegram: true,
        notifyDiscord: true,
        expiresAt,
        params: {
          managedBy: "plans",
          planId,
          role: alert.role,
          note: alert.note,
        },
      },
    });
  }
  // Sorties sur la prime estimée : surveillées tant que l'estimation tient
  // (jusqu'à sept jours de l'échéance), sur chaque cotation du sous-jacent.
  if (iv === null) return;
  for (const alert of premiumExitAlerts(draft)) {
    const expiresAt = alertExpiry(lastEstimateDay(draft.expiry));
    if (!live(expiresAt)) continue;
    await tx.alertRule.create({
      data: {
        userId,
        type: alert.type,
        symbol: draft.symbol,
        threshold: alert.threshold.toFixed(6),
        rearmMode: "MANUAL",
        notifyTelegram: true,
        notifyDiscord: true,
        expiresAt,
        params: {
          managedBy: "plans",
          planId,
          role: alert.role,
          note: alert.note,
          option: {
            strike: draft.strike,
            expiry: draft.expiry,
            putCall: draft.putCall,
            iv,
          },
        },
      },
    });
  }
}

/**
 * `entryIv` = volatilité figée à la déclaration (null : prime non estimée,
 * donc aucune sortie sur prime — l'appelant refuse la demande en amont).
 */
export async function createPlan(
  userId: string,
  draft: PlanDraft,
  entrySpot: number | null,
  entryIv: number | null
): Promise<string> {
  return prisma.$transaction(async (tx) => {
    const plan = await tx.tradePlan.create({
      data: {
        userId,
        origin: draft.origin,
        originId: draft.originId,
        symbol: draft.symbol,
        strike: draft.strike.toFixed(6),
        expiry: new Date(`${draft.expiry}T00:00:00Z`),
        putCall: draft.putCall,
        occSymbol: buildOccSymbol(draft.symbol, draft.expiry, draft.strike, draft.putCall),
        quantity: String(draft.quantity),
        entryPremium: draft.entryPremium.toFixed(6),
        entrySpot: entrySpot === null ? null : entrySpot.toFixed(6),
        entryIv: entryIv === null ? null : entryIv.toFixed(6),
        targetSpot: draft.targetSpot === null ? null : draft.targetSpot.toFixed(6),
        stopSpot: draft.stopSpot === null ? null : draft.stopSpot.toFixed(6),
        exitBy: draft.exitBy ? new Date(`${draft.exitBy}T00:00:00Z`) : null,
        premiumTargetPct: draft.premiumTargetPct === null ? null : draft.premiumTargetPct.toFixed(6),
        premiumStopPct: draft.premiumStopPct === null ? null : draft.premiumStopPct.toFixed(6),
      },
      select: { id: true },
    });
    await createExitRules(tx, userId, plan.id, draft, entryIv);
    // Le plan porte désormais les sorties réelles : les alertes de niveaux
    // du signal suivi feraient doublon pour cet utilisateur.
    if (draft.origin === "SETUP" && draft.originId) {
      await tx.alertRule.deleteMany({
        where: {
          userId,
          AND: [
            { params: { path: ["managedBy"], equals: "setups" } },
            { params: { path: ["setupId"], equals: draft.originId } },
          ],
        },
      });
    }
    return plan.id;
  });
}

/**
 * Ferme un plan ouvert et retire ses alertes (comme le scanner retire les
 * alertes de niveaux d'un signal résolu). `false` si rien à fermer. Une seule
 * transaction : la fermeture ne se rejoue pas, des alertes restées armées
 * notifieraient un plan clos jusqu'à l'échéance du contrat. `withTrip` :
 * fermeture par l'entretien parce que le trade rattaché s'est clos — seule
 * fermeture que `reopenPlan` défait (jamais un « J'ai vendu »).
 */
export async function closePlan(
  where: { id: string; userId?: string },
  state: "CLOSED" | "EXPIRED",
  closedAt: Date,
  withTrip = false
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const res = await tx.tradePlan.updateMany({
      where: { ...where, state: "OPEN" },
      data: { state, closedAt, closedWithTrip: withTrip && state === "CLOSED" },
    });
    if (res.count === 0) return false;
    await tx.alertRule.deleteMany({ where: planAlertsWhere(where.id) });
    return true;
  });
}

/**
 * Rouvre un plan fermé avec son trade quand ce trade redevient ouvert (vente
 * saisie par erreur puis supprimée, exécution Trade Confirms purgée par le
 * relevé Activity) et recrée ses sorties, dans la même transaction. La
 * volatilité des sorties sur prime est la dernière recalée. `false` si le
 * plan n'est plus dans cet état (passe concurrente, fermeture à la main).
 */
export async function reopenPlan(id: string, roundTripId: string, now: Date): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const res = await tx.tradePlan.updateMany({
      where: { id, roundTripId, state: "CLOSED", closedWithTrip: true },
      data: { state: "OPEN", closedAt: null, closedWithTrip: false },
    });
    if (res.count === 0) return false;
    const plan = await tx.tradePlan.findUniqueOrThrow({ where: { id } });
    // Aucune règle en double si une fermeture avait laissé un reliquat
    await tx.alertRule.deleteMany({ where: planAlertsWhere(id) });
    const iv = plan.currentIv ?? plan.entryIv;
    await createExitRules(
      tx,
      plan.userId,
      id,
      {
        origin: plan.origin,
        originId: plan.originId,
        symbol: plan.symbol,
        putCall: plan.putCall,
        strike: Number(plan.strike),
        expiry: plan.expiry.toISOString().slice(0, 10),
        quantity: Number(plan.quantity),
        entryPremium: Number(plan.entryPremium),
        targetSpot: plan.targetSpot === null ? null : Number(plan.targetSpot),
        stopSpot: plan.stopSpot === null ? null : Number(plan.stopSpot),
        exitBy: plan.exitBy ? plan.exitBy.toISOString().slice(0, 10) : null,
        premiumTargetPct: plan.premiumTargetPct === null ? null : Number(plan.premiumTargetPct),
        premiumStopPct: plan.premiumStopPct === null ? null : Number(plan.premiumStopPct),
      },
      iv === null ? null : Number(iv),
      now
    );
    return true;
  });
}

/** Supprime un plan et ses alertes, ensemble (aucune règle orpheline). */
export async function deletePlan(userId: string, id: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const res = await tx.tradePlan.deleteMany({ where: { id, userId } });
    if (res.count === 0) return false;
    await tx.alertRule.deleteMany({ where: { userId, ...planAlertsWhere(id) } });
    return true;
  });
}
