import { signalCode } from "@/lib/notify/reference";
import { IdeaScores } from "./IdeaScores";
import { IdeaPotential } from "./IdeaPotential";
import { followedResults } from "@/lib/ideas/results";
import Link from "next/link";
import { auth } from "@/lib/auth";
import { getIdeas, type IdeaView } from "@/lib/ideas/queries";
import { windowLabel } from "@/lib/ideas/status";
import { ProviderStatus } from "@/components/ideas/ProviderStatus";
import { FollowButton } from "@/components/plans/FollowButton";
import { PaperPortfolios } from "@/components/paper/PaperPortfolios";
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
          {signalCode("idea:"+idea.id)} · {idea.author} · idée du {day(idea.day)}
        </span>
      </div>
      <p className="font-mono">
        Seuil du titre {up ? "à la hausse" : "à la baisse"} · {formatPrice(idea.entryLevel)} · Stop{" "}
        {formatPrice(idea.stopSpot)} · Objectif {formatPrice(idea.targetSpot)}
        <span className="text-ink-soft"> · Entrée possible jusqu’au {day(idea.validUntil)}</span>
      </p>
      <p className="text-ink-soft">{idea.thesis}</p>
      <p className="text-xs text-ink-mute">Niveaux du titre · Aucun contrat d’option sélectionné.</p>
      <IdeaPotential study={idea.potential} />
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
  const { at, subscribed, providers, window, lastAnalyses, ideas } = await getIdeas(
    session!.user.id
  );
  const results = await followedResults(session!.user.id);
  const current = ideas.filter((i) => i.open || i.followEventId);
  const past = ideas.filter((i) => !current.includes(i));
  const solicited = providers.filter((p) => p.solicited).map((p) => p.label);

  return (
    <div className="space-y-5">
      <aside className="rounded-xl bg-accent/5 p-4 text-sm text-ink-soft">
        <strong className="text-ink">À l&apos;essai</strong>
        {" · "}
        {solicited.length === 0
          ? "Aucun modèle n'est appelé pour l'instant. Une fois un fournisseur branché, il lit chaque matin avant l'ouverture américaine le tableau des vingt titres et propose au plus trois entrées conditionnelles."
          : `Chaque matin avant l'ouverture américaine, ${
              solicited.length > 1
                ? `${solicited.join(" et ")} lisent chacun le même tableau des vingt titres et proposent`
                : `${solicited[0]} lit le tableau des vingt titres et propose`
            } au plus trois entrées conditionnelles.`}
        {" L'application contrôle chaque proposition, pose l'alerte d'entrée et mesure le résultat. Aucun avantage n'est prouvé : ce ne sont pas des recommandations. "}
        <Link href="/labo?source=IDEAS" className="text-accent">
          Sous-jacent simulé · coût aller-retour 0,10 % →
        </Link>
      </aside>

      <div className="rounded-xl border border-edge bg-surface px-4 py-3 text-sm">
        <p>
          <span className="text-ink-soft">
            {window.open ? "Créneau du passage : " : "Prochain créneau : "}
          </span>
          {windowLabel(window)}.
        </p>
        <p className="mt-1">
          <span className="text-ink-soft">Ton inscription : </span>
          {subscribed ? (
            "tu reçois une alerte quand le niveau d'entrée d'une idée est franchi."
          ) : (
            <>
              tu ne reçois pas les alertes d&apos;entrée de ces idées.{" "}
              <Link href="/reglages?tab=notifs" className="text-accent">
                Les activer dans Réglages › Notifications →
              </Link>
            </>
          )}
        </p>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        {providers.map((state) => {
          const analysis = lastAnalyses.find((a) => a.provider === state.provider);
          return (
            <ProviderStatus key={state.provider} state={state} at={at}>
              {analysis && (analysis.summary || analysis.rejected.length > 0) && (
                <div className="mt-3 border-t border-edge-soft pt-3">
                  <h3 className="text-xs text-ink-soft">
                    Lecture du marché du {day(analysis.day)}
                  </h3>
                  {analysis.summary && <p className="mt-1">{analysis.summary}</p>}
                  {analysis.rejected.length > 0 && (
                    <details className="mt-2 text-ink-soft">
                      <summary className="cursor-pointer text-accent">
                        Propositions écartées ({analysis.rejected.length})
                      </summary>
                      <ul className="mt-1 list-inside list-disc">
                        {analysis.rejected.map((r, i) => (
                          <li key={i}>
                            <span className="font-mono">{r.symbol}</span> : {r.reason}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              )}
            </ProviderStatus>
          );
        })}
      </div>

      <section className="space-y-2 rounded-xl border border-edge p-4 text-sm">
        <h3 className="font-semibold">Mes options suivies · à l’essai</h3>
        {!results.length && <p>Aucun plan lié à une alerte IA pour le moment.</p>}
        {results.map(r => (
          <p key={r.label}>
            <strong>{r.label}</strong> · {r.closed}/{r.total} plans mesurés
            {r.closed > 0 && <> · {r.wins} gagnants · net {r.net.toFixed(2)} USD · moyenne {(r.net / r.closed).toFixed(2)} USD</>}
            {r.closed < 30 && <span className="text-warn"> · échantillon limité</span>}
          </p>
        ))}
        <p className="text-xs text-ink-soft">
          Trades clôturés du journal en USD, saisis ou confirmés par IBKR, hors exercices et assignations.
          Les prix exécutés intègrent le spread. Les commissions sont déduites.
          La sélection et la taille de tes positions influencent le résultat.
        </p>
      </section>

      <IdeaScores />

      <PaperPortfolios />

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
                  <th className="px-3 py-2 font-medium">Mon alerte</th>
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
                          ? "déclenchée"
                          : "non déclenchée"}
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
