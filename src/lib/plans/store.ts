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
      },
      select: { id: true },
    });
    for (const alert of exitAlerts(draft)) {
      await tx.alertRule.create({
        data: {
          userId,
          type: alert.type,
          symbol: draft.symbol,
          threshold: alert.threshold.toFixed(6),
          rearmMode: "MANUAL", // un franchissement = une notification
          notifyTelegram: true,
          notifyDiscord: true,
          expiresAt: alertExpiry(draft.expiry),
          params: {
            managedBy: "plans",
            planId: plan.id,
            role: alert.role,
            note: alert.note,
          },
        },
      });
    }
    // Sorties sur la prime estimée : surveillées tant que l'estimation tient
    // (jusqu'à sept jours de l'échéance), sur chaque cotation du sous-jacent.
    if (entryIv !== null) {
      for (const alert of premiumExitAlerts(draft)) {
        await tx.alertRule.create({
          data: {
            userId,
            type: alert.type,
            symbol: draft.symbol,
            threshold: alert.threshold.toFixed(6),
            rearmMode: "MANUAL",
            notifyTelegram: true,
            notifyDiscord: true,
            expiresAt: alertExpiry(lastEstimateDay(draft.expiry)),
            params: {
              managedBy: "plans",
              planId: plan.id,
              role: alert.role,
              note: alert.note,
              option: {
                strike: draft.strike,
                expiry: draft.expiry,
                putCall: draft.putCall,
                iv: entryIv,
              },
            },
          },
        });
      }
    }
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
 * notifieraient un plan clos jusqu'à l'échéance du contrat.
 */
export async function closePlan(
  where: { id: string; userId?: string },
  state: "CLOSED" | "EXPIRED",
  closedAt: Date
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const res = await tx.tradePlan.updateMany({
      where: { ...where, state: "OPEN" },
      data: { state, closedAt },
    });
    if (res.count === 0) return false;
    await tx.alertRule.deleteMany({ where: planAlertsWhere(where.id) });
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
