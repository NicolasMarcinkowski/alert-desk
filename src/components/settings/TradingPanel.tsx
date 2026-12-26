"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function TradingPanel({
  capital,
  riskPerTradePct,
  maxOpenPlans,
}: {
  capital: string | null;
  riskPerTradePct: string;
  maxOpenPlans: number;
}) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [riskPct, setRiskPct] = useState(String(Number(riskPerTradePct)).replace(".", ","));
  const [maxPlans, setMaxPlans] = useState(String(maxOpenPlans));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  async function save() {
    const trimmed = value.trim().replace(",", ".");
    // Garde NaN côté client : Number("20 000") = NaN, que JSON sérialise en
    // null — l'API l'interpréterait comme « effacer le capital ».
    if (trimmed !== "-" && (!Number.isFinite(Number(trimmed)) || Number(trimmed) <= 0)) {
      setMessage({
        kind: "error",
        text: "Montant invalide — nombre positif attendu (ou « - » pour effacer).",
      });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          capital: trimmed === "-" ? null : Number(trimmed),
        }),
      });
      const data = await res.json().catch(() => ({}));
      setMessage(
        res.ok
          ? { kind: "ok", text: "Capital enregistré." }
          : { kind: "error", text: data.error ?? `Erreur HTTP ${res.status}` }
      );
      if (res.ok) {
        setValue("");
        router.refresh();
      }
    } catch {
      setMessage({ kind: "error", text: "Erreur réseau — réessaie." });
    } finally {
      setBusy(false);
    }
  }

  async function saveRules() {
    const pct = Number(riskPct.trim().replace(",", "."));
    const plans = Number(maxPlans.trim());
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100 || !Number.isInteger(plans) || plans < 1) {
      setMessage({
        kind: "error",
        text: "Règles invalides — un pourcentage entre 0 et 100 et un nombre entier de plans.",
      });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ riskPerTradePct: pct, maxOpenPlans: plans }),
      });
      const data = await res.json().catch(() => ({}));
      setMessage(
        res.ok
          ? { kind: "ok", text: "Règles de risque enregistrées." }
          : { kind: "error", text: data.error ?? `Erreur HTTP ${res.status}` }
      );
      if (res.ok) router.refresh();
    } catch {
      setMessage({ kind: "error", text: "Erreur réseau — réessaie." });
    } finally {
      setBusy(false);
    }
  }

  const inputClass =
    "w-full rounded-lg border border-edge bg-surface-2 px-3 py-2 text-sm outline-none focus:border-accent/60";

  const formatted =
    capital !== null
      ? new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(
          Number(capital)
        )
      : null;

  return (
    <div className="flex flex-col gap-4">
      {message && (
        <p
          className={`rounded-lg border px-3 py-2 text-sm ${
            message.kind === "ok"
              ? "border-accent/30 bg-accent/10 text-accent"
              : "border-warn/30 bg-warn/10 text-warn"
          }`}
        >
          {message.text}
        </p>
      )}

      <div className="max-w-140 rounded-xl border border-edge bg-surface p-4">
        <div className="mb-2 flex items-center gap-2">
          <h3 className="text-sm font-semibold">Capital de référence</h3>
          {capital !== null && (
            <span className="rounded border border-edge bg-surface-2 px-1.5 py-px font-mono text-[10px] font-semibold text-ink-soft">
              {formatted}
            </span>
          )}
        </div>
        <p className="mb-3 text-xs text-ink-mute">
          Sert au calcul de taille des positions et au contrôle de tes règles
          de risque (devise de base). Purement indicatif : l&apos;app ne passe
          aucun ordre.
        </p>
        <div className="flex gap-2">
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            inputMode="decimal"
            placeholder={
              capital !== null
                ? "Nouveau montant (ou « - » pour effacer)"
                : "Montant (ex. 20000)"
            }
            className="w-full rounded-lg border border-edge bg-surface-2 px-3 py-2 text-sm outline-none focus:border-accent/60"
          />
          <button
            disabled={busy || !value.trim()}
            onClick={save}
            className="cursor-pointer whitespace-nowrap rounded-lg bg-accent/15 px-4 py-2 text-sm font-medium text-accent hover:bg-accent/25 disabled:opacity-50"
          >
            Enregistrer
          </button>
        </div>
      </div>

      <div className="max-w-140 rounded-xl border border-edge bg-surface p-4">
        <h3 className="mb-2 text-sm font-semibold">Règles de risque</h3>
        <p className="mb-3 text-xs text-ink-mute">
          Contrôlées quand tu déclares une option achetée (« J&apos;ai suivi »).
          Elles t&apos;informent, elles ne bloquent rien.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex-1 text-xs text-ink-soft">
            Risque par trade, en % du capital
            <input
              value={riskPct}
              onChange={(e) => setRiskPct(e.target.value)}
              inputMode="decimal"
              className={`mt-1 font-mono ${inputClass}`}
            />
          </label>
          <label className="flex-1 text-xs text-ink-soft">
            Plans ouverts au plus
            <input
              value={maxPlans}
              onChange={(e) => setMaxPlans(e.target.value)}
              inputMode="numeric"
              className={`mt-1 font-mono ${inputClass}`}
            />
          </label>
          <button
            disabled={busy}
            onClick={saveRules}
            className="cursor-pointer whitespace-nowrap rounded-lg bg-accent/15 px-4 py-2 text-sm font-medium text-accent hover:bg-accent/25 disabled:opacity-50"
          >
            Enregistrer
          </button>
        </div>
      </div>
    </div>
  );
}
