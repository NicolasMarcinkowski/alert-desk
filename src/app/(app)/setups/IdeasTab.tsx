import Link from "next/link";
import { auth } from "@/lib/auth";
import { getIdeas, type IdeaView } from "@/lib/ideas/queries";
import { FollowButton } from "@/components/plans/FollowButton";
import { Stamp } from "@/components/ui/Stamp";
import { formatDate, formatPrice } from "@/lib/utils/format";

const day = (d: string) => formatDate(new Date(d));

function IdeaCard({ idea }: { idea: IdeaView }) {
  const up = idea.direction === "CALL";
  return (
    <article className="flex flex-col gap-2 rounded-xl border border-edge bg-surface p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-lg font-bold">{idea.symbol}</span>
        <span className={`font-semibold ${up ? "text-accent" : "text-warn"}`}>
          {up ? "Hausse" : "Baisse"}
        </span>
        <Stamp tone={idea.triggered ? "accent" : "mute"}>
          {idea.triggered ? "Entrée franchie" : "Idée IA à l'essai"}
        </Stamp>
        <span className="ml-auto text-xs text-ink-soft">
          {idea.author} · idée du {day(idea.day)}
        </span>
      </div>
      <p className="font-mono">
        Entrée si le titre passe {up ? "au-dessus de" : "sous"} {formatPrice(idea.entryLevel)} · Stop{" "}
        {formatPrice(idea.stopSpot)} · Objectif {formatPrice(idea.targetSpot)}
        <span className="text-ink-soft"> · valable jusqu&apos;au {day(idea.validUntil)}</span>
      </p>
      <p className="text-ink-soft">{idea.thesis}</p>
      {idea.followEventId && (
        <div className="flex justify-end">
          <FollowButton
            prefill={{
              origin: "ALERT",
              originId: idea.followEventId,
              symbol: idea.symbol,
              putCall: idea.direction,
              targetSpot: idea.targetSpot,
              stopSpot: idea.stopSpot,
            }}
          />
        </div>
      )}
    </article>
  );
}

/** Onglet « Idées IA » de la page Signaux : idées d'entrée proposées par un modèle, à l'essai. */
export async function IdeasTab() {
  const session = await auth();
  const { available, subscribed, lastRuns, ideas } = await getIdeas(session!.user.id);
  const current = ideas.filter((i) => i.open || i.followEventId);
  const past = ideas.filter((i) => !current.includes(i));

  return (
    <div className="space-y-5">
      <aside className="rounded-xl bg-accent/5 p-4 text-sm text-ink-soft">
        <strong className="text-ink">À l&apos;essai</strong>
        {" · Chaque matin avant l'ouverture américaine, Claude et Codex lisent chacun le même tableau des vingt titres et proposent au plus trois entrées conditionnelles. L'application contrôle chaque proposition, pose l'alerte d'entrée et mesure le résultat. Aucun avantage n'est prouvé : ce ne sont pas des recommandations. "}
        <Link href="/labo?source=IDEAS" className="text-accent">
          Résultats mesurés →
        </Link>
      </aside>

      {!available ? (
        <p className="rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-warn">
          Aucun modèle n&apos;est branché : ni lanceur sur abonnement (infra/ai-runner), ni clé
          ANTHROPIC_API_KEY sur le serveur.
        </p>
      ) : (
        !subscribed && (
          <p className="rounded-xl border border-edge bg-surface px-4 py-3 text-sm text-ink-soft">
            Tu ne reçois pas les alertes d&apos;entrée de ces idées.{" "}
            <Link href="/reglages?tab=notifs" className="text-accent">
              Les activer dans Réglages › Notifications →
            </Link>
          </p>
        )
      )}

      {lastRuns.map((lastRun) => (
        <section key={lastRun.author} className="text-sm">
          <h2 className="mb-2 text-sm font-semibold">
            Dernier passage de {lastRun.author}, le {day(lastRun.day)}{" "}
            <span className="font-mono text-xs font-normal text-ink-mute">{lastRun.model}</span>
          </h2>
          {lastRun.status === "DONE" ? (
            <>
              <p className="text-ink-soft">
                {lastRun.proposed} idée{lastRun.proposed > 1 ? "s" : ""} proposée
                {lastRun.proposed > 1 ? "s" : ""}, {lastRun.kept} retenue{lastRun.kept > 1 ? "s" : ""}.
              </p>
              {lastRun.summary && <p className="mt-1">{lastRun.summary}</p>}
              {lastRun.rejected.length > 0 && (
                <details className="mt-2 text-ink-soft">
                  <summary className="cursor-pointer text-accent">
                    Propositions écartées ({lastRun.rejected.length})
                  </summary>
                  <ul className="mt-1 list-inside list-disc">
                    {lastRun.rejected.map((r, i) => (
                      <li key={i}>
                        <span className="font-mono">{r.symbol}</span> : {r.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          ) : (
            <p className="text-warn">
              {lastRun.status === "PENDING"
                ? "Passage en cours."
                : lastRun.status === "REFUSED"
                  ? `Le modèle a décliné la demande (${lastRun.error ?? "sans motif"}).`
                  : `Passage en échec : ${(lastRun.error ?? "erreur inconnue").replace(/[.\s]+$/, "")}.`}
            </p>
          )}
        </section>
      ))}

      <section>
        <h2 className="mb-3 text-sm font-semibold">Idées en cours ({current.length})</h2>
        {current.length === 0 ? (
          <p className="rounded-xl border border-edge bg-surface p-4 text-sm text-ink-soft">
            Aucune idée en cours.
          </p>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {current.map((idea) => (
              <IdeaCard key={idea.id} idea={idea} />
            ))}
          </div>
        )}
      </section>

      {past.length > 0 && (
        <details className="rounded-xl border border-edge bg-surface">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">
            Idées passées sur 30 jours ({past.length})
          </summary>
          <div className="overflow-x-auto border-t border-edge">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-edge text-left text-xs text-ink-mute">
                  <th className="px-3 py-2 font-medium">Idée</th>
                  <th className="px-3 py-2 font-medium">Titre</th>
                  <th className="px-3 py-2 font-medium">Sens</th>
                  <th className="px-3 py-2 font-medium">Entrée</th>
                  <th className="px-3 py-2 font-medium">Issue</th>
                </tr>
              </thead>
              <tbody>
                {past.map((idea) => (
                  <tr key={idea.id} className="border-b border-edge-soft last:border-0">
                    <td className="px-3 py-2 font-mono text-xs">{idea.day}</td>
                    <td className="px-3 py-2 font-mono">{idea.symbol}</td>
                    <td className="px-3 py-2 text-xs text-ink-soft">
                      {idea.direction === "CALL" ? "Hausse" : "Baisse"}
                    </td>
                    <td className="px-3 py-2 font-mono">{formatPrice(idea.entryLevel)}</td>
                    <td className="px-3 py-2 text-xs text-ink-soft">
                      {idea.triggered === null
                        ? "non suivie"
                        : idea.triggered
                          ? "entrée franchie"
                          : "entrée jamais franchie"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
