import type { ReactNode } from "react";
import { Stamp } from "@/components/ui/Stamp";
import type { ProviderState } from "@/lib/ideas/status";
import { formatDate, formatDateTime } from "@/lib/utils/format";

const day = (d: string) => formatDate(new Date(d));

function ago(at: number, now: number): string {
  const min = Math.max(0, Math.round((now - at) / 60_000));
  if (min < 1) return "à l'instant";
  if (min < 90) return `il y a ${min} min`;
  const hours = Math.round(min / 60);
  return hours < 48 ? `il y a ${hours} h` : `il y a ${Math.round(hours / 24)} j`;
}

function loginText(login: NonNullable<ProviderState["login"]>): string {
  const when = login.checkedAt ? ` (vérifié le ${formatDateTime(new Date(login.checkedAt))})` : "";
  if (login.state === "ok") return `Ligne de commande connectée${when}.`;
  if (login.state === "ko") return `Ligne de commande non connectée${when}.`;
  return "Connexion de la ligne de commande non vérifiée.";
}

/**
 * État d'un fournisseur des idées IA : voie d'appel, signe de vie du lanceur,
 * dernier passage, geste utile. Lisible dès avant le tout premier passage.
 * `at` : instant de la lecture (aucune horloge au rendu).
 */
export function ProviderStatus({
  state,
  at,
  children,
}: {
  state: ProviderState;
  at: number;
  children?: ReactNode;
}) {
  const { contact, login, lastRun, lastSuccess } = state;
  return (
    <section className="rounded-xl border border-edge bg-surface p-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="text-sm font-semibold">{state.label}</h2>
        <span className="text-xs text-ink-soft">{state.routeLabel}</span>
        <span className="ml-auto">
          <Stamp tone={state.tone}>{state.title}</Stamp>
        </span>
      </div>
      <dl className="mt-3 grid gap-x-4 gap-y-2 sm:grid-cols-[11rem_minmax(0,1fr)] [&_dt]:text-ink-soft">
        {state.route === "runner" && (
          <>
            <dt>Dernière vérification</dt>
            <dd>
              {contact ? (
                <>
                  {formatDateTime(new Date(contact.at))}{" "}
                  <span className={contact.fresh ? "text-ink-mute" : "text-warn"}>
                    · {ago(contact.at, at)}
                    {contact.fresh ? "" : ", contact perdu"}
                  </span>
                </>
              ) : (
                "Le lanceur n'a jamais interrogé l'application pour ce fournisseur."
              )}
              {login && <span className="block text-xs text-ink-soft">{loginText(login)}</span>}
            </dd>
          </>
        )}
        {state.route === "api" && (
          <>
            <dt>Clé d&apos;API</dt>
            <dd>Présente sur le serveur. Sa validité ne se vérifie qu&apos;à l&apos;appel.</dd>
          </>
        )}
        <dt>Dernier passage</dt>
        <dd>
          {lastRun && <>Le {day(lastRun.day)} · </>}
          {state.result}
          {lastRun && (
            <span className="block font-mono text-xs text-ink-mute">{lastRun.model}</span>
          )}
          {!lastSuccess && state.route !== "none" && (
            <span className="block text-xs text-ink-soft">
              Aucune réponse de modèle reçue à ce jour : rien ne prouve encore qu&apos;il peut
              répondre.
            </span>
          )}
        </dd>
        {lastSuccess && state.successResult && (
          <>
            <dt>Dernière analyse aboutie</dt>
            <dd>
              Le {day(lastSuccess.day)} · {state.successResult}
            </dd>
          </>
        )}
        {state.action && (
          <>
            <dt>À faire</dt>
            <dd className="break-words">{state.action}</dd>
          </>
        )}
      </dl>
      {children}
    </section>
  );
}
