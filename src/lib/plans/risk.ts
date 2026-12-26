/**
 * Avant d'acheter — les chiffres de l'ordre et le contrôle des règles de
 * risque de l'utilisateur (fonctions PURES). Rien ne bloque : le contrôle
 * informe, l'utilisateur décide.
 *
 * Tout est calculé À L'ÉCHÉANCE (valeur intrinsèque) : la perte maximale
 * d'une option achetée est sa prime, quel que soit le cours.
 */

import { formatPct } from "@/lib/utils/format";
import { BROKER_ORDERS_BELOW_DTE, daysBetween, type PutCall } from "./plan";

/** Actions par contrat d'option US standard. */
export const CONTRACT_SIZE = 100;

export interface OrderInput {
  symbol: string;
  putCall: PutCall;
  strike: number;
  /** yyyy-mm-dd */
  expiry: string;
  quantity: number;
  /** Prime payée, par action */
  entryPremium: number;
  targetSpot: number | null;
}

export interface RiskContext {
  /** Jour de bourse NY, yyyy-mm-dd */
  today: string;
  /** Dernier cours du sous-jacent, null si inconnu */
  spot: number | null;
  /** Capital de référence en devise de base, null si non renseigné */
  capital: number | null;
  /** Taux devise de l'option → devise de base (1 si identique ou inconnu) */
  fxToBase: number;
  riskPerTradePct: number;
  maxOpenPlans: number;
  /** Sous-jacents des plans déjà ouverts */
  openSymbols: string[];
  /**
   * Prochaine publication de résultats sur `horizonDays` jours (contrat
   * fail-closed de `marketdata/earnings`) ; null = titre sans résultats (ETF).
   */
  earnings: { known: boolean; date: string | null; horizonDays: number } | null;
}

export interface OrderNumbers {
  /** Débours = perte maximale, dans la devise de l'option */
  outlay: number;
  outlayPctOfCapital: number | null;
  breakeven: number;
  /** Mouvement du sous-jacent nécessaire pour atteindre le seuil, en % */
  breakevenMovePct: number | null;
  /** Gain à l'échéance si le sous-jacent finit à l'objectif (peut être négatif) */
  gainAtTarget: number | null;
  /** Gain à l'objectif rapporté au débours */
  rewardRisk: number | null;
}

export function orderNumbers(
  o: OrderInput,
  ctx: Pick<RiskContext, "spot" | "capital" | "fxToBase">
): OrderNumbers {
  const up = o.putCall === "CALL";
  const outlay = o.entryPremium * CONTRACT_SIZE * o.quantity;
  const breakeven = up ? o.strike + o.entryPremium : o.strike - o.entryPremium;
  let gainAtTarget: number | null = null;
  if (o.targetSpot !== null) {
    const intrinsic = Math.max(0, up ? o.targetSpot - o.strike : o.strike - o.targetSpot);
    gainAtTarget = (intrinsic - o.entryPremium) * CONTRACT_SIZE * o.quantity;
  }
  return {
    outlay,
    outlayPctOfCapital:
      ctx.capital !== null && ctx.capital > 0
        ? ((outlay * ctx.fxToBase) / ctx.capital) * 100
        : null,
    breakeven,
    breakevenMovePct:
      ctx.spot !== null && ctx.spot > 0 ? ((breakeven - ctx.spot) / ctx.spot) * 100 : null,
    gainAtTarget,
    rewardRisk: gainAtTarget !== null && outlay > 0 ? gainAtTarget / outlay : null,
  };
}

export interface RuleCheck {
  key: "risk" | "open" | "symbol" | "earnings" | "expiry";
  label: string;
  /** true = tenue, false = non tenue, null = impossible à vérifier */
  ok: boolean | null;
  detail: string;
}

const ordinal = (n: number) => (n === 1 ? "1ᵉʳ" : `${n}ᵉ`);

/**
 * Les cinq règles, dans l'ordre d'affichage. `broken` = règles non tenues ;
 * `hint` = comment revenir sous la limite de risque, s'il y a lieu.
 */
export function checkRules(
  o: OrderInput,
  ctx: RiskContext
): { rules: RuleCheck[]; broken: number; hint: string | null } {
  const { outlayPctOfCapital } = orderNumbers(o, ctx);
  const rules: RuleCheck[] = [];
  let hint: string | null = null;

  const riskLabel = `Risque par trade : ${formatPct(ctx.riskPerTradePct)} au plus`;
  if (outlayPctOfCapital === null) {
    rules.push({ key: "risk", label: riskLabel, ok: null, detail: "capital à renseigner" });
  } else {
    const ok = outlayPctOfCapital <= ctx.riskPerTradePct;
    rules.push({ key: "risk", label: riskLabel, ok, detail: formatPct(outlayPctOfCapital) });
    if (!ok) {
      const perContract =
        (o.entryPremium * CONTRACT_SIZE * ctx.fxToBase * 100) / ctx.capital!;
      const fits = Math.floor(ctx.riskPerTradePct / perContract);
      hint =
        fits >= 1
          ? `Avec ${fits} contrat${fits > 1 ? "s" : ""}, le risque revient à ${formatPct(fits * perContract)}.`
          : "Même un seul contrat dépasse ta limite de risque.";
    }
  }

  const open = ctx.openSymbols.length;
  rules.push({
    key: "open",
    label: `Plans ouverts : ${ctx.maxOpenPlans} au plus`,
    ok: open + 1 <= ctx.maxOpenPlans,
    detail:
      open + 1 <= ctx.maxOpenPlans
        ? `ce serait le ${ordinal(open + 1)}`
        : `déjà ${open} ouvert${open > 1 ? "s" : ""}`,
  });

  const sameSymbol = ctx.openSymbols.includes(o.symbol);
  rules.push({
    key: "symbol",
    label: "Un seul plan par titre",
    ok: !sameSymbol,
    detail: sameSymbol ? `déjà un plan sur ${o.symbol}` : `aucun autre sur ${o.symbol}`,
  });

  const earningsLabel = "Pas de résultats avant l'échéance";
  const e = ctx.earnings;
  if (e === null) {
    rules.push({ key: "earnings", label: earningsLabel, ok: true, detail: "titre sans résultats" });
  } else if (!e.known) {
    rules.push({ key: "earnings", label: earningsLabel, ok: false, detail: "date de résultats inconnue" });
  } else if (e.date !== null) {
    const ok = e.date > o.expiry;
    rules.push({
      key: "earnings",
      label: earningsLabel,
      ok,
      detail: `publication le ${e.date.slice(8)}/${e.date.slice(5, 7)}, ${ok ? "après" : "avant"}`,
    });
  } else if (daysBetween(ctx.today, o.expiry) <= e.horizonDays) {
    rules.push({ key: "earnings", label: earningsLabel, ok: true, detail: "aucune d'ici l'échéance" });
  } else {
    rules.push({
      key: "earnings",
      label: earningsLabel,
      ok: null,
      detail: `calendrier connu sur ${e.horizonDays} jours`,
    });
  }

  const dte = daysBetween(ctx.today, o.expiry);
  rules.push({
    key: "expiry",
    label: `Échéance d'au moins ${BROKER_ORDERS_BELOW_DTE} jours`,
    ok: dte >= BROKER_ORDERS_BELOW_DTE,
    detail: `${dte} j`,
  });

  return { rules, broken: rules.filter((r) => r.ok === false).length, hint };
}
