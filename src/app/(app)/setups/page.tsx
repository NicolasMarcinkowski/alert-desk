import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { PageTitle } from "@/components/ui/PagePlaceholder";
import { STRATEGY_LABELS } from "@/lib/setups/strategies";
import type { Setup } from "@/generated/prisma";

export const dynamic = "force-dynamic";

/** Fenêtre d'historique affichée / utilisée pour les stats (jours). */
const HISTORY_DAYS = 120;

const STATE_LABELS: Record<string, string> = {
  SIGNALED: "Signalé",
  ACTIVE: "En position",
  CANCELLED: "Annulé",
  STOPPED: "Stop",
  TARGET: "Target",
  TIME_STOP: "Time-stop",
};

function fmt(d: unknown): string {
  return Number(d).toLocaleString("fr-FR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function StateChip({ state }: { state: string }) {
  const cls =
    state === "ACTIVE"
      ? "border-accent/40 bg-accent/10 text-accent"
      : state === "SIGNALED"
        ? "border-edge bg-surface-2 text-ink-soft"
        : "border-edge-soft bg-surface-2/50 text-ink-mute";
  return (
    <span
      className={`rounded border px-1.5 py-px text-[10px] font-semibold ${cls}`}
    >
      {STATE_LABELS[state] ?? state}
    </span>
  );
}

function DirectionChip({ direction }: { direction: string }) {
  return (
    <span className="rounded border border-edge px-1.5 py-px font-mono text-[10px] font-semibold text-ink-soft">
      {direction}
    </span>
  );
}

function OutcomeR({ value }: { value: number }) {
  const cls = value > 0 ? "text-gain" : value < 0 ? "text-loss" : "text-ink-soft";
  return (
    <span className={`font-mono text-xs font-semibold ${cls}`}>
      {value > 0 ? "+" : ""}
      {value.toFixed(2)} R
    </span>
  );
}

function Sizing({ setup, capital }: { setup: Setup; capital: number | null }) {
  if (capital === null) {
    return (
      <p className="text-xs text-ink-mute">
        Risque {Number(setup.riskPct)} % — renseigne ton capital (Réglages →
        Trading) pour l&apos;estimation en contrats.
      </p>
    );
  }
  const r = Math.abs(Number(setup.entry) - Number(setup.stop));
  // Niveaux dégénérés (entry = stop) : division par zéro → contrats infinis
  if (r <= 0) {
    return (
      <p className="text-xs text-ink-mute">
        Niveaux dégénérés (R = 0) — signal à ignorer, ne pas trader.
      </p>
    );
  }
  const riskAmount = (capital * Number(setup.riskPct)) / 100;
  const contracts = Math.floor(
    riskAmount / (Number(setup.deltaAssumed) * r * 100)
  );
  const premiumCap = riskAmount * 1.5;
  return (
    <p className="text-xs text-ink-mute">
      Risque {Number(setup.riskPct)} % ≈ {fmt(riskAmount)} → ~{contracts}{" "}
      contrat{contracts > 1 ? "s" : ""} (Δ {Number(setup.deltaAssumed)}, sans
      conversion de change) · prime totale ≤ {fmt(premiumCap)} — c&apos;est ELLE
      la perte max réelle{contracts === 0 ? " · 0 contrat entier : spread obligatoire" : ""}.
    </p>
  );
}

export default async function SetupsPage() {
  const session = await auth();
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - HISTORY_DAYS);

  const [user, setups] = await Promise.all([
    prisma.user.findUnique({
      where: { id: session!.user.id },
      select: { capital: true },
    }),
    prisma.setup.findMany({
      where: { signaledAt: { gte: since } },
      orderBy: { signaledAt: "desc" },
    }),
  ]);
  const capital = user?.capital ? Number(user.capital) : null;

  const open = setups.filter(
    (s) => s.state === "SIGNALED" || s.state === "ACTIVE"
  );
  const resolved = setups.filter(
    (s) => s.state !== "SIGNALED" && s.state !== "ACTIVE"
  );

  // Stats par stratégie sur les issues mesurées (hors annulations)
  const stats = new Map<
    string,
    { total: number; wins: number; sumR: number; measured: number }
  >();
  for (const s of resolved) {
    if (s.state === "CANCELLED") continue;
    const st = stats.get(s.strategy) ?? {
      total: 0,
      wins: 0,
      sumR: 0,
      measured: 0,
    };
    st.total++;
    if (s.outcomeR !== null) {
      st.measured++;
      st.sumR += Number(s.outcomeR);
      if (Number(s.outcomeR) > 0) st.wins++;
    }
    stats.set(s.strategy, st);
  }

  return (
    <div>
      <PageTitle
        title="Setups"
        subtitle="Signaux options mécaniques (playbook) · scanner en fin de séance US · paper tracking automatique"
      />

      <p className="mb-5 max-w-3xl rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-xs leading-relaxed text-warn">
        Signaux générés par des règles documentées, non validés par backtest —
        aide à la décision, pas un conseil. Le stop sur le sous-jacent ne borne
        pas la perte d&apos;une option : seule la prime la borne. Paper d&apos;abord
        (≥ 30 signaux par stratégie), spread par défaut sur petit capital.
      </p>

      <h2 className="mb-3 text-sm font-semibold">
        En cours ({open.length})
      </h2>
      {open.length === 0 && (
        <p className="mb-6 rounded-xl border border-edge bg-surface p-4 text-sm text-ink-mute">
          Aucun setup ouvert. Le scanner tourne dans les 25 dernières minutes
          de la séance US via <span className="font-mono">/api/cron/setups</span>{" "}
          (cron NAS toutes les 15 min, garde DST intégrée) — la plupart des
          séances ne produisent aucun signal : c&apos;est normal, les filtres
          sont stricts.
        </p>
      )}
      <div className="mb-8 flex flex-col gap-3">
        {open.map((s) => {
          const r = Math.abs(Number(s.entry) - Number(s.stop));
          return (
            <div
              key={s.id}
              className="rounded-xl border border-edge bg-surface p-4"
            >
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-semibold">
                  {s.symbol}
                </span>
                <DirectionChip direction={s.direction} />
                <span className="text-sm">
                  {STRATEGY_LABELS[s.strategy] ?? s.strategy}
                </span>
                <StateChip state={s.state} />
                <span className="ml-auto text-xs text-ink-mute">
                  signalé le {s.signalDay}
                </span>
              </div>
              <p className="mb-1 font-mono text-sm">
                Entrée {fmt(s.entry)} · Stop {fmt(s.stop)} · T1{" "}
                {fmt(s.target1)}
                {s.target2 !== null ? ` · T2 ${fmt(s.target2)}` : ""}{" "}
                <span className="text-ink-mute">
                  (R = {fmt(r)} · time-stop {s.timeStopDays} séances)
                </span>
              </p>
              <p className="mb-2 text-xs text-ink-soft">{s.optionAdvice}</p>
              <Sizing setup={s} capital={capital} />
            </div>
          );
        })}
      </div>

      <h2 className="mb-3 text-sm font-semibold">
        Paper tracking — {HISTORY_DAYS} derniers jours
      </h2>
      <div className="mb-6 overflow-x-auto rounded-xl border border-edge bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-edge text-left text-xs text-ink-mute">
              <th className="px-3 py-2 font-medium">Stratégie</th>
              <th className="px-3 py-2 font-medium">Issues mesurées</th>
              <th className="px-3 py-2 font-medium">Hit rate</th>
              <th className="px-3 py-2 font-medium">Σ R</th>
              <th className="px-3 py-2 font-medium">Moy. R</th>
            </tr>
          </thead>
          <tbody>
            {[...stats.entries()].map(([key, st]) => (
              <tr key={key} className="border-b border-edge-soft last:border-0">
                <td className="px-3 py-2">{STRATEGY_LABELS[key] ?? key}</td>
                <td className="px-3 py-2 font-mono">{st.measured}</td>
                <td className="px-3 py-2 font-mono">
                  {st.measured > 0
                    ? `${Math.round((st.wins / st.measured) * 100)} %`
                    : "—"}
                </td>
                <td className="px-3 py-2">
                  {st.measured > 0 ? <OutcomeR value={st.sumR} /> : "—"}
                </td>
                <td className="px-3 py-2">
                  {st.measured > 0 ? (
                    <OutcomeR value={st.sumR / st.measured} />
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
            {stats.size === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-3 text-xs text-ink-mute">
                  Aucune issue mesurée pour l&apos;instant — les statistiques se
                  remplissent au fil des signaux résolus (stop, target ou
                  time-stop). Ne rien conclure sous 30 signaux par stratégie.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {resolved.length > 0 && (
        <>
          <h2 className="mb-3 text-sm font-semibold">Signaux résolus</h2>
          <div className="overflow-x-auto rounded-xl border border-edge bg-surface">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-edge text-left text-xs text-ink-mute">
                  <th className="px-3 py-2 font-medium">Signal</th>
                  <th className="px-3 py-2 font-medium">Symbole</th>
                  <th className="px-3 py-2 font-medium">Stratégie</th>
                  <th className="px-3 py-2 font-medium">Issue</th>
                  <th className="px-3 py-2 font-medium">Résultat</th>
                </tr>
              </thead>
              <tbody>
                {resolved.slice(0, 30).map((s) => (
                  <tr
                    key={s.id}
                    className="border-b border-edge-soft last:border-0"
                  >
                    <td className="px-3 py-2 font-mono text-xs">
                      {s.signalDay}
                    </td>
                    <td className="px-3 py-2 font-mono">
                      {s.symbol}{" "}
                      <span className="text-ink-mute">{s.direction}</span>
                    </td>
                    <td className="px-3 py-2">
                      {STRATEGY_LABELS[s.strategy] ?? s.strategy}
                    </td>
                    <td className="px-3 py-2">
                      <StateChip state={s.state} />
                    </td>
                    <td className="px-3 py-2">
                      {s.outcomeR !== null ? (
                        <OutcomeR value={Number(s.outcomeR)} />
                      ) : (
                        <span className="text-xs text-ink-mute">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
