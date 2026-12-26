"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLiveQuotes } from "@/hooks/useLiveQuotes";
import { useRealQuotes, type RealQuoteView } from "@/hooks/useRealQuotes";
import { FreshnessBadge, marketFreshness } from "@/components/ui/FreshnessBadge";
import { estimatePremium, UNRELIABLE_ABOVE_PCT } from "@/lib/plans/estimate";
import { Stamp } from "@/components/ui/Stamp";
import {
  formatDate,
  formatMoney,
  formatPct,
  formatPrice,
  formatSignedPct,
} from "@/lib/utils/format";
import type { PlanView } from "@/lib/plans/queries";

/**
 * Rail de prix : le cours placé entre le stop (à gauche, ambre) et l'objectif
 * (à droite, accent), pour un call comme pour un put.
 */
function PriceRail({ stop, target, last }: { stop: number; target: number; last: number | null }) {
  const position =
    last === null ? null : Math.min(100, Math.max(0, ((last - stop) / (target - stop)) * 100));
  return (
    <div
      role="img"
      aria-label={
        position === null
          ? "Cours indisponible"
          : `Cours à ${Math.round(position)} % du chemin entre le stop et l'objectif`
      }
      className="relative h-7"
    >
      <div className="absolute inset-x-0 top-3 h-1 rounded-full bg-edge" />
      {position !== null && (
        <div
          className="absolute left-0 top-3 h-1 rounded-full bg-accent/50"
          style={{ width: `${position}%` }}
        />
      )}
      <div className="absolute left-0 top-1 h-5 w-0.5 bg-warn" />
      <div className="absolute right-0 top-1 h-5 w-0.5 bg-accent" />
      {position !== null && (
        <div
          className="absolute top-1.5 -ml-2 size-4 rounded-full border-[3px] border-surface bg-ink"
          style={{ left: `${position}%` }}
        />
      )}
    </div>
  );
}

/** Niveau de sortie : prix, puis distance au cours ou tampon s'il est franchi. */
function Level({
  name,
  level,
  last,
  hit,
  tone,
}: {
  name: string;
  level: number;
  last: number | null;
  hit: string | null;
  tone: "accent" | "warn";
}) {
  return (
    <span className={`inline-flex flex-wrap items-center gap-x-2 ${tone === "accent" ? "text-accent" : "text-warn"}`}>
      {name} {formatPrice(level)}
      {hit ? (
        <Stamp tone={tone}>{hit}</Stamp>
      ) : (
        last !== null && (
          <span className="text-ink-soft">· {formatSignedPct(((level - last) / last) * 100)}</span>
        )
      )}
    </span>
  );
}

function Plan({ plan, real }: { plan: PlanView; real: RealQuoteView | undefined }) {
  const router = useRouter();
  const { quotes, connected } = useLiveQuotes();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const quote = quotes[plan.symbol];
  const freshness = marketFreshness(quote, false, connected);
  const last = quote?.last ?? null;

  async function call(method: "PATCH" | "DELETE", body?: object) {
    setBusy(true);
    setError(null);
    // `busy` désactive les boutons : il doit retomber même si l'appel échoue
    try {
      const res = await fetch(`/api/plans/${plan.id}`, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setError(data.error ?? `Erreur HTTP ${res.status}`);
      else router.refresh();
    } catch {
      setError("Serveur injoignable, réessaie.");
    } finally {
      setBusy(false);
    }
  }

  // Prime estimée au cours et à l'instant de la dernière cotation du sous-jacent
  const estimate =
    plan.iv !== null && quote
      ? estimatePremium(plan, plan.iv, quote.last, quote.ts)
      : null;
  const paid = plan.filledPremium ?? plan.entryPremium;
  // Arrondi à l'affichage : un écart inférieur à 0,05 % n'est ni un gain ni une perte
  const gainPct = (premium: number) => Math.round((premium / paid - 1) * 1000) / 10 || 0;
  const gainClass = (pct: number) => (pct > 0 ? "text-gain" : pct < 0 ? "text-loss" : "");
  const estimatedGainPct = estimate !== null ? gainPct(estimate) : null;
  // Prime réelle cotée par la passerelle IBKR : elle remplace l'estimation
  const quoted = real && real.mid !== null ? { ...real, mid: real.mid } : null;
  const unreliable =
    plan.estimateErrorPct !== null && plan.estimateErrorPct > UNRELIABLE_ABOVE_PCT;

  const buttonClass =
    "cursor-pointer rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors disabled:opacity-50";

  return (
    <li className="flex flex-col gap-3 rounded-lg border border-edge bg-surface px-5 py-4 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5">
        <span className="font-mono text-[15px] font-semibold">{plan.label}</span>
        <span className="font-mono text-xs text-ink-soft">×{plan.quantity}</span>
        <span className="text-xs text-ink-soft">{plan.origin}</span>
        {plan.brokerOrders && <Stamp tone="warn">Ordres à poser chez le courtier</Stamp>}
        {plan.exitByDue && <Stamp tone="warn">Date limite atteinte</Stamp>}
        <span className="ml-auto inline-flex items-center gap-1.5 font-mono text-[13px] tabular-nums">
          {plan.symbol} <span className="font-semibold">{last !== null ? formatPrice(last) : "—"}</span>
          {freshness && <FreshnessBadge kind={freshness} />}
        </span>
      </div>

      {plan.targetSpot !== null && plan.stopSpot !== null && (
        <PriceRail stop={plan.stopSpot} target={plan.targetSpot} last={last} />
      )}
      {(plan.targetSpot !== null || plan.stopSpot !== null) && (
        <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 font-mono text-xs">
          {plan.stopSpot !== null ? (
            <Level
              name="Stop"
              level={plan.stopSpot}
              last={last}
              hit={plan.stopHit ? "touché : sortir" : null}
              tone="warn"
            />
          ) : (
            <span />
          )}
          {plan.targetSpot !== null && (
            <Level
              name="Objectif"
              level={plan.targetSpot}
              last={last}
              hit={plan.targetHit ? "atteint : vendre" : null}
              tone="accent"
            />
          )}
        </div>
      )}

      {(plan.premiumTarget !== null || plan.premiumStop !== null) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs text-ink-soft">
          <span className="font-sans">Sur la prime</span>
          {plan.premiumTarget !== null && (
            <span className="inline-flex flex-wrap items-center gap-x-2">
              vendre à {formatMoney(plan.premiumTarget, "USD")}
              {plan.premiumTargetHit && <Stamp tone="accent">atteint : vendre</Stamp>}
            </span>
          )}
          {plan.premiumStop !== null && (
            <span className="inline-flex flex-wrap items-center gap-x-2">
              sortir à {formatMoney(plan.premiumStop, "USD")}
              {plan.premiumStopHit && <Stamp tone="warn">touché : sortir</Stamp>}
            </span>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-edge-soft pt-3 text-[13px] text-ink-soft">
        <span>
          Prime <span className="font-mono text-ink">{formatMoney(paid, "USD")}</span>
        </span>
        {quoted && (
          <span
            className="inline-flex flex-wrap items-center gap-x-1.5"
            title="Milieu de la fourchette cotée par IBKR ; entre parenthèses, acheteur et vendeur"
          >
            Cotée <span className="font-mono text-ink">{formatMoney(quoted.mid, "USD")}</span>
            <span className={`font-mono ${gainClass(gainPct(quoted.mid))}`}>
              {formatSignedPct(gainPct(quoted.mid))}
            </span>
            <span className="font-mono text-xs">
              ({formatMoney(quoted.bid, "USD")} / {formatMoney(quoted.ask, "USD")})
            </span>
            <FreshnessBadge kind="live" />
          </span>
        )}
        {!quoted && estimate !== null && estimatedGainPct !== null && (
          <span
            className="inline-flex flex-wrap items-center gap-x-1.5"
            title={
              plan.ivDay
                ? `Volatilité recalée sur la clôture du ${formatDate(new Date(plan.ivDay))}`
                : "Volatilité de l'entrée, pas encore recalée sur une clôture"
            }
          >
            Estimée <span className="font-mono text-ink">{formatMoney(estimate, "USD")}</span>
            <span className={`font-mono ${gainClass(estimatedGainPct)}`}>
              {formatSignedPct(estimatedGainPct)}
            </span>
            <FreshnessBadge kind={freshness === "stale" ? "stale" : "estimated"} />
            {unreliable ? (
              <Stamp tone="warn">Estimation peu fiable</Stamp>
            ) : (
              plan.estimateErrorPct !== null && (
                <span className="text-xs">écart mesuré {formatPct(plan.estimateErrorPct)}</span>
              )
            )}
          </span>
        )}
        <span>
          Échéance{" "}
          <span className={`font-mono ${plan.brokerOrders ? "text-warn" : "text-ink"}`}>
            {plan.dte} j
          </span>
        </span>
        {plan.exitBy && !plan.exitByDue && (
          <span>
            Limite <span className="font-mono text-ink">{formatDate(new Date(plan.exitBy))}</span>
          </span>
        )}
        <span className="ml-auto flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Clore le plan ${plan.label} et retirer ses alertes ?`)) {
                void call("PATCH", { action: "close" });
              }
            }}
            className={`${buttonClass} border-accent/50 bg-accent/10 text-accent hover:bg-accent/20`}
          >
            J&apos;ai vendu
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Supprimer le plan ${plan.label} (déclaré par erreur) ?`)) {
                void call("DELETE");
              }
            }}
            className={`${buttonClass} border-edge text-ink-soft hover:border-warn/50`}
          >
            Supprimer
          </button>
        </span>
      </div>
      {error && <p className="text-xs text-warn">{error}</p>}
    </li>
  );
}

export function PlansPanel({ plans }: { plans: PlanView[] }) {
  const real = useRealQuotes(plans.some((p) => p.realQuotes));
  return (
    <ul className="flex flex-col gap-3">
      {plans.map((plan) => (
        <Plan key={plan.id} plan={plan} real={real[plan.occSymbol]} />
      ))}
    </ul>
  );
}
