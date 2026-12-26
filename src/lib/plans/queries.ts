/** Plans suivis — lecture pour les pages (server components). */

import { ibkrOwnerId } from "./real-quotes-job";
import { prisma } from "@/lib/db/client";
import { nyDay } from "@/lib/marketdata/ny-time";
import { RULE_BY_KEY } from "@/lib/rules/all";
import { estimateError } from "./estimate-tracker";
import { daysBetween, needsBrokerOrders, planLabel } from "./plan";

export interface PlanView {
  id: string;
  /** Sous-jacent (clé du cours live) */
  symbol: string;
  label: string;
  putCall: "CALL" | "PUT";
  strike: number;
  /** yyyy-mm-dd */
  expiry: string;
  quantity: number;
  /** Jours calendaires avant l'échéance */
  dte: number;
  /** yyyy-mm-dd */
  exitBy: string | null;
  /** Date limite atteinte */
  exitByDue: boolean;
  entryPremium: number;
  targetSpot: number | null;
  stopSpot: number | null;
  targetHit: boolean;
  stopHit: boolean;
  /** Volatilité qui sert à l'estimation ; null = prime non estimée pour ce contrat */
  iv: number | null;
  /** Clôture sur laquelle elle a été recalée (yyyy-mm-dd) ; null = celle de l'entrée */
  ivDay: string | null;
  /** Symbole OCC du contrat (clé des primes réelles) */
  occSymbol: string;
  /** L'utilisateur est le titulaire de la passerelle IBKR : sa prime réelle peut être relevée */
  realQuotes: boolean;
  /** Sorties sur la prime estimée (niveaux de prime), null si non demandées */
  premiumTarget: number | null;
  premiumStop: number | null;
  premiumTargetHit: boolean;
  premiumStopHit: boolean;
  /** Écart médian mesuré entre l'estimation et la cotation réelle (%), null sans mesure */
  estimateErrorPct: number | null;
  /** D'où vient l'idée, en clair */
  origin: string;
  /** Prix d'ouverture du trade importé rattaché (null tant qu'il n'est pas arrivé) */
  filledPremium: number | null;
  /** Échéance trop proche pour s'en remettre aux alertes */
  brokerOrders: boolean;
}

const num = (d: { toString(): string } | null) => (d === null ? null : Number(d));

/** Plans ouverts de l'utilisateur. Un plan clos se retrouve dans le journal, par son trade. */
export async function getPlans(userId: string): Promise<PlanView[]> {
  const [plans, rules] = await Promise.all([
    prisma.tradePlan.findMany({
      where: { userId, state: "OPEN" },
      orderBy: { declaredAt: "desc" },
      include: {
        roundTrip: {
          select: {
            executions: {
              where: { side: "BUY" },
              orderBy: { tradeTime: "asc" },
              take: 1,
              select: { price: true },
            },
          },
        },
      },
    }),
    prisma.alertRule.findMany({
      where: { userId, params: { path: ["managedBy"], equals: "plans" } },
      select: { params: true, threshold: true, lastTriggeredAt: true },
    }),
  ]);
  if (plans.length === 0) return [];

  // Règle du plan par rôle. Niveau franchi = la règle a tiré une fois (elle
  // ne se réarme pas seule).
  const ruleOfPlan = new Map(
    rules.map((r) => {
      const p = r.params as { planId?: unknown; role?: unknown };
      return [
        `${String(p.planId)}|${String(p.role)}`,
        { threshold: Number(r.threshold), hit: r.lastTriggeredAt !== null },
      ] as const;
    })
  );
  const setupIds = plans.flatMap((p) =>
    p.origin === "SETUP" && p.originId ? [p.originId] : []
  );
  const setups = setupIds.length
    ? await prisma.setup.findMany({
        where: { id: { in: setupIds } },
        select: { id: true, strategy: true },
      })
    : [];
  const ruleOf = new Map(setups.map((s) => [s.id, s.strategy]));
  // Alerte d'origine posée par une idée IA : le plan le rappelle
  const eventIds = plans.flatMap((p) =>
    p.origin === "ALERT" && p.originId ? [p.originId] : []
  );
  const ideaEvents = eventIds.length
    ? await prisma.alertEvent.findMany({
        where: {
          id: { in: eventIds },
          rule: { params: { path: ["managedBy"], equals: "ideas" } },
        },
        select: { id: true },
      })
    : [];
  const fromIdea = new Set(ideaEvents.map((e) => e.id));
  const today = nyDay(Date.now());
  const realQuotes = (await ibkrOwnerId()) === userId;

  return plans.map((p) => {
    const expiry = p.expiry.toISOString().slice(0, 10);
    const exitBy = p.exitBy?.toISOString().slice(0, 10) ?? null;
    const rule = p.originId ? ruleOf.get(p.originId) : undefined;
    return {
      id: p.id,
      symbol: p.symbol,
      label: planLabel({
        symbol: p.symbol,
        expiry,
        strike: Number(p.strike),
        putCall: p.putCall,
      }),
      putCall: p.putCall,
      strike: Number(p.strike),
      expiry,
      quantity: Number(p.quantity),
      dte: daysBetween(today, expiry),
      exitBy,
      exitByDue: exitBy !== null && exitBy <= today,
      entryPremium: Number(p.entryPremium),
      targetSpot: num(p.targetSpot),
      stopSpot: num(p.stopSpot),
      targetHit: ruleOfPlan.get(`${p.id}|target`)?.hit ?? false,
      stopHit: ruleOfPlan.get(`${p.id}|stop`)?.hit ?? false,
      iv: num(p.currentIv ?? p.entryIv),
      ivDay: p.ivDay?.toISOString().slice(0, 10) ?? null,
      occSymbol: p.occSymbol,
      realQuotes,
      premiumTarget: ruleOfPlan.get(`${p.id}|premiumTarget`)?.threshold ?? null,
      premiumStop: ruleOfPlan.get(`${p.id}|premiumStop`)?.threshold ?? null,
      premiumTargetHit: ruleOfPlan.get(`${p.id}|premiumTarget`)?.hit ?? false,
      premiumStopHit: ruleOfPlan.get(`${p.id}|premiumStop`)?.hit ?? false,
      estimateErrorPct: estimateError(p.id)?.medianPct ?? null,
      origin:
        p.origin === "SETUP"
          ? `Signal : ${rule ? (RULE_BY_KEY.get(rule)?.label ?? rule) : "supprimé"}`
          : p.origin === "ALERT"
            ? fromIdea.has(p.originId ?? "")
              ? "Idée IA à l'essai"
              : "Alerte déclenchée"
            : "Saisie libre",
      filledPremium: num(p.roundTrip?.executions[0]?.price ?? null),
      brokerOrders: needsBrokerOrders(expiry, today),
    };
  });
}
