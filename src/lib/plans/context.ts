/**
 * Plans suivis — contexte serveur des contrôles de risque et du brief :
 * réglages de l'utilisateur, plans ouverts, cours, change, résultats.
 */

import { prisma } from "@/lib/db/client";
import { getNextEarnings, HORIZON_DAYS } from "@/lib/marketdata/earnings";
import { MACRO_LABELS, macroWhen, upcomingMacroEvents } from "@/lib/marketdata/macro-calendar";
import { nyDay } from "@/lib/marketdata/ny-time";
import { quoteCache } from "@/lib/marketdata/quote-cache";
import { fetchQuote } from "@/lib/marketdata/registry";
import { RULES_UNIVERSE } from "@/lib/rules/all";
import { formatOptionName } from "@/lib/utils/format";
import type { BriefInput } from "./brief";
import { BROKER_ORDERS_BELOW_DTE, daysBetween, SYMBOL_PATTERN } from "./plan";
import { getPlans, type PlanView } from "./queries";
import type { RiskContext } from "./risk";

const FX_TTL_MS = 3_600_000;
/** Après un échec, on ne réinterroge pas le fournisseur à chaque affichage. */
const FX_FAIL_TTL_MS = 600_000;
const globalRef = globalThis as unknown as {
  __alertDeskUsdFx?: Map<string, { rate: number; at: number; ok: boolean }>;
};

/**
 * Taux dollar → devise de base (les options suivies sont cotées en dollars).
 * 1 si la devise est le dollar ou si le taux est indisponible : le pourcentage
 * de capital est alors approché, jamais bloquant.
 */
export async function usdToBase(base: string): Promise<number> {
  if (base === "USD") return 1;
  const cache = (globalRef.__alertDeskUsdFx ??= new Map());
  const hit = cache.get(base);
  if (hit && Date.now() - hit.at < (hit.ok ? FX_TTL_MS : FX_FAIL_TTL_MS)) return hit.rate;
  const quote = await fetchQuote({ kind: "STK", symbol: `USD${base}=X` }).catch(() => null);
  const ok = Boolean(quote?.last && quote.last > 0);
  const rate = ok ? quote!.last : (hit?.rate ?? 1);
  cache.set(base, { rate, at: Date.now(), ok });
  return rate;
}

async function settings(userId: string) {
  const [user, account] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { capital: true, riskPerTradePct: true, maxOpenPlans: true },
    }),
    prisma.brokerAccount.findFirst({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: { baseCurrency: true },
    }),
  ]);
  return {
    capital: user?.capital ? Number(user.capital) : null,
    riskPerTradePct: Number(user?.riskPerTradePct ?? 2),
    maxOpenPlans: user?.maxOpenPlans ?? 3,
    baseCurrency: account?.baseCurrency ?? "EUR",
  };
}

/** Le change ne sert qu'à rapporter un débours au capital : inutile sans capital. */
const fxFor = (capital: number | null, baseCurrency: string) =>
  capital === null ? 1 : usdToBase(baseCurrency);

/** Contexte des contrôles « avant d'acheter » pour un sous-jacent (null = pas encore saisi). */
export async function riskContext(
  userId: string,
  symbol: string | null
): Promise<RiskContext> {
  const ticker = symbol?.trim().toUpperCase() ?? "";
  const valid = SYMBOL_PATTERN.test(ticker) ? ticker : null;
  const etf = RULES_UNIVERSE.find((u) => u.symbol === valid)?.etf === true;
  const [base, open, quote, earnings] = await Promise.all([
    settings(userId),
    prisma.tradePlan.findMany({
      where: { userId, state: "OPEN" },
      select: { symbol: true },
    }),
    valid
      ? (quoteCache.get(valid) ??
        fetchQuote({ kind: "STK", symbol: valid }).catch(() => null))
      : null,
    valid && !etf ? getNextEarnings(valid) : null,
  ]);
  return {
    today: nyDay(Date.now()),
    spot: quote?.last ?? null,
    capital: base.capital,
    fxToBase: await fxFor(base.capital, base.baseCurrency),
    riskPerTradePct: base.riskPerTradePct,
    maxOpenPlans: base.maxOpenPlans,
    openSymbols: open.map((p) => p.symbol),
    earnings: earnings ? { ...earnings, horizonDays: HORIZON_DAYS } : null,
  };
}

/** Données du brief du matin : plans ouverts, options du portefeuille proches de l'échéance, risque. */
export async function briefInput(
  userId: string,
  now = Date.now()
): Promise<{ input: BriefInput; plans: PlanView[] }> {
  const today = nyDay(now);
  const horizon = new Date(now + BROKER_ORDERS_BELOW_DTE * 86_400_000);
  const [base, plans, positions] = await Promise.all([
    settings(userId),
    getPlans(userId),
    prisma.position.findMany({
      where: {
        account: { userId },
        // Une option échue reste en position jusqu'au relevé suivant : elle
        // n'est plus une échéance à venir.
        instrument: {
          secType: "OPT",
          expiry: { gte: new Date(`${today}T00:00:00Z`), lte: horizon },
        },
      },
      select: {
        instrument: {
          select: { underlyingSymbol: true, expiry: true, strike: true, putCall: true },
        },
      },
    }),
  ]);
  return {
    plans,
    input: {
      plans: plans.map((p) => ({
        label: p.label,
        symbol: p.symbol,
        quantity: p.quantity,
        entryPremium: p.filledPremium ?? p.entryPremium,
        targetSpot: p.targetSpot,
        stopSpot: p.stopSpot,
        last: quoteCache.get(p.symbol)?.last ?? null,
        dte: p.dte,
        exitByDue: p.exitByDue,
      })),
      positions: positions.flatMap(({ instrument }) =>
        instrument.expiry
          ? [
              {
                label: formatOptionName(instrument),
                dte: daysBetween(today, instrument.expiry.toISOString().slice(0, 10)),
              },
            ]
          : []
      ),
      capital: base.capital,
      fxToBase: plans.length > 0 ? await fxFor(base.capital, base.baseCurrency) : 1,
      maxOpenPlans: base.maxOpenPlans,
      macro: upcomingMacroEvents(now)
        .filter((e) => e.at > now)
        .map((e) => `${MACRO_LABELS[e.kind].long} ${macroWhen(e.at, now, "Europe/Paris")}`),
    },
  };
}
