import { SectionTitle } from "@/components/ui/SectionTitle";
import { prisma } from "@/lib/db/client";
import { adviceReport, aiSettings, MODE_LABELS } from "@/lib/opportunities/advice";

const duration = (ms: number) =>
  Math.abs(ms) < 1000
    ? `${Math.round(ms)} ms`
    : `${(ms / 1000).toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;

/**
 * Bilan du pilote d'avis IA : avis rendus, appels évités, tentatives sans avis
 * et délai de l'avis. Mêmes fiches que la liste : les communes et les miennes.
 */
export async function Pilot({ userId, since }: { userId: string; since: Date }) {
  const settings = aiSettings(process.env);
  const rows = await prisma.opportunity.findMany({
    where: { OR: [{ userId: null }, { userId }], detectedAt: { gte: since } },
    select: { analysisState: true, analysis: true },
  });
  const report = adviceReport(
    rows.map((row) => {
      const data = row.analysis as { answerMs?: unknown; lateMs?: unknown } | null;
      return {
        state: row.analysisState,
        answerMs: typeof data?.answerMs === "number" ? data.answerMs : null,
        lateMs: typeof data?.lateMs === "number" ? data.lateMs : null,
      };
    })
  );
  const avoided = [
    [report.avoided.local, "suivi local"],
    [report.avoided.filter, "filtre non favorable"],
    [report.avoided.lateStart, "détection traitée trop tard"],
    [report.avoided.dayLimit, "plafond du jour"],
    [report.avoided.monthLimit, "plafond du mois"],
  ] as const;
  const avoidedTotal = avoided.reduce((n, [count]) => n + count, 0);
  const failed = report.failed.timeout + report.failed.error;
  const cells = [
    ["Fiches", String(report.events)],
    ["Avis rendus", String(report.given)],
    ["Appels évités", String(avoidedTotal)],
    ["Tentatives sans avis", String(failed)],
    ["Délai de l’avis · médiane", report.answer ? duration(report.answer.median) : "—"],
    ["Délai de l’avis · 95e centile", report.answer ? duration(report.answer.p95) : "—"],
  ];
  return (
    <section>
      <SectionTitle n="04" title="Pilote d’avis IA · 90 jours" />
      <div className="rounded-xl border border-edge bg-surface p-4 text-sm">
        <p className="text-xs text-ink-soft">
          Mode actuel : {MODE_LABELS[settings.mode]}
          {settings.mode !== "local" && ` · plafonds ${settings.dailyMax} par jour et ${settings.monthlyMax} par mois (UTC) · attente ${duration(settings.timeoutMs)} au plus`}
          {settings.note && ` · ${settings.note}`}
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-6">
          {cells.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-ink-soft">{label}</dt>
              <dd className="mt-0.5 font-mono text-lg tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {avoidedTotal > 0 && (
          <p className="mt-3 text-xs text-ink-soft">
            Appels évités : {avoided.filter(([count]) => count > 0).map(([count, why]) => `${count} ${why}`).join(" · ")}.
          </p>
        )}
        {(failed > 0 || report.lateAnswers > 0) && (
          <p className="mt-1 text-xs text-warn">
            {[
              report.failed.timeout && `${report.failed.timeout} sans réponse dans le délai`,
              report.failed.error && `${report.failed.error} en erreur`,
              report.lateAnswers && `${report.lateAnswers} réponse(s) arrivée(s) trop tard, non retenue(s)`,
            ].filter(Boolean).join(" · ")}
            {". Une tentative sans avis reste comptée dans les plafonds."}
          </p>
        )}
        <p className="mt-3 text-xs leading-relaxed text-ink-soft">
          L’avis n’est jamais attendu par l’alerte : la notification part au contrôle à +1 min, la mesure est inscrite à
          la détection. Délai mesuré de la détection à la réponse du modèle, sur les avis rendus
          {report.answer && report.answer.n < 30 ? ` (${report.answer.n} seulement : effectif faible)` : ""}.
          Un avis est demandé pour une cassure commune au filtre favorable et pour mes alertes privées analysées ;
          seules les données de marché et les actualités figées sont transmises.
        </p>
      </div>
    </section>
  );
}
