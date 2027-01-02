"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ActionStatus, SaveButton, type Feedback } from "@/components/ui/SaveButton";
import { Stamp } from "@/components/ui/Stamp";

export interface ChannelsState {
  telegram: { configured: boolean; botConfigured: boolean };
  discord: { configured: boolean };
}

/** Un fournisseur des idées IA tel que la case l'annonce : qui est appelé, et qui paie l'appel. */
export interface IdeasProviderNotice {
  label: string;
  /** « abonnement, par le lanceur du NAS » ou « clé d'API, facturée à l'usage » */
  routeLabel: string;
  solicited: boolean;
  /** État du moment, en deux ou trois mots */
  title: string;
}

type Channel = keyof ChannelsState;
type Setting = "morningBrief" | "aiIdeas" | "ideaDigest";
type Action = Channel | Setting | "test";

const labels = {
  telegram: "Telegram",
  discord: "Discord",
  morningBrief: "Brief du matin",
  ideaDigest: "Bilan IA du soir",
  aiIdeas: "Idées IA à l’essai",
};

function ChannelForm({
  channel, configured, busy, feedback, onEdit, onSave, children,
}: {
  channel: Channel;
  configured: boolean;
  busy: boolean;
  feedback: Feedback | null;
  onEdit: () => void;
  onSave: (value: string) => Promise<boolean>;
  children: ReactNode;
}) {
  const [value, setValue] = useState("");
  const name = labels[channel];
  const field = channel === "telegram" ? "Chat ID" : "URL du webhook";
  const placeholder = channel === "telegram" ? "Chat ID (ex. 123456789)" : "https://discord.com/api/webhooks/…";

  return (
    <form
      className="rounded-xl border border-edge bg-surface p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        const trimmed = value.trim();
        if (!busy && trimmed && await onSave(trimmed === "-" ? "" : trimmed)) setValue("");
      }}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{name}</h3>
        {configured && <Stamp tone="accent">Configuré</Stamp>}
      </div>
      <p className="mb-3 text-xs text-ink-soft">{children}</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          aria-label={`${field} ${name}`}
          value={value}
          onChange={(event) => { setValue(event.target.value); onEdit(); }}
          disabled={feedback?.kind === "pending"}
          placeholder={configured ? "•••••• (remplacer, ou « - » pour supprimer)" : placeholder}
          className="min-w-0 flex-1 rounded-lg border border-edge bg-surface-2 px-3 py-2 text-sm outline-none focus:border-accent/60"
        />
        <SaveButton disabled={busy || !value.trim()} feedback={feedback} />
      </div>
      <ActionStatus feedback={feedback?.kind === "error" ? feedback : null} />
    </form>
  );
}

export function NotificationsPanel({
  children,
  channels,
  morningBrief,
  ideaDigest,
  aiIdeas,
  ideasProviders,
}: {
  /** Salons Discord et destinations, placés juste sous les deux canaux */
  children?: ReactNode;
  channels: ChannelsState;
  morningBrief: boolean;
  ideaDigest: boolean;
  aiIdeas: boolean;
  ideasProviders: IdeasProviderNotice[];
}) {
  const router = useRouter();
  const [result, setResult] = useState<(Feedback & { action: Action }) | null>(null);
  const [settings, setSettings] = useState({ morningBrief, aiIdeas, ideaDigest });
  const busy = result?.kind === "pending";
  const feedback = (action: Action) => result?.action === action ? result : null;

  async function perform(action: Action, request: () => Promise<Feedback>) {
    if (busy) return false;
    setResult({ action, kind: "pending", text: action === "test" ? "Envoi du test…" : "Enregistrement…" });
    try {
      const outcome = await request();
      setResult({ action, ...outcome });
      if (outcome.kind === "ok" && action !== "test") router.refresh();
      return outcome.kind === "ok";
    } catch {
      setResult({ action, kind: "error", text: "Erreur réseau. Vérifie ta connexion et réessaie." });
      return false;
    }
  }

  function save(channel: Channel, value: string) {
    return perform(channel, async () => {
      const key = channel === "telegram" ? "telegramChatId" : "discordWebhookUrl";
      const res = await fetch("/api/notifications/channels", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: value }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.ok !== true) {
        return { kind: "error", text: data?.error ?? "Enregistrement non confirmé. Réessaie." };
      }
      return { kind: "ok", text: value ? "Enregistré" : "Supprimé" };
    });
  }

  function toggle(setting: Setting, enabled: boolean) {
    return perform(setting, async () => {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [setting]: enabled }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.[setting] !== enabled) {
        return { kind: "error", text: data?.error ?? "Modification non confirmée. Réessaie." };
      }
      setSettings((prev) => ({ ...prev, [setting]: enabled }));
      const state = enabled ? "activé" : "désactivé";
      return { kind: "ok", text: `${labels[setting]} ${state}${setting === "aiIdeas" ? "es" : ""}` };
    });
  }

  function test() {
    return perform("test", async () => {
      const res = await fetch("/api/notifications/test", { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok) return { kind: "error", text: data?.error ?? "Échec du test." };
      const deliveries = Object.entries(
        (data?.deliveries ?? {}) as Record<string, { ok: boolean; error?: string }>
      );
      if (!deliveries.length) return { kind: "error", text: "Aucun envoi confirmé." };
      return {
        kind: deliveries.every(([, delivery]) => delivery.ok) ? "ok" : "error",
        text: deliveries.map(([name, delivery]) =>
          delivery.ok ? `${name} ✓` : `${name} en échec (${delivery.error ?? "réessaie"})`
        ).join(" · "),
      };
    });
  }

  return (
    <div className="flex flex-col gap-4">
      {(["telegram", "discord"] as const).map((channel) => (
        <ChannelForm
          key={channel}
          channel={channel}
          configured={channels[channel].configured}
          busy={busy}
          feedback={feedback(channel)}
          onEdit={() => { if (feedback(channel)) setResult(null); }}
          onSave={(value) => save(channel, value)}
        >
          {channel === "telegram" ? (
            <>
              Crée un bot via @BotFather, configure son jeton sur le serveur et démarre une
              conversation avec lui. Renseigne ensuite ton chat ID (via @userinfobot).
              {!channels.telegram.botConfigured && (
                <span className="mt-1 block text-warn">TELEGRAM_BOT_TOKEN absent du .env</span>
              )}
            </>
          ) : (
            <>Paramètres du salon → Intégrations → Webhooks → copier l’URL. C’est le salon par défaut : il
              reçoit tout ce qui n’est pas dirigé ailleurs, y compris tes alertes personnelles, tes plans et
              le brief du matin.</>
          )}
        </ChannelForm>
      ))}

      {children}

      {(["morningBrief", "aiIdeas", "ideaDigest"] as const).map((setting) => {
        const pending = feedback(setting)?.kind === "pending";
        return (
          <div key={setting} className="rounded-xl border border-edge bg-surface p-4">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={pending ? !settings[setting] : settings[setting]}
                aria-busy={pending}
                disabled={busy}
                onChange={(event) => toggle(setting, event.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-accent"
              />
              <span>
                <span className="text-sm font-semibold">{labels[setting]}</span>
                <span className="mt-0.5 block text-xs text-ink-soft">
                  {setting === "ideaDigest" ? (
                    <>Une heure après la clôture américaine, reçois les entrées, sorties et résultats simulés des idées IA à l’essai. Part sur Discord, dans le salon des idées IA (et sur Telegram s’il est configuré). Aucun envoi sans activité ou position en cours.</>
                  ) : setting === "morningBrief" ? (
                    <>À 8 h 45, heure de New York, les jours de séance, un message résume les plans
                      ouverts, les échéances proches et le risque engagé. Aucun envoi sans actualité.</>
                  ) : (
                    <>Chaque matin, chaque fournisseur branché propose au plus trois entrées
                      conditionnelles. Tu reçois une alerte quand le niveau d’entrée est franchi.
                      Les résultats sont mesurés dans Signaux › Idées IA. Aucun avantage prouvé.
                      <span className="mt-1.5 block">
                        {ideasProviders.some((p) => p.solicited)
                          ? "Tant qu’au moins une personne coche cette case, ces fournisseurs sont sollicités une fois par jour de bourse, si leur état le permet :"
                          : "Aucun fournisseur n’est branché : cocher cette case n’appelle aucun modèle."}
                      </span>
                      {ideasProviders.map((p) => (
                        <span key={p.label} className="block">
                          {p.label} · {p.solicited ? p.routeLabel : "aucun appel"}
                          {" · "}
                          <span className="whitespace-nowrap text-ink-mute">{p.title.toLowerCase()}</span>
                        </span>
                      ))}
                      <span className="mt-1.5 block">
                        Un fournisseur sur abonnement n’est jamais rejoué sur une API payante.
                      </span></>
                  )}
                </span>
              </span>
            </label>
            <ActionStatus feedback={feedback(setting)} />
          </div>
        );
      })}

      <div>
        <button
          type="button"
          onClick={test}
          disabled={busy}
          className="cursor-pointer rounded-lg border border-edge bg-surface-2 px-4 py-2 text-sm font-medium hover:border-accent/50 disabled:opacity-50"
        >
          Envoyer un message de test (Telegram et salon des alertes personnelles)
        </button>
        <ActionStatus feedback={feedback("test")} />
      </div>
    </div>
  );
}
