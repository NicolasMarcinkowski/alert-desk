"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ActionStatus, SaveButton, type Feedback } from "@/components/ui/SaveButton";

/**
 * Préférences personnelles des Opportunités : quatre cases indépendantes,
 * désactivées par défaut. Une case de canal reste cochable sans canal
 * configuré (elle s'enregistre, rien ne part) : la désactiver l'effacerait
 * du formulaire et décocherait la préférence en silence.
 */
export function Preferences({
  values,
  configured,
  saveAction,
}: {
  values: { personal: boolean; telegram: boolean; discord: boolean; advice: boolean };
  configured: { telegram: boolean; discord: boolean };
  saveAction: (data: FormData) => Promise<void>;
}) {
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const pending = feedback?.kind === "pending";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    setFeedback({ kind: "pending", text: "Enregistrement…" });
    try {
      await saveAction(data);
      setFeedback({ kind: "ok", text: "Enregistré" });
    } catch {
      setFeedback({ kind: "error", text: "Enregistrement non confirmé. Vérifie ta connexion et réessaie." });
    }
  }

  const missing = (channel: "telegram" | "discord") =>
    !configured[channel] && (
      <span className="mt-1 block text-xs text-warn">
        {channel === "telegram" ? "Telegram" : "Discord"}
        {" n’est pas configuré dans Réglages : la case s’enregistre, mais rien ne part."}
      </span>
    );

  return (
    <form action={saveAction} onSubmit={submit} onChange={() => setFeedback(null)} className="mt-4 space-y-3">
      <label className="flex items-start gap-2">
        <input className="mt-1 size-4 shrink-0 accent-accent" type="checkbox" name="personal" defaultChecked={values.personal} />
        <span>
          Analyser mes alertes de prix manuelles sur ces titres en séance. Les analyses restent privées.
          Si l’IA est active, les données de marché, le sens et les actualités disponibles sont transmis à OpenAI.
        </span>
      </label>
      <label className="flex items-start gap-2">
        <input className="mt-1 size-4 shrink-0 accent-accent" type="checkbox" name="telegram" defaultChecked={values.telegram} />
        <span>
          Recevoir sur Telegram les cassures automatiques retenues par le filtre local et encore valables après une minute, indépendamment de l’IA.
          {missing("telegram")}
        </span>
      </label>
      <label className="flex items-start gap-2">
        <input className="mt-1 size-4 shrink-0 accent-accent" type="checkbox" name="discord" defaultChecked={values.discord} />
        <span>
          Recevoir ces mêmes cassures sur Discord, dans le salon déjà configuré. Indépendant de Telegram et de l’abonnement au Radar.
          {missing("discord")}
        </span>
      </label>
      <label className="flex items-start gap-2">
        <input className="mt-1 size-4 shrink-0 accent-accent" type="checkbox" name="advice" defaultChecked={values.advice} />
        <span>
          Recevoir aussi, en second message Discord, l’avis IA d’une cassure notifiée quand il est arrivé à temps.
          Suppose la case Discord ci-dessus ; ne remplace ni ne retarde jamais l’alerte. Sans effet tant que l’IA reste en suivi local.
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-4">
        <SaveButton feedback={feedback} />
        <Link className="text-accent" href="/alertes">Créer une alerte de prix →</Link>
        <Link className="text-accent" href="/reglages?tab=notifs">Configurer les canaux →</Link>
      </div>
      <ActionStatus feedback={feedback?.kind === "error" ? feedback : null} />
    </form>
  );
}
