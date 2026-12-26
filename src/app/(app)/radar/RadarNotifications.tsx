"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ActionStatus, SaveButton, type Feedback } from "@/components/ui/SaveButton";

type Channels = { telegram: boolean; discord: boolean };

export function RadarNotifications({
  preferences,
  available,
  subscribeAction,
}: {
  preferences: Channels;
  available: Channels;
  subscribeAction: (data: FormData) => Promise<void>;
}) {
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const pending = feedback?.kind === "pending";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    // Lire les cases avant de les désactiver pendant la requête.
    const data = new FormData(event.currentTarget);
    setFeedback({ kind: "pending", text: "Enregistrement…" });
    try {
      await subscribeAction(data);
      setFeedback({ kind: "ok", text: "Enregistré" });
    } catch {
      setFeedback({ kind: "error", text: "Enregistrement non confirmé. Vérifie ta connexion et réessaie." });
    }
  }

  return (
    <form action={subscribeAction} onSubmit={submit} onChange={() => setFeedback(null)}>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 text-sm">
        {(["telegram", "discord"] as const).map((name) => (
          <label key={name} className="flex items-center gap-2 capitalize">
            <input
              type="checkbox"
              name={name}
              defaultChecked={preferences[name]}
              disabled={pending || !available[name]}
              className="size-4 accent-accent"
            />
            {name}
          </label>
        ))}
        <SaveButton feedback={feedback} />
        <Link href="/reglages?tab=notifs" className="text-accent">
          Configurer les canaux →
        </Link>
      </div>
      <ActionStatus feedback={feedback?.kind === "error" ? feedback : null} />
    </form>
  );
}
