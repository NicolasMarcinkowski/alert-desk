import { Card } from "@/components/ui/Card";
import { ProviderStatus } from "@/components/ideas/ProviderStatus";
import { windowLabel } from "@/lib/ideas/status";
import type { HealthSnapshot } from "@/lib/ops/health";
import type { JobState } from "@/lib/ops/job-status";
import { formatDateTime } from "@/lib/utils/format";

// Statuts d'exploitation : accent / ambre / neutre — jamais le vert ni le
// rouge, réservés au P&L (invariant DA).
const STATE: Record<JobState, { label: string; className: string }> = {
  ok: { label: "OK", className: "border-accent/30 bg-accent/10 text-accent" },
  late: { label: "En retard", className: "border-warn/30 bg-warn/10 text-warn" },
  error: { label: "Erreur", className: "border-warn/30 bg-warn/10 text-warn" },
  idle: {
    label: "Appelée, sans travail récent",
    className: "border-edge bg-surface-2 text-ink-soft",
  },
  never: { label: "Jamais vue", className: "border-edge bg-surface-2 text-ink-mute" },
};

function Chip({ label, className }: { label: string; className: string }) {
  return (
    <span
      className={`inline-flex rounded border px-1.5 py-px text-[11px] font-semibold ${className}`}
    >
      {label}
    </span>
  );
}

function ago(date: Date | null, now: number): string {
  if (!date) return "—";
  const min = Math.max(0, Math.round((now - date.getTime()) / 60000));
  if (min < 1) return "à l'instant";
  if (min < 90) return `il y a ${min} min`;
  const hours = Math.round(min / 60);
  if (hours < 48) return `il y a ${hours} h`;
  return `il y a ${Math.round(hours / 24)} j`;
}

function When({ date, now }: { date: Date | null; now: number }) {
  if (!date) return <span className="text-ink-mute">—</span>;
  return (
    <span>
      {formatDateTime(date)}{" "}
      <span className="text-ink-mute">· {ago(date, now)}</span>
    </span>
  );
}

function details(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  return Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => `${k} ${String(v)}`)
    .join(" · ");
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b border-edge-soft py-2 text-sm last:border-b-0">
      <span className="text-ink-soft">{label}</span>
      <span className="text-right font-mono text-[13px] tabular-nums">{children}</span>
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  RESOLVED: "Mesurées",
  PENDING: "En attente",
  INSUFFICIENT_DATA: "Données insuffisantes",
  NOT_TRIGGERED: "Non déclenchées",
};
const ORIGIN_LABEL: Record<string, string> = { LIVE: "Observé", BACKFILL: "Rejoué" };

export function HealthPanel({ snapshot }: { snapshot: HealthSnapshot }) {
  const now = snapshot.at.getTime();
  const { jobs, yahoo, optionsChain, intraday, radar, outcomes, ideas } = snapshot;
  const incomplete = intraday.coverage.filter((c) => c.incompleteSessions > 0);
  const optionsDown =
    optionsChain.lastFailAt !== null &&
    (optionsChain.lastOkAt === null || optionsChain.lastFailAt > optionsChain.lastOkAt);

  return (
    <div className="flex max-w-5xl flex-col gap-4">
      <Card
        title="Tâches planifiées du NAS"
        subtitle="Chaque appel de cron laisse une trace, même sans travail à faire. « En retard » = plus aucun appel depuis 26 h (74 h autour d'un week-end)."
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm [&_td]:px-2 [&_td]:py-2.5 [&_th]:px-2 [&_th]:pb-2">
            <thead className="text-xs text-ink-mute">
              <tr>
                <th>Tâche</th>
                <th>État</th>
                <th>Dernier appel</th>
                <th>Dernier succès</th>
                <th className="text-right">Durée</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.job} className="border-t border-edge-soft align-top">
                  <td>
                    {j.label}
                    <div className="font-mono text-[11px] text-ink-mute">{j.job}</div>
                    {j.state === "error" && j.lastError ? (
                      <div className="mt-1 max-w-md text-xs text-warn">{j.lastError}</div>
                    ) : details(j.details) ? (
                      <div className="mt-1 text-xs text-ink-soft">{details(j.details)}</div>
                    ) : null}
                  </td>
                  <td>
                    <Chip {...STATE[j.state]} />
                  </td>
                  <td className="text-[13px]">
                    <When date={j.lastCallAt} now={now} />
                  </td>
                  <td className="text-[13px]">
                    <When date={j.lastOkAt} now={now} />
                  </td>
                  <td className="text-right font-mono text-[13px] tabular-nums">
                    {j.lastDurationMs === null ? "—" : `${(j.lastDurationMs / 1000).toFixed(1)} s`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="Yahoo"
          subtitle="Cotations différées, bougies et chaîne d'options. Compteurs depuis le dernier redémarrage du serveur."
          actions={
            yahoo.breakerOpen ? (
              <Chip label="Disjoncteur ouvert" className={STATE.late.className} />
            ) : (
              <Chip label="En service" className={STATE.ok.className} />
            )
          }
        >
          <Row label="Identité présentée">{yahoo.userAgent}</Row>
          <Row label="Budget">{yahoo.maxPerMinute} appels / min</Row>
          <Row label="Réponses correctes">{yahoo.ok}</Row>
          <Row label="Refus pour excès (429)">
            <span className={yahoo.rateLimited > 0 ? "text-warn" : undefined}>
              {yahoo.rateLimited}
            </span>
          </Row>
          <Row label="Autres échecs">{yahoo.failed}</Row>
          <Row label="Dernière réponse correcte">
            <When date={yahoo.lastOkAt ? new Date(yahoo.lastOkAt) : null} now={now} />
          </Row>
          <Row label="Dernier refus (429)">
            <When date={yahoo.last429At ? new Date(yahoo.last429At) : null} now={now} />
          </Row>
          <Row label="Appels en file d'attente">{yahoo.pending}</Row>
          <Row label="Chaîne d'options · dernier succès">
            <When date={optionsChain.lastOkAt ? new Date(optionsChain.lastOkAt) : null} now={now} />
          </Row>
          <Row label="Chaîne d'options · dernier échec">
            <span className={optionsDown ? "text-warn" : undefined}>
              <When
                date={optionsChain.lastFailAt ? new Date(optionsChain.lastFailAt) : null}
                now={now}
              />
            </span>
          </Row>
          {optionsChain.lastFailReason && (
            <p className={`pt-2 text-xs ${optionsDown ? "text-warn" : "text-ink-mute"}`}>
              {optionsChain.lastFailReason}
            </p>
          )}
        </Card>

        <Card
          title="Bougies 5 min"
          subtitle={`Mémoire des backtests · ${intraday.days} derniers jours, séance en cours exclue.`}
          actions={
            intraday.incompleteSessions > 0 ? (
              <Chip
                label={`${intraday.incompleteSessions} séance(s) incomplète(s)`}
                className={STATE.late.className}
              />
            ) : intraday.bars > 0 ? (
              <Chip label="Complètes" className={STATE.ok.className} />
            ) : (
              <Chip label="Vide" className={STATE.never.className} />
            )
          }
        >
          <Row label="Titres">{intraday.symbols}</Row>
          <Row label="Bougies">{intraday.bars.toLocaleString("fr-FR")}</Row>
          <Row label="Séances × titres">{intraday.sessions}</Row>
          <Row label="Dernière bougie">
            <When date={intraday.latest} now={now} />
          </Row>
          <Row label="Radar">
            {radar.enabled ? "actif" : "inactif dans cet environnement"} ·{" "}
            {radar.scannedSymbols}/{radar.universe} titres relevés
          </Row>
          <Row label="Dernier relevé radar">
            <When date={radar.lastScanAt} now={now} />
          </Row>
          <Row label="Signaux radar enregistrés">{radar.signals}</Row>
          {incomplete.length > 0 && (
            <p className="pt-2 text-xs text-warn">
              Séances ni complètes (78 bougies) ni demi-séances (42 ou 43) :{" "}
              {incomplete.map((c) => `${c.symbol} (${c.incompleteSessions})`).join(", ")}. Les
              issues mesurées sur ces séances passeront en « données insuffisantes ».
            </p>
          )}
        </Card>
      </div>

      <Card
        title="Idées IA"
        subtitle={`${ideas.window.open ? "Créneau du passage" : "Prochain créneau"} : ${windowLabel(ideas.window)} · ${
          ideas.subscribers === 0
            ? "aucun inscrit, aucun modèle n'est appelé"
            : `${ideas.subscribers} inscrit${ideas.subscribers > 1 ? "s" : ""}`
        }. Le lanceur sur abonnement consulte l'application toutes les 5 minutes : « contact perdu » après 16 minutes de silence.`}
      >
        <div className="grid gap-3 lg:grid-cols-2">
          {ideas.providers.map((state) => (
            <ProviderStatus key={state.provider} state={state} at={now} />
          ))}
        </div>
      </Card>

      <Card
        title="Issues de signaux"
        subtitle="Alimentent le Laboratoire. « Observé » = signal vu en production ; « Rejoué » = rejeu historique."
      >
        {outcomes.length === 0 ? (
          <p className="text-sm text-ink-soft">
            Aucune issue enregistrée pour l&apos;instant.
          </p>
        ) : (
          <div className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            {outcomes.map((o) => (
              <span key={`${o.origin}-${o.status}`}>
                <span className="text-ink-soft">
                  {ORIGIN_LABEL[o.origin] ?? o.origin} · {STATUS_LABEL[o.status] ?? o.status}
                </span>{" "}
                <span className="font-mono tabular-nums">{o.count.toLocaleString("fr-FR")}</span>
              </span>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
