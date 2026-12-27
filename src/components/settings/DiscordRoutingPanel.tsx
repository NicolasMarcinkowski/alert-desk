"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ActionStatus, SaveButton, type Feedback } from "@/components/ui/SaveButton";
import { Stamp } from "@/components/ui/Stamp";
import type { DiscordSettings, SalonView } from "@/lib/notify/destinations";
import { CATEGORIES, MAX_DESTINATIONS, PRIVATE, type Category } from "@/lib/notify/routing";
import { formatDateTime } from "@/lib/utils/format";

type Done = Feedback & { key: string };

async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> | null }> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { ok: res.ok, data: await res.json().catch(() => null) };
}

const lastTest = (salon: SalonView) =>
  salon.lastTestAt
    ? `Dernier essai : ${formatDateTime(new Date(salon.lastTestAt))} · ${salon.lastTestOk ? "accepté par Discord" : "en échec"}`
    : "Jamais essayé";

/**
 * Salons Discord et destination de chaque type de message. Les adresses des
 * webhooks ne reviennent jamais du serveur : on ne voit ici que des noms.
 */
export function DiscordRoutingPanel({ settings }: { settings: DiscordSettings }) {
  const router = useRouter();
  const [result, setResult] = useState<Done | null>(null);
  // Choix d'un salon dédié pour une catégorie privée, en attente de confirmation
  const [pendingPrivate, setPendingPrivate] = useState<{ category: Category; destinationId: string; confirmed: boolean } | null>(null);
  const busy = result?.kind === "pending";
  const feedback = (key: string) => (result?.key === key ? result : null);
  const salons = [...(settings.defaultSalon ? [settings.defaultSalon] : []), ...settings.salons];
  const names = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label]));

  async function perform(key: string, pendingText: string, request: () => Promise<Feedback>) {
    if (busy) return false;
    setResult({ key, kind: "pending", text: pendingText });
    try {
      const outcome = await request();
      setResult({ key, ...outcome });
      if (outcome.kind === "ok") router.refresh();
      return outcome.kind === "ok";
    } catch {
      setResult({ key, kind: "error", text: "Erreur réseau. Vérifie ta connexion et réessaie." });
      return false;
    }
  }

  function test(salon: SalonView) {
    return perform(`test:${salon.id}`, "Envoi…", async () => {
      const { ok, data } = await call("/api/notifications/destinations/test", "POST", { destination: salon.id });
      if (!ok || typeof data?.text !== "string") return { kind: "error", text: String(data?.error ?? "Essai non confirmé.") };
      const when = typeof data.at === "string" ? ` · ${formatDateTime(new Date(data.at))}` : "";
      // Un essai en échec est daté lui aussi : la ligne « Dernier essai » doit le montrer
      if (!data.accepted) router.refresh();
      return { kind: data.accepted ? "ok" : "error", text: `${data.text}${when}` };
    });
  }

  function remove(salon: SalonView) {
    return perform(`delete:${salon.id}`, "Suppression…", async () => {
      const { ok, data } = await call(`/api/notifications/destinations/${salon.id}`, "DELETE");
      return ok ? { kind: "ok", text: "Salon supprimé" } : { kind: "error", text: String(data?.error ?? "Suppression non confirmée.") };
    });
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const done = await perform("add", "Enregistrement…", async () => {
      const res = await call("/api/notifications/destinations", "POST", {
        label: data.get("label"),
        webhookUrl: data.get("webhookUrl"),
      });
      return res.ok ? { kind: "ok", text: "Salon ajouté" } : { kind: "error", text: String(res.data?.error ?? "Ajout non confirmé.") };
    });
    if (done) form.reset();
  }

  function route(category: Category, value: string, acknowledged = false) {
    const body =
      value === "DEFAULT" || value === "OFF"
        ? { category, mode: value }
        : { category, mode: "DEDICATED", destinationId: value, acknowledged };
    return perform(`route:${category}`, "Enregistrement…", async () => {
      const { ok, data } = await call("/api/notifications/routes", "PUT", body);
      if (!ok) return { kind: "error", text: String(data?.error ?? "Modification non confirmée.") };
      setPendingPrivate(null);
      return { kind: "ok", text: "Enregistré" };
    });
  }

  function choose(category: Category, value: string) {
    // Catégorie privée vers un salon dédié : rien n'est enregistré avant la confirmation
    if (PRIVATE.has(category) && value !== "DEFAULT" && value !== "OFF") {
      setResult(null);
      setPendingPrivate({ category, destinationId: value, confirmed: false });
      return;
    }
    setPendingPrivate(null);
    void route(category, value);
  }

  return (
    <>
      <div className="rounded-xl border border-edge bg-surface p-4">
        <h3 className="text-sm font-semibold">Salons Discord</h3>
        <p className="mt-1 text-xs text-ink-soft">
          Le salon par défaut est le webhook enregistré ci-dessus : rien à ressaisir. Ajoute d’autres salons pour
          séparer les types de messages. Les adresses ne sont jamais réaffichées.
        </p>
        {salons.length === 0 && (
          <p className="mt-3 text-sm text-ink-soft">Aucun salon : enregistre d’abord le webhook Discord ci-dessus.</p>
        )}
        <ul className="mt-3 divide-y divide-edge-soft">
          {salons.map((salon) => (
            <li key={salon.id} className="py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="text-sm font-medium">{salon.label}</span>
                {salon.usedBy.length > 0 && (
                  <span className="text-xs text-ink-soft">reçoit : {salon.usedBy.map((c) => names[c]).join(", ")}</span>
                )}
                <span className="ml-auto flex gap-2">
                  <button
                    type="button"
                    onClick={() => test(salon)}
                    disabled={busy}
                    className="cursor-pointer rounded-lg border border-edge bg-surface-2 px-3 py-1.5 text-xs font-medium hover:border-accent/50 disabled:opacity-50"
                  >
                    Tester ce salon
                  </button>
                  {salon.id !== "default" && (
                    <button
                      type="button"
                      onClick={() => remove(salon)}
                      disabled={busy || salon.usedBy.length > 0}
                      title={salon.usedBy.length > 0 ? "Change d’abord la destination des types de messages qui l’utilisent" : undefined}
                      className="cursor-pointer rounded-lg border border-edge bg-surface-2 px-3 py-1.5 text-xs font-medium hover:border-warn/60 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Supprimer
                    </button>
                  )}
                </span>
              </div>
              <p className="mt-1 text-xs text-ink-mute">{lastTest(salon)}</p>
              <ActionStatus feedback={feedback(`test:${salon.id}`) ?? feedback(`delete:${salon.id}`)} />
            </li>
          ))}
        </ul>
        {settings.salons.length < MAX_DESTINATIONS && (
          <form onSubmit={add} className="mt-3 border-t border-edge-soft pt-3">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                name="label"
                aria-label="Nom du salon"
                required
                maxLength={40}
                placeholder="Nom (ex. Radar)"
                disabled={busy}
                className="min-w-0 rounded-lg border border-edge bg-surface-2 px-3 py-2 text-sm outline-none focus:border-accent/60 sm:w-48"
              />
              <input
                name="webhookUrl"
                aria-label="URL du webhook du salon"
                required
                placeholder="https://discord.com/api/webhooks/…"
                disabled={busy}
                className="min-w-0 flex-1 rounded-lg border border-edge bg-surface-2 px-3 py-2 text-sm outline-none focus:border-accent/60"
              />
              <SaveButton disabled={busy} feedback={feedback("add")} />
            </div>
            <ActionStatus feedback={feedback("add")?.kind === "error" ? feedback("add") : null} />
          </form>
        )}
      </div>

      <div className="rounded-xl border border-edge bg-surface p-4">
        <h3 className="text-sm font-semibold">Où arrive chaque type de message sur Discord</h3>
        <p className="mt-1 text-xs text-ink-soft">
          Par type : le salon par défaut, un salon dédié, ou aucun message. Si un salon est en panne, le message
          n’est envoyé nulle part ailleurs. Telegram n’a qu’une conversation et n’est pas concerné ; tes
          abonnements (Radar, Opportunités, Idées IA, cases des alertes) continuent de décider si un message part.
        </p>
        <ul className="mt-3 divide-y divide-edge-soft">
          {CATEGORIES.map((category) => {
            const current = settings.routes[category.key];
            const asked = pendingPrivate?.category === category.key ? pendingPrivate : null;
            const value = asked ? asked.destinationId : current.mode === "DEDICATED" ? (current.destinationId ?? "DEFAULT") : current.mode;
            return (
              <li key={category.key} className="py-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{category.label}</span>
                      {category.private && <Stamp tone="warn">Privé</Stamp>}
                    </div>
                    <p className="mt-0.5 text-xs text-ink-soft">{category.events}</p>
                  </div>
                  <select
                    aria-label={`Destination Discord · ${category.label}`}
                    value={value}
                    disabled={busy}
                    onChange={(event) => choose(category.key, event.target.value)}
                    className="rounded-lg border border-edge bg-surface-2 px-3 py-2 text-sm outline-none focus:border-accent/60 sm:w-64"
                  >
                    <option value="DEFAULT">Salon par défaut</option>
                    {settings.salons.map((salon) => (
                      <option key={salon.id} value={salon.id}>
                        {salon.label}
                      </option>
                    ))}
                    <option value="OFF">Aucun message Discord</option>
                  </select>
                </div>
                {asked && (
                  <div className="mt-2 rounded-lg border border-warn/40 bg-warn/10 p-3 text-xs">
                    <label className="flex cursor-pointer items-start gap-2">
                      <input
                        type="checkbox"
                        checked={asked.confirmed}
                        onChange={(event) => setPendingPrivate({ ...asked, confirmed: event.target.checked })}
                        className="mt-0.5 size-4 shrink-0 accent-accent"
                      />
                      <span>
                        Ce salon recevra mes alertes privées, mon risque et mes positions. Toute personne qui lit ce
                        salon les verra : je le choisis en connaissance de cause.
                      </span>
                    </label>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        disabled={busy || !asked.confirmed}
                        onClick={() => route(category.key, asked.destinationId, true)}
                        className="cursor-pointer rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-bg disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Confirmer ce salon
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setPendingPrivate(null)}
                        className="cursor-pointer rounded-lg border border-edge bg-surface-2 px-3 py-1.5 text-xs font-medium"
                      >
                        Annuler
                      </button>
                    </div>
                  </div>
                )}
                <ActionStatus feedback={feedback(`route:${category.key}`)} />
              </li>
            );
          })}
          <li className="py-3">
            <span className="text-sm font-medium text-ink-soft">Incidents techniques</span>
            <p className="mt-0.5 text-xs text-ink-mute">
              Aucun message de ce type n’est produit aujourd’hui. Leur destination s’ajoutera avec le premier.
            </p>
          </li>
        </ul>
      </div>
    </>
  );
}
