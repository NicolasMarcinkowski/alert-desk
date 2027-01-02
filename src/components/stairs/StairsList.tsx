import { FreshnessBadge } from "@/components/ui/FreshnessBadge";
import { prisma } from "@/lib/db/client";
import { stairMessage } from "@/lib/stairs/message";
import { STAIR_SYMBOLS, stairsEnabled, stairsFollowed, viewOf } from "@/lib/stairs/worker";

const paris = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** Escaliers intraday récents : le même texte que le message Discord, à son dernier état. */
export async function StairsList() {
  const rows = await prisma.stairEvent.findMany({ orderBy: { createdAt: "desc" }, take: 30 });
  const followed = stairsFollowed(new Date().getTime());
  return (
    <section>
      <h2 className="mb-1 flex flex-wrap items-center gap-2 text-sm font-semibold">
        Escaliers {stairsEnabled() && <FreshnessBadge kind="live" />}
      </h2>
      <p className="mb-3 max-w-3xl text-sm text-ink-soft">
        {`Un niveau connu d'avance (fourchette des 30 premières minutes, extrêmes de la veille) est suivi en direct sur ${STAIR_SYMBOLS.join(", ")} : en formation, déclenché, puis « tient » à +10 et +20 minutes, ou « échoué » dès qu'une minute finit du mauvais côté. Le cours du titre est suivi en direct ; le contrat d'option proposé et sa prime, relevée à chaque marche, viennent de Yahoo avec environ 15 minutes de retard. À l'essai : rien ne prouve un avantage, ce ne sont pas des recommandations.`}
      </p>
      {stairsEnabled() && (
        <p className="mb-3 font-mono text-xs text-ink-soft">
          {followed.length > 0
            ? `En suivi en ce moment : ${followed.join(", ")}`
            : "Aucun titre en suivi en ce moment (niveaux armés en séance, à partir de l'ouverture)."}
        </p>
      )}
      {!stairsEnabled() ? (
        <p className="rounded-xl border border-edge bg-surface p-4 text-sm text-ink-soft">
          L&apos;escalier est éteint sur ce serveur.
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-edge bg-surface p-4 text-sm text-ink-soft">
          Aucun escalier pour l&apos;instant. Le premier apparaîtra en séance, à l&apos;approche d&apos;un niveau.
        </p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {rows.map((row) => (
            <article key={row.id} className="rounded-xl border border-edge bg-surface p-4">
              <p className="mb-1 font-mono text-xs text-ink-mute">{paris.format(row.createdAt)}</p>
              <p className="whitespace-pre-line font-mono text-sm">{stairMessage(viewOf(row))}</p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
