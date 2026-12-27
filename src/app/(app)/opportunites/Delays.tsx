import { SectionTitle } from "@/components/ui/SectionTitle";
import { DELAY_STEPS, STATUS_LABELS, type DelayStats, type DeliveryStatus } from "@/lib/opportunities/delivery";
import { myDeliveryDelays } from "@/lib/opportunities/notify";

const NAMES = { telegram: "Telegram", discord: "Discord" };
const duration = (ms: number) =>
  Math.abs(ms) < 1000
    ? `${Math.round(ms)} ms`
    : `${(ms / 1000).toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;

function Cell({ stats, pick }: { stats: DelayStats | null; pick: "median" | "p95" }) {
  return <td>{stats ? duration(stats[pick]) : "—"}</td>;
}

/** Délais de mes notifications de cassures : cinq instants, médiane et 95e centile, effectifs affichés. */
export async function Delays({ userId, since }: { userId: string; since: Date }) {
  const channels = (await myDeliveryDelays(userId, since)).filter((c) => c.total > 0);
  if (!channels.length) return null;
  return (
    <section>
      <SectionTitle n="03" title="Délais de mes notifications · 90 jours" />
      <div className="grid gap-3 lg:grid-cols-2">
        {channels.map((c) => {
          const accepted = c.counts.ACCEPTED ?? 0;
          const others = (Object.entries(c.counts) as [DeliveryStatus, number][]).filter(([status]) => status !== "ACCEPTED");
          return (
            <div key={c.channel} className="overflow-x-auto rounded-xl border border-edge">
              <table className="w-full whitespace-nowrap text-right text-sm tabular-nums [&_td]:px-4 [&_td]:py-2.5 [&_th]:px-4 [&_th]:py-2.5">
                <thead className="bg-surface text-xs text-ink-soft">
                  <tr>
                    <th className="text-left">
                      {NAMES[c.channel]} ·{" "}
                      <span className={accepted < 30 ? "text-warn" : ""}>{accepted} accepté{accepted > 1 ? "s" : ""}</span> sur {c.total}
                    </th>
                    <th>Médiane</th>
                    <th>95e centile</th>
                  </tr>
                </thead>
                <tbody>
                  {DELAY_STEPS.map(({ key, label }) => (
                    <tr key={key} className={`border-t border-edge ${key === "total" ? "font-medium" : ""}`}>
                      <td className="text-left">{label}</td>
                      <Cell stats={c.steps[key]} pick="median" />
                      <Cell stats={c.steps[key]} pick="p95" />
                    </tr>
                  ))}
                </tbody>
              </table>
              {others.length > 0 && (
                <p className="border-t border-edge px-4 py-2.5 text-xs text-warn">
                  Hors délais : {others.map(([status, n]) => `${n} ${STATUS_LABELS[status]}`).join(" · ")}
                </p>
              )}
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-ink-soft">
        Mes envois seulement, mesurés sur ceux que le service a acceptés ; effectifs inférieurs à 30 en ambre.
        L’acceptation par Telegram ou Discord ne prouve pas la réception sur un téléphone.
        La confirmation attend une minute par construction. Une issue inconnue (délai dépassé, coupure, envoi interrompu) n’est jamais renvoyée, pour ne pas doubler le message.
      </p>
    </section>
  );
}
