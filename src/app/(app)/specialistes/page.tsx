import { notFound } from "next/navigation";
import { auth } from "@/lib/auth";
import { SectionTitle } from "@/components/ui/SectionTitle";
import { Stamp } from "@/components/ui/Stamp";
import { PROVIDER_LABELS, type IdeaProvider } from "@/lib/ideas/providers";
import type { Distribution } from "@/lib/specialists/baseline";
import { PROTOCOL } from "@/lib/specialists/protocol";
import { canViewPilot, getPilotView, type EventView, type TaskView } from "@/lib/specialists/queries";
import { VERDICT_LABELS, type GroupReport, type Interval } from "@/lib/specialists/report";
import { Refresh } from "./refresh";

export const dynamic = "force-dynamic";

const NY_CLOCK = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "America/New_York",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const PARIS = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const DAY = new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });

const seconds = (ms: number | null | undefined) =>
  ms == null ? "—" : `${(ms / 1000).toLocaleString("fr-FR", { maximumFractionDigits: ms < 10_000 ? 1 : 0 })} s`;
const spread = (d: Distribution | null) => (d ? `${seconds(d.median)} · ${seconds(d.p95)}` : "—");
const percent = (v: number | null | undefined) =>
  v == null ? "—" : v.toLocaleString("fr-FR", { style: "percent", maximumFractionDigits: 0 });
const points = (v: number | null | undefined) =>
  v == null
    ? "—"
    : `${v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero" })} %`;
const tone = (v: number | null | undefined) => (v == null || v === 0 ? "" : v > 0 ? "text-gain" : "text-loss");
const author = (provider: string) => PROVIDER_LABELS[provider as IdeaProvider] ?? provider;
const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;
const signals = (n: number) => `${n} signa${n > 1 ? "ux" : "l"}`;

function Opinion({ name, task }: { name: string; task: TaskView | undefined }) {
  const answered = task?.state === "ANSWERED" && task.decision;
  const waiting = task?.state === "QUEUED" || task?.state === "RUNNING";
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="w-14 shrink-0 text-xs font-semibold text-ink-soft">{name}</span>
        {!task ? (
          <span className="text-sm text-ink-mute">coupé</span>
        ) : answered ? (
          <Stamp tone={task.decision === "SUIVRE" ? "accent" : "mute"}>
            {task.decision === "SUIVRE" ? "Suivre" : "Passer"}
          </Stamp>
        ) : (
          <span className={`text-sm ${waiting ? "text-ink-soft" : "text-warn"}`}>{task.label}</span>
        )}
        {task?.answeredAfterMs != null ? (
          <span className="font-mono text-[11px] text-ink-mute">{seconds(task.answeredAfterMs)}</span>
        ) : null}
        {task?.simulated ? <span className="text-[11px] text-ink-mute">simulé</span> : null}
      </div>
      {answered && task.reason ? (
        <p className="mt-1 text-xs text-ink-soft">
          {task.reason} {task.risk ? <span className="text-ink-mute">Risque : {task.risk}</span> : null}
        </p>
      ) : answered ? (
        <p className="mt-1 text-xs text-ink-mute">{task.detail ?? "Sans justification."}</p>
      ) : task?.state === "LATE" && task.decision ? (
        <p className="mt-1 text-xs text-ink-mute">
          Avis gardé à part, hors mesure : {task.decision === "SUIVRE" ? "suivre" : "passer"}.
        </p>
      ) : task?.detail ? (
        <p className="mt-1 text-xs text-ink-mute">{task.detail}</p>
      ) : null}
    </div>
  );
}

function Radar({ event }: { event: EventView }) {
  if (!event.radar) return <span className="text-ink-mute">—</span>;
  if (event.radar.status === "RESOLVED") {
    return <span className={tone(event.radar.netPct)}>{points(event.radar.netPct)} net</span>;
  }
  return <span className="text-ink-mute">{event.radar.status === "PENDING" ? "en cours" : "non mesurable"}</span>;
}

const gap = (i: Interval | null) =>
  !i ? "—" : i.low === null || i.high === null ? points(i.mean) : `${points(i.mean)} [${points(i.low)} ; ${points(i.high)}]`;

function ReportRow({ g }: { g: GroupReport }) {
  const missing = g.late + g.refused + g.unavailable;
  return (
    <tr className="border-t border-edge-soft">
      <td className="text-left font-semibold">{author(g.provider)}</td>
      <td>{g.candidates}</td>
      <td>{g.onTime}</td>
      <td>{g.positions}</td>
      <td>{g.abstentions}</td>
      <td className={missing ? "text-warn" : ""}>{missing}</td>
      <td>{percent(g.coverage)}</td>
      <td>{g.measurable}</td>
      <td>{g.sessions}</td>
      <td className={tone(g.radarMean)}>{points(g.radarMean)}</td>
      <td className={tone(g.filterMean)}>{points(g.filterMean)}</td>
      <td>{gap(g.gap)}</td>
    </tr>
  );
}

export default async function SpecialistsPage() {
  const session = await auth();
  if (!canViewPilot(session?.user?.email)) notFound();
  const view = await getPilotView(new Date().getTime());
  const admitted = view.events.filter((e) => e.admitted);
  const excluded = view.events.length - admitted.length;
  const byProvider = (event: EventView, provider: string) => event.tasks.find((t) => t.provider === provider);
  const latencies = [
    ...view.latencies.real.map((l) => ({ ...l, kind: "réel" })),
    ...view.latencies.simulated.map((l) => ({ ...l, kind: "simulé" })),
  ];
  // min-w-0 : dans une grille, une carte ne s'élargit pas à la largeur de son tableau (il défile dedans)
  const cell = "min-w-0 rounded-xl border border-edge bg-surface p-4";
  const table =
    "w-full whitespace-nowrap text-right text-sm tabular-nums [&_td]:px-2.5 [&_td]:py-2.5 [&_th]:px-2.5 [&_th]:pb-2 [&_th]:font-medium";

  return (
    <main className="max-w-6xl space-y-8">
      <Refresh />
      <header>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-lg font-bold">Spécialistes par titre</h1>
          <Stamp tone="warn">À l’essai</Stamp>
          <Stamp tone={view.mode === "live" ? "accent" : "mute"}>{view.modeLabel}</Stamp>
        </div>
        <p className="mt-1 text-sm text-ink-soft">
          Un avis de Claude et de Codex sur chaque signal retenu par le Radar : suivre ou passer pendant une heure.
          Écran privé — aucun message, aucun ordre, aucun portefeuille n’en dépend. Protocole {view.protocolVersion}.
        </p>
      </header>

      <section>
        <SectionTitle n="01" title="État du pilote" />
        <div className="grid gap-3 sm:grid-cols-3">
          <div className={cell}>
            <div className="text-xs text-ink-soft">Mode</div>
            <div className="mt-1 text-sm font-semibold">{view.modeLabel}</div>
            <p className="mt-1 text-xs text-ink-mute">
              {view.mode === "live"
                ? view.runnerToken
                  ? "Le lanceur sur abonnement peut servir les files."
                  : "Jeton du lanceur absent : aucune tâche ne peut être servie."
                : view.mode === "simulate"
                  ? "Un faux modèle interne répond. Ses avis ne veulent rien dire."
                  : view.mode === "collect"
                    ? "Seule la mémoire par titre se remplit."
                    : "Rien ne tourne."}
            </p>
          </div>
          {view.providers.map((p) => (
            <div key={p.provider} className={cell}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">{p.label}</span>
                <Stamp tone={!p.enabled ? "mute" : p.suspended ? "warn" : "accent"}>
                  {!p.enabled ? "Coupé" : p.suspended ? "Suspendu" : "En service"}
                </Stamp>
              </div>
              <p className="mt-2 font-mono text-[13px] tabular-nums text-ink-soft">
                {p.usedToday} / {PROTOCOL.callsPerProviderPerDay} appels aujourd’hui · {p.usedThisMonth} /{" "}
                {PROTOCOL.callsPerProviderPerMonth} ce mois
              </p>
              {p.suspended ? <p className="mt-1 text-xs text-warn">{p.reason}, jusqu’à demain.</p> : null}
            </div>
          ))}
        </div>
      </section>

      <section>
        <SectionTitle
          n="02"
          title={view.day ? `Séance du ${DAY.format(new Date(`${view.day}T12:00:00Z`))}` : "Séance"}
          actions={
            <span className="text-xs text-ink-mute">
              {signals(admitted.length)} pris en charge · {excluded} écarté
              {excluded > 1 ? "s" : ""}
            </span>
          }
        />
        <div className={cell}>
          {!admitted.length ? (
            <p className="py-2 text-sm text-ink-soft">
              {view.mode === "off" || view.mode === "collect"
                ? "Le pilote ne prend aucun signal en charge dans ce mode."
                : "Aucun signal pris en charge pour l’instant."}
            </p>
          ) : (
            <ul className="divide-y divide-edge-soft">
              {admitted.map((e) => (
                <li key={e.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <div className="flex items-baseline gap-3">
                      <span className="font-mono text-[13px] tabular-nums text-ink-soft">
                        {NY_CLOCK.format(e.detectedAt)}
                      </span>
                      <span>
                        <span className="font-semibold">{e.symbol}</span>{" "}
                        <span className="text-sm text-ink-soft">{e.direction > 0 ? "hausse" : "baisse"}</span>
                      </span>
                    </div>
                    <span className="text-sm tabular-nums">
                      <span className="text-xs text-ink-mute">Radar à 1 h : </span>
                      <Radar event={e} />
                    </span>
                  </div>
                  <div className="mt-2 grid gap-x-8 gap-y-3 md:grid-cols-2">
                    <Opinion name="Claude" task={byProvider(e, "claude")} />
                    <Opinion name="Codex" task={byProvider(e, "codex")} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          {view.exclusions.length ? (
            <p className="mt-3 border-t border-edge-soft pt-3 text-xs text-ink-mute">
              Écartés : {view.exclusions.map((x) => `${x.count} × ${x.label}`).join(" · ")}.
            </p>
          ) : null}
        </div>
      </section>

      <section>
        <SectionTitle n="03" title="Bilan des vrais auteurs" />
        <div className={cell}>
          {!view.report.groups.length ? (
            <p className="py-2 text-sm text-ink-soft">
              Aucun avis réel pour l’instant. Le bilan compare, sur les mêmes signaux, le Radar suivi tel quel et le Radar
              filtré par chaque auteur.
            </p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className={table}>
                  <thead className="text-xs text-ink-mute">
                    <tr>
                      <th className="text-left">Auteur</th>
                      <th>Attendus</th>
                      <th>À temps</th>
                      <th>Suivre</th>
                      <th>Passer</th>
                      <th>Manquants</th>
                      <th>Couverture</th>
                      <th>Mesurés</th>
                      <th>Séances</th>
                      <th>Radar seul</th>
                      <th>Radar filtré</th>
                      <th>Écart [95 %]</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.report.groups.map((g) => (
                      <ReportRow key={g.provider + g.promptVersion} g={g} />
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 space-y-1 border-t border-edge-soft pt-3 text-xs text-ink-soft">
                {view.report.verdicts.map((v) => (
                  <p key={v.provider + v.promptVersion}>
                    <span className="font-semibold">{author(v.provider)}</span> : {VERDICT_LABELS[v.verdict]}.
                  </p>
                ))}
                {view.report.comparison ? (
                  <p>
                    Sur {signals(view.report.comparison.events)} jugé
                    {view.report.comparison.events > 1 ? "s" : ""} par les deux ({plural(view.report.comparison.sessions, "séance")}
                    ) : même avis dans {percent(view.report.comparison.agreement)} des cas, écart Claude − Codex{" "}
                    {gap(view.report.comparison.gap)}.
                  </p>
                ) : null}
              </div>
            </>
          )}
          <p className="mt-3 text-xs text-ink-mute">
            Net moyen par signal à 1 h après frais, sur le titre seul ; « passer » vaut zéro. Les avis manquants (hors
            délai, refusés, indisponibles) sortent du calcul et se lisent dans la couverture. Rien ne se conclut avant{" "}
            {PROTOCOL.review.sessions} séances et {PROTOCOL.review.commonEvents} signaux jugés par les deux.
          </p>
        </div>
      </section>

      <section>
        <SectionTitle n="04" title="Délais et appels" />
        <div className="grid gap-3 xl:grid-cols-2">
          <div className={cell}>
            <h3 className="text-sm font-semibold">Délais sur 30 jours, médiane · 95e centile</h3>
            {latencies.length ? (
              <div className="mt-3 overflow-x-auto">
                <table className={table}>
                  <thead className="text-xs text-ink-mute">
                    <tr>
                      <th className="text-left">Auteur</th>
                      <th>Prise en charge</th>
                      <th>Attente</th>
                      <th>Appel</th>
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {latencies.map((l) => (
                      <tr key={l.provider + l.kind} className="border-t border-edge-soft">
                        <td className="text-left">
                          {author(l.provider)} <span className="text-ink-mute">{l.kind}</span>
                        </td>
                        <td>{spread(l.intakeMs)}</td>
                        <td>{spread(l.waitMs)}</td>
                        <td>{spread(l.callMs)}</td>
                        <td>{spread(l.totalMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-3 text-sm text-ink-soft">Aucune tâche mesurée.</p>
            )}
            <p className="mt-3 text-xs text-ink-mute">
              Prise en charge : du signal écrit par le Radar à la tâche en file. Attente : d’une place libre chez
              l’auteur. Total : de la détection à l’avis, qui ne compte que sous {PROTOCOL.deadlineMs / 1000} s et avant
              l’ouverture de la bougie d’entrée.
            </p>
          </div>
          <div className={cell}>
            <h3 className="text-sm font-semibold">Appels de ce mois</h3>
            <div className="mt-3 overflow-x-auto">
              <table className={table}>
                <thead className="text-xs text-ink-mute">
                  <tr>
                    <th className="text-left">Auteur</th>
                    <th>Réservés</th>
                    <th>Revenus</th>
                    <th>En échec</th>
                    <th>Perdus</th>
                    <th>Jetons lus · écrits</th>
                  </tr>
                </thead>
                <tbody>
                  {view.calls.map((c) => {
                    const unknown = c.unknownUsage + c.lost;
                    return (
                      <tr key={c.provider + c.simulated} className="border-t border-edge-soft">
                        <td className="text-left">
                          {author(c.provider)} <span className="text-ink-mute">{c.simulated ? "simulé" : "réel"}</span>
                        </td>
                        <td>{c.reserved}</td>
                        <td>{c.returned}</td>
                        <td className={c.failed ? "text-warn" : ""}>{c.failed}</td>
                        <td className={c.lost ? "text-warn" : ""}>{c.lost}</td>
                        <td>
                          {c.simulated
                            ? "—"
                            : `${c.inputTokens.toLocaleString("fr-FR")} · ${c.outputTokens.toLocaleString("fr-FR")}`}
                          {!c.simulated && unknown > 0 ? (
                            <span className="ml-1 text-ink-mute">
                              + {unknown} inconnu{unknown > 1 ? "s" : ""}
                            </span>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-ink-mute">
              Un appel réservé reste compté même s’il échoue ou ne revient pas. Ce plafond est celui de l’app, pas le solde
              de l’abonnement.
            </p>
          </div>
        </div>
      </section>

      <section>
        <SectionTitle n="05" title="Mémoire par titre" />
        <div className={cell}>
          <div className="overflow-x-auto">
            <table className={table}>
              <thead className="text-xs text-ink-mute">
                <tr>
                  <th className="text-left">Titre</th>
                  <th>Actualités</th>
                  <th className="text-left">Dernier relevé de presse (Paris)</th>
                  <th className="text-left">Prochains résultats</th>
                  <th>Avis rendus</th>
                </tr>
              </thead>
              <tbody>
                {view.memory.map((m) => (
                  <tr key={m.symbol} className="border-t border-edge-soft">
                    <td className="text-left font-semibold">{m.symbol}</td>
                    <td>{m.news}</td>
                    <td className="text-left">
                      {m.lastNewsRead ? (
                        <span className={m.lastNewsRead.ok ? "" : "text-warn"}>
                          {PARIS.format(m.lastNewsRead.at)}
                          {m.lastNewsRead.ok ? "" : " · source muette"}
                        </span>
                      ) : (
                        <span className="text-ink-mute">jamais lu</span>
                      )}
                    </td>
                    <td className="text-left">
                      {m.earnings && m.earningsReadAt ? (
                        m.earnings === "aucune" ? (
                          <span className="text-ink-soft">aucune date sur 45 jours</span>
                        ) : (
                          m.earnings
                        )
                      ) : (
                        <span className="text-ink-mute">inconnus</span>
                      )}
                    </td>
                    <td>{m.opinions}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-ink-mute">
            Titres de presse relevés par le Radar, gardés {PROTOCOL.retentionDays} jours avec l’heure où ils ont été vus.
            Ce n’est pas toute la presse : trois titres au plus par relevé.
          </p>
        </div>
      </section>

      <section>
        <SectionTitle n="06" title="Point de départ du Radar, 30 jours" />
        <div className={`${cell} grid gap-x-8 text-sm sm:grid-cols-2`}>
          {(
            [
              ["Signaux retenus", `${view.baseline.signals} sur ${plural(view.baseline.sessions, "séance")}`],
              [
                "Par séance, médiane · maximum",
                view.baseline.perSession ? `${view.baseline.perSession.median} · ${view.baseline.perSession.max}` : "—",
              ],
              ["De la clôture de la bougie au signal écrit", spread(view.baseline.detectionDelayMs)],
              ["Même titre deux fois dans l’heure", String(view.baseline.repeats)],
              ["Signaux dans les mêmes cinq minutes, au plus", String(view.baseline.maxPerCycle)],
              ["Fin du résumé, départ de la notification", "inconnus, non tracés"],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-4 border-b border-edge-soft py-2">
              <span className="text-ink-soft">{label}</span>
              <span className="text-right font-mono text-[13px] tabular-nums">{value}</span>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
