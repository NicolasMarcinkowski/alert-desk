/**
 * Plans suivis — recalage de la volatilité, lancé par le moteur après la
 * clôture. Pour chaque plan ouvert à prime estimée, une fois par jour de
 * bourse : lit la cotation de clôture du contrat dans la chaîne d'options,
 * en déduit la volatilité (`recalibratedIv`) et la range dans le plan et dans
 * ses alertes de sortie sur prime. Une cotation absente, trop large ou
 * aberrante ne recale rien : la volatilité précédente reste en usage.
 */

import type { Prisma } from "@/generated/prisma";
import { prisma } from "@/lib/db/client";
import { nyDay, nyMinute, nyWeekday } from "@/lib/marketdata/ny-time";
import { fetchOptionsChain } from "@/lib/marketdata/options-chain";
import { recalibratedIv } from "./estimate";
import { planLabel } from "./plan";
import { planAlertsWhere } from "./store";

/**
 * Créneau à New York : de 16 h 40 (les cotations différées de 15 minutes ont
 * rejoint la clôture, options d'ETF comprises, qui cotent jusqu'à 16 h 15)
 * à 20 h.
 */
export const RECAL_FROM_MINUTE = 1000;
export const RECAL_UNTIL_MINUTE = 1200;
/** Essais par plan et par jour, espacés d'au moins `RETRY_AFTER_MS`. */
const MAX_TRIES_PER_DAY = 3;
const RETRY_AFTER_MS = 30 * 60_000;

interface ChainLeg {
  strike: number;
  bid: number | null;
  ask: number | null;
  /** Symbole du contrat s'il est standard (100 titres, en dollars) */
  standardContract?: string;
}

/** Ce que le recalage lit d'une chaîne d'options. */
export interface ChainQuotes {
  /** Cours du sous-jacent */
  spot: number;
  /** Instant de ce cours, epoch ms */
  marketTimeMs?: number;
  /** Échéance servie, yyyy-mm-dd */
  expiry: string;
  /** Jour de bourse de la donnée, yyyy-mm-dd */
  dataDate: string;
  calls: ChainLeg[];
  puts: ChainLeg[];
}

/** `expiration` : échéance en secondes UTC, comme l'attend Yahoo. */
export type FetchChain = (symbol: string, expiration: number) => Promise<ChainQuotes | null>;

export interface RecalOutcome {
  plan: string;
  /** Nouvelle volatilité, null si rien n'a été recalé */
  iv: number | null;
  detail: string;
}

interface RecalState {
  running: boolean;
  tries: Map<string, { day: string; count: number; at: number }>;
}
const globalRef = globalThis as unknown as { __alertDeskRecal?: RecalState };
const state = () => (globalRef.__alertDeskRecal ??= { running: false, tries: new Map() });

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export async function recalibratePlans(
  opts: { now?: number; force?: boolean; fetchChain?: FetchChain } = {}
): Promise<RecalOutcome[]> {
  const now = opts.now ?? Date.now();
  if (!opts.force) {
    const minute = nyMinute(now);
    if (!nyWeekday(now) || minute < RECAL_FROM_MINUTE || minute >= RECAL_UNTIL_MINUTE) return [];
  }
  const today = nyDay(now);
  const fetchChain = opts.fetchChain ?? fetchOptionsChain;
  const { tries } = state();
  for (const [id, t] of tries) if (t.day !== today) tries.delete(id);

  const plans = await prisma.tradePlan.findMany({
    where: {
      state: "OPEN",
      entryIv: { not: null },
      OR: [{ ivDay: null }, { ivDay: { lt: new Date(`${today}T00:00:00Z`) } }],
    },
  });

  const outcomes: RecalOutcome[] = [];
  for (const plan of plans) {
    const tried = tries.get(plan.id);
    if (
      !opts.force &&
      tried &&
      (tried.count >= MAX_TRIES_PER_DAY || now - tried.at < RETRY_AFTER_MS)
    ) {
      continue;
    }
    tries.set(plan.id, { day: today, count: (tried?.count ?? 0) + 1, at: now });

    const expiry = isoDay(plan.expiry);
    const strike = Number(plan.strike);
    const label = planLabel({ symbol: plan.symbol, expiry, strike, putCall: plan.putCall });
    const unchanged = (detail: string) => outcomes.push({ plan: label, iv: null, detail });
    try {
      const chain = await fetchChain(plan.symbol, Date.parse(`${expiry}T00:00:00Z`) / 1000);
      if (!chain) {
        unchanged("chaîne d'options indisponible");
        continue;
      }
      if (chain.expiry !== expiry) {
        unchanged("échéance absente de la chaîne");
        continue;
      }
      if (chain.dataDate !== today) {
        unchanged(`pas de cotation du jour (données du ${chain.dataDate})`);
        continue;
      }
      const legs = (plan.putCall === "CALL" ? chain.calls : chain.puts).filter(
        (l) => Math.abs(l.strike - strike) < 0.0005
      );
      // Un même prix d'exercice peut porter un contrat ajusté : le standard prime
      const leg = legs.find((l) => l.standardContract) ?? (legs.length === 1 ? legs[0] : null);
      if (!leg) {
        unchanged("contrat absent de la chaîne");
        continue;
      }
      const previous = Number(plan.currentIv ?? plan.entryIv);
      const result = recalibratedIv(
        { putCall: plan.putCall, strike, expiry },
        {
          bid: leg.bid,
          ask: leg.ask,
          spot: chain.spot,
          atMs: chain.marketTimeMs && chain.marketTimeMs > 0 ? chain.marketTimeMs : now,
        },
        previous
      );
      if ("reason" in result) {
        unchanged(result.reason);
        continue;
      }

      const { iv } = result;
      const saved = await prisma.$transaction(async (tx) => {
        // Un plan clos ou supprimé entre-temps n'est plus recalé
        const { count } = await tx.tradePlan.updateMany({
          where: { id: plan.id, state: "OPEN" },
          data: { currentIv: iv.toFixed(6), ivDay: new Date(`${today}T00:00:00Z`) },
        });
        if (count === 0) return false;
        const rules = await tx.alertRule.findMany({
          where: { userId: plan.userId, ...planAlertsWhere(plan.id) },
          select: { id: true, params: true },
        });
        for (const rule of rules) {
          const params = rule.params as Prisma.JsonObject | null;
          const option = params?.option;
          if (!params || !option || typeof option !== "object" || Array.isArray(option)) continue;
          await tx.alertRule.update({
            where: { id: rule.id },
            data: { params: { ...params, option: { ...option, iv } } },
          });
        }
        return true;
      });
      if (saved) {
        outcomes.push({
          plan: label,
          iv,
          detail: `volatilité ${(previous * 100).toFixed(1)} % → ${(iv * 100).toFixed(1)} %`,
        });
      }
    } catch (e) {
      unchanged(`erreur : ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return outcomes;
}

/** Appelé par le moteur à chaque rafraîchissement ; travaille en tâche de fond, hors créneau il ne fait rien. */
export function maybeRecalibratePlans(now = Date.now()): void {
  const s = state();
  if (s.running) return;
  s.running = true;
  void recalibratePlans({ now })
    .then((outcomes) => {
      for (const o of outcomes) console.log(`[plans] recalage ${o.plan} : ${o.detail}`);
    })
    .catch((e) => console.error("[plans] recalage:", e))
    .finally(() => {
      s.running = false;
    });
}
