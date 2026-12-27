"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ActionStatus, SaveButton, type Feedback } from "@/components/ui/SaveButton";

/**
 * Préférences personnelles des Opportunités : préférences
 * désactivées par défaut. Une case de canal reste cochable sans canal
 * configuré (elle s'enregistre, rien ne part) : la désactiver l'effacerait
 * du formulaire et décocherait la préférence en silence.
 */
export function Preferences({
  values,
  configured,
  saveAction,
}: {
  values: { personal: boolean; personalAi: boolean; telegram: boolean; discord: boolean };
  configured: { telegram: boolean; discordSalon: string | null; discordOff: boolean };
  saveAction: (data: FormData) => Promise<void>;
}) {
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [personal, setPersonal] = useState(values.personal);
  const [personalAi, setPersonalAi] = useState(values.personal && values.personalAi);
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

  return (
    <form action={saveAction} onSubmit={submit} onChange={() => setFeedback(null)} className="mt-4 space-y-3">
      <label className="flex items-start gap-2">
        <input className="mt-1 size-4 shrink-0 accent-accent" type="checkbox" name="personal" checked={personal} onChange={(e) => {
          setPersonal(e.target.checked);
          if (!e.target.checked) setPersonalAi(false);
        }} />
        <span>
          Créer une fiche privée pour mes alertes de prix manuelles sur ces titres en séance.
          Les notifications de prix habituelles restent indépendantes.
        </span>
      </label>
      <label className="flex items-start gap-2 pl-6">
        <input className="mt-1 size-4 shrink-0 accent-accent" type="checkbox" name="personalAi"
          disabled={!personal} checked={personalAi} onChange={(e) => setPersonalAi(e.target.checked)} />
        <span>
          Autoriser aussi un avis sur ces fiches si le pilote IA est actif.
          OpenAI reçoit les données de marché, le sens et les actualités disponibles.
          Mon seuil, mon compte et mon portefeuille restent privés.
        </span>
      </label>
      <label className="flex items-start gap-2">
        <input className="mt-1 size-4 shrink-0 accent-accent" type="checkbox" name="telegram" defaultChecked={values.telegram} />
        <span>
          Recevoir sur Telegram les cassures automatiques retenues par le filtre local et encore valables après une minute, indépendamment de l’IA.
          {!configured.telegram && <span className="mt-1 block text-xs text-warn">
            Configure Telegram dans Réglages pour recevoir ces messages.
          </span>}
        </span>
      </label>
      <label className="flex items-start gap-2">
        <input className="mt-1 size-4 shrink-0 accent-accent" type="checkbox" name="discord" defaultChecked={values.discord} />
        <span>
          Recevoir ces mêmes cassures sur Discord, indépendamment de Telegram et du Radar.
          {configured.discordSalon
            ? <span className="mt-1 block break-words text-xs text-ink-soft">Destination · {configured.discordSalon}</span>
            : <span className="mt-1 block text-xs text-warn">{configured.discordOff
              ? "La catégorie Opportunités est désactivée sur Discord. Réactive-la dans Réglages pour recevoir ces messages."
              : "Configure un salon Discord pour les Opportunités dans Réglages."}</span>}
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
