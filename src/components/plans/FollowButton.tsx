"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { nyDay } from "@/lib/marketdata/ny-time";
import { entryIv } from "@/lib/plans/estimate";
import {
  BROKER_ORDERS_BELOW_DTE,
  defaultExitBy,
  needsBrokerOrders,
  SYMBOL_PATTERN,
} from "@/lib/plans/plan";
import {
  checkRules,
  orderNumbers,
  type OrderInput,
  type RiskContext,
} from "@/lib/plans/risk";
import { Stamp } from "@/components/ui/Stamp";
import {
  formatMoney,
  formatPct,
  formatPrice,
  formatSignedMoney,
  formatSignedPct,
} from "@/lib/utils/format";

export interface FollowPrefill {
  origin: "SETUP" | "ALERT" | "MANUAL";
  originId?: string;
  symbol?: string;
  putCall?: "CALL" | "PUT";
  targetSpot?: number;
  stopSpot?: number;
  /** Date limite au plus tard (yyyy-mm-dd), ex. la sortie au temps du signal */
  exitByMax?: string;
}

/** Nombre saisi (virgule ou point), null s'il n'est pas strictement positif. */
function positive(raw: string): number | null {
  const n = Number(raw.trim().replace(",", "."));
  return raw.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
}

function RuleIcon({ ok }: { ok: boolean | null }) {
  const props = {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  if (ok === true) {
    return (
      <svg {...props} className="shrink-0 text-accent" stroke="currentColor">
        <path d="M20 6L9 17l-5-5" />
      </svg>
    );
  }
  if (ok === false) {
    return (
      <svg {...props} className="shrink-0 text-warn" stroke="currentColor">
        <path d="M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" />
      </svg>
    );
  }
  return (
    <svg {...props} className="shrink-0 text-ink-soft" stroke="currentColor">
      <path d="M6 12h12" />
    </svg>
  );
}

/**
 * « J'ai suivi » : déclare l'option achetée sur une idée. Avant de valider, la
 * fenêtre donne les chiffres de l'ordre et contrôle les règles de risque de
 * l'utilisateur (information, jamais blocage). Le serveur arme ensuite les
 * alertes de sortie sur le sous-jacent ; aucun ordre n'est passé.
 */
export function FollowButton({
  prefill,
  label = "J'ai suivi",
  variant = "ghost",
}: {
  prefill: FollowPrefill;
  label?: string;
  variant?: "primary" | "ghost";
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [today, setToday] = useState("");
  const [putCall, setPutCall] = useState<"CALL" | "PUT">(prefill.putCall ?? "CALL");
  const [symbol, setSymbol] = useState(prefill.symbol ?? "");
  const [strike, setStrike] = useState("");
  const [expiry, setExpiry] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [premium, setPremium] = useState("");
  const [target, setTarget] = useState(prefill.targetSpot ? String(prefill.targetSpot) : "");
  const [stop, setStop] = useState(prefill.stopSpot ? String(prefill.stopSpot) : "");
  // Date limite proposée tant que l'utilisateur ne l'a pas saisie lui-même
  const [exitBy, setExitBy] = useState<string | null>(null);
  const [premiumTarget, setPremiumTarget] = useState("");
  const [premiumStop, setPremiumStop] = useState("");
  // Contexte des contrôles et instant de sa réception (l'horloge ne se lit pas au rendu)
  const [ctx, setCtx] = useState<(RiskContext & { at: number }) | null>(null);

  function openForm() {
    setToday(nyDay(Date.now()));
    setPutCall(prefill.putCall ?? "CALL");
    setSymbol(prefill.symbol ?? "");
    setStrike("");
    setExpiry("");
    setQuantity("1");
    setPremium("");
    setTarget(prefill.targetSpot ? String(prefill.targetSpot) : "");
    setStop(prefill.stopSpot ? String(prefill.stopSpot) : "");
    setExitBy(null);
    setPremiumTarget("");
    setPremiumStop("");
    setCtx(null);
    setError(null);
    setOpen(true);
  }

  // Contexte des contrôles (réglages, plans ouverts, cours, résultats) : à
  // l'ouverture puis quand le sous-jacent change, après une courte pause.
  const ticker = symbol.trim().toUpperCase();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const query = SYMBOL_PATTERN.test(ticker) ? `?symbol=${encodeURIComponent(ticker)}` : "";
      fetch(`/api/plans/context${query}`, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: RiskContext | null) => setCtx(data && { ...data, at: Date.now() }))
        .catch(() => {});
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, ticker]);

  let proposed = expiry && today ? defaultExitBy(expiry, today) : null;
  if (proposed && prefill.exitByMax && prefill.exitByMax < proposed) {
    proposed = prefill.exitByMax >= today ? prefill.exitByMax : null;
  }
  const exitByValue = exitBy ?? proposed ?? "";
  const brokerOrders = Boolean(expiry && today && expiry >= today && needsBrokerOrders(expiry, today));

  const strikeN = positive(strike);
  const quantityN = positive(quantity);
  const premiumN = positive(premium);
  const order: OrderInput | null =
    SYMBOL_PATTERN.test(ticker) && strikeN && quantityN && premiumN && expiry
      ? {
          symbol: ticker,
          putCall,
          strike: strikeN,
          expiry,
          quantity: quantityN,
          entryPremium: premiumN,
          targetSpot: positive(target),
        }
      : null;
  const numbers = order
    ? orderNumbers(order, ctx ?? { spot: null, capital: null, fxToBase: 1 })
    : null;
  const checks = order && ctx ? checkRules(order, ctx) : null;
  // La prime de ce contrat peut-elle être estimée ? Sinon, pas de sortie sur prime.
  const estimable = order && ctx ? entryIv(order, { ...ctx, nowMs: ctx.at }) : null;
  const noEstimate = estimable && "reason" in estimable ? estimable.reason : null;
  const riskBroken = checks?.rules.find((r) => r.key === "risk")?.ok === false;

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    // `busy` verrouille la fermeture : il doit retomber même si l'appel échoue
    try {
      const res = await fetch("/api/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          origin: prefill.origin,
          originId: prefill.originId,
          symbol: ticker,
          putCall,
          strike: strikeN,
          expiry,
          quantity: quantityN,
          entryPremium: premiumN,
          targetSpot: positive(target),
          stopSpot: positive(stop),
          exitBy: exitByValue || null,
          premiumTargetPct: noEstimate ? null : positive(premiumTarget),
          premiumStopPct: noEstimate ? null : positive(premiumStop),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? `Erreur HTTP ${res.status}`);
      } else {
        setOpen(false);
        router.refresh();
      }
    } catch {
      setError("Serveur injoignable, réessaie.");
    } finally {
      setBusy(false);
    }
  }

  const inputClass =
    "w-full rounded-lg border bg-surface-2 px-3 py-2 text-sm outline-none focus:border-accent/60";
  const eyebrow =
    "font-mono text-xs font-medium uppercase tracking-[0.16em] text-ink-soft";

  return (
    <>
      <button
        type="button"
        onClick={openForm}
        className={
          variant === "primary"
            ? "cursor-pointer rounded-lg bg-accent/15 px-4 py-2 text-sm font-medium text-accent transition-colors hover:bg-accent/25"
            : "cursor-pointer rounded-lg border border-edge bg-surface px-3 py-1.5 text-xs font-medium transition-colors hover:border-accent/50"
        }
      >
        {label}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-bg/70 p-4 backdrop-blur-sm lg:items-center"
          onClick={() => !busy && setOpen(false)}
        >
          <form
            onSubmit={handleSubmit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl rounded-xl border border-edge bg-surface text-left shadow-2xl"
          >
            <div className="border-b border-edge px-5 py-4">
              <p className={eyebrow}>Avant d&apos;acheter</p>
              <h3 className="mt-1 text-lg font-semibold">Suivre une option achetée</h3>
            </div>

            <div className="grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
              <div className="flex flex-col gap-3 border-edge p-5 lg:border-r">
                {error && (
                  <p className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-warn">
                    {error}
                  </p>
                )}
                <div className="flex gap-2">
                  {(
                    [
                      ["CALL", "Call"],
                      ["PUT", "Put"],
                    ] as const
                  ).map(([value, text]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={putCall === value}
                      onClick={() => setPutCall(value)}
                      className={`cursor-pointer rounded-lg border px-4 py-1.5 text-xs font-medium ${
                        putCall === value
                          ? "border-accent/50 bg-accent/10 text-accent"
                          : "border-edge bg-surface-2 text-ink-soft"
                      }`}
                    >
                      {text}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs text-ink-soft">
                    Sous-jacent
                    <input
                      required
                      value={symbol}
                      onChange={(e) => setSymbol(e.target.value)}
                      readOnly={prefill.origin === "SETUP"}
                      placeholder="NVDA"
                      className={`mt-1 border-edge font-mono uppercase ${inputClass}`}
                    />
                  </label>
                  <label className="text-xs text-ink-soft">
                    Strike
                    <input
                      required
                      inputMode="decimal"
                      value={strike}
                      onChange={(e) => setStrike(e.target.value)}
                      className={`mt-1 border-edge font-mono ${inputClass}`}
                    />
                  </label>
                  <label className="text-xs text-ink-soft">
                    Échéance
                    <input
                      required
                      type="date"
                      min={today}
                      value={expiry}
                      onChange={(e) => setExpiry(e.target.value)}
                      className={`mt-1 border-edge ${inputClass}`}
                    />
                  </label>
                  <label className="text-xs text-ink-soft">
                    Contrats
                    <input
                      required
                      inputMode="numeric"
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                      className={`mt-1 font-mono ${riskBroken ? "border-warn" : "border-edge"} ${inputClass}`}
                    />
                  </label>
                  <label className="col-span-2 text-xs text-ink-soft">
                    Prime payée, par action
                    <input
                      required
                      inputMode="decimal"
                      value={premium}
                      onChange={(e) => setPremium(e.target.value)}
                      className={`mt-1 border-edge font-mono ${inputClass}`}
                    />
                  </label>
                  <label className="text-xs text-ink-soft">
                    Objectif, cours de l&apos;action
                    <input
                      inputMode="decimal"
                      value={target}
                      onChange={(e) => setTarget(e.target.value)}
                      placeholder="facultatif"
                      className={`mt-1 border-edge font-mono ${inputClass}`}
                    />
                  </label>
                  <label className="text-xs text-ink-soft">
                    Stop, cours de l&apos;action
                    <input
                      inputMode="decimal"
                      value={stop}
                      onChange={(e) => setStop(e.target.value)}
                      placeholder="facultatif"
                      className={`mt-1 border-edge font-mono ${inputClass}`}
                    />
                  </label>
                  <label className="text-xs text-ink-soft">
                    Vendre à + … % de la prime
                    <input
                      inputMode="decimal"
                      value={premiumTarget}
                      onChange={(e) => setPremiumTarget(e.target.value)}
                      disabled={noEstimate !== null}
                      placeholder="ex. 100"
                      className={`mt-1 border-edge font-mono disabled:opacity-50 ${inputClass}`}
                    />
                  </label>
                  <label className="text-xs text-ink-soft">
                    Sortir à − … % de la prime
                    <input
                      inputMode="decimal"
                      value={premiumStop}
                      onChange={(e) => setPremiumStop(e.target.value)}
                      disabled={noEstimate !== null}
                      placeholder="ex. 50"
                      className={`mt-1 border-edge font-mono disabled:opacity-50 ${inputClass}`}
                    />
                  </label>
                  <p className="col-span-2 -mt-1 text-xs text-ink-soft">
                    {noEstimate
                      ? `Sorties sur prime indisponibles : ${noEstimate}.`
                      : "Facultatif. La prime est estimée depuis le cours de l'action, jusqu'à sept jours de l'échéance."}
                  </p>
                  <label className="col-span-2 text-xs text-ink-soft">
                    Date limite
                    <input
                      type="date"
                      min={today}
                      max={expiry || undefined}
                      value={exitByValue}
                      onChange={(e) => setExitBy(e.target.value)}
                      className={`mt-1 border-edge ${inputClass}`}
                    />
                  </label>
                </div>
                {brokerOrders && (
                  <p className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
                    {`Moins de ${BROKER_ORDERS_BELOW_DTE} jours d'échéance : la prime bouge trop vite pour une alerte lue à la main. Pose ton ordre de gain et ton stop chez ton courtier dès l'achat.`}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-5 p-5">
                {!order || !numbers ? (
                  <p className="text-sm text-ink-soft">
                    Renseigne le contrat, le nombre de contrats et la prime : les
                    chiffres de l&apos;ordre et le contrôle de tes règles
                    s&apos;affichent ici.
                  </p>
                ) : (
                  <>
                    <section>
                      <h4 className={eyebrow}>
                        <span className="text-accent">01</span>
                        {" · Les chiffres avant l'ordre"}
                      </h4>
                      <dl className="mt-2.5 divide-y divide-edge-soft border-y border-edge">
                        <div className="flex items-baseline justify-between gap-4 py-2.5">
                          <dt className="text-sm">
                            Débours et perte maximale
                            {numbers.outlayPctOfCapital !== null && (
                              <span className={`block text-xs ${riskBroken ? "text-warn" : "text-ink-soft"}`}>
                                {formatPct(numbers.outlayPctOfCapital)} de ton capital
                              </span>
                            )}
                          </dt>
                          <dd className="font-mono text-xl font-medium tabular-nums">
                            {formatMoney(numbers.outlay, "USD", 0)}
                          </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-4 py-2.5">
                          <dt className="text-sm">
                            Seuil de rentabilité à l&apos;échéance
                            {numbers.breakevenMovePct !== null && (
                              <span className="block text-xs text-ink-soft">
                                {formatSignedPct(numbers.breakevenMovePct)} depuis le cours actuel
                              </span>
                            )}
                          </dt>
                          <dd className="font-mono text-xl font-medium tabular-nums">
                            {formatPrice(numbers.breakeven)}
                          </dd>
                        </div>
                        {numbers.gainAtTarget !== null && numbers.rewardRisk !== null && (
                          <div className="flex items-baseline justify-between gap-4 py-2.5">
                            <dt className="text-sm">
                              {numbers.gainAtTarget >= 0
                                ? "Gain à l'objectif, à l'échéance"
                                : "Perte à l'objectif, à l'échéance"}
                              <span className="block text-xs text-ink-soft">
                                {numbers.gainAtTarget >= 0
                                  ? `${numbers.rewardRisk.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} gagné pour 1 risqué`
                                  : "l'objectif ne couvre pas la prime"}
                              </span>
                            </dt>
                            <dd
                              className={`font-mono text-xl font-medium tabular-nums ${
                                numbers.gainAtTarget >= 0 ? "text-gain" : "text-loss"
                              }`}
                            >
                              {formatSignedMoney(numbers.gainAtTarget, "USD")}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </section>

                    {checks && (
                      <section>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className={eyebrow}>
                            <span className="text-accent">02</span> · Tes règles
                          </h4>
                          <Stamp tone={checks.broken > 0 ? "warn" : "accent"}>
                            {checks.broken > 0
                              ? `${checks.broken} règle${checks.broken > 1 ? "s" : ""} non tenue${checks.broken > 1 ? "s" : ""}`
                              : "Règles tenues"}
                          </Stamp>
                        </div>
                        <ul className="mt-2.5 divide-y divide-edge-soft border-y border-edge">
                          {checks.rules.map((rule) => (
                            <li key={rule.key} className="flex items-center gap-3 py-2 text-sm">
                              <RuleIcon ok={rule.ok} />
                              <span className="flex-1">{rule.label}</span>
                              <span
                                className={`font-mono text-xs ${rule.ok === false ? "text-warn" : "text-ink-soft"}`}
                              >
                                {rule.detail}
                              </span>
                            </li>
                          ))}
                        </ul>
                        <p className="mt-2 text-xs text-ink-soft">
                          {checks.hint}{" "}
                          <Link href="/reglages?tab=trading" className="text-accent hover:underline">
                            Modifier mes règles →
                          </Link>
                        </p>
                      </section>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-edge px-5 py-3.5">
              <p className="text-xs text-ink-soft">
                Calcul à l&apos;échéance. Le prix de ton courtier fait foi ; aucun
                ordre n&apos;est passé.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setOpen(false)}
                  className="cursor-pointer rounded-lg border border-edge bg-surface-2 px-4 py-2 text-sm"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="cursor-pointer rounded-lg bg-accent/15 px-4 py-2 text-sm font-medium text-accent hover:bg-accent/25 disabled:opacity-50"
                >
                  {busy ? "Enregistrement…" : "Suivre ce contrat"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
