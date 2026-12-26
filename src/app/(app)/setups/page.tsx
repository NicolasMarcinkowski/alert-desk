import Link from "next/link";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { PageTitle } from "@/components/ui/PagePlaceholder";
import { FreshnessBadge } from "@/components/ui/FreshnessBadge";
import { RULE_BY_KEY } from "@/lib/rules/all";
import { formatEvidence } from "@/lib/rules/format";
import type { Evidence } from "@/lib/rules/types";
import type { Setup } from "@/generated/prisma";
import { afterSessions } from "@/lib/plans/plan";
import { FollowButton } from "@/components/plans/FollowButton";
import { Tabs } from "@/components/ui/Tabs";
import { RulesTab } from "./RulesTab";
import { IdeasTab } from "./IdeasTab";

export const dynamic = "force-dynamic";

const TABS = [
  { key: "signaux", label: "Signaux", href: "/setups" },
  { key: "regles", label: "Règles", href: "/setups?tab=regles" },
  { key: "idees", label: "Idées IA", href: "/setups?tab=idees" },
] as const;

/** Fenêtre d'historique affichée (jours). */
const HISTORY_DAYS = 180;

const STATE_LABELS: Record<string, string> = {
  SIGNALED: "À saisir",
  ACTIVE: "En position",
  CANCELLED: "Annulé",
  STOPPED: "Stop",
  TARGET: "Objectif atteint",
  TIME_STOP: "Sortie au temps",
};

function fmt(d: unknown): string {
  return Number(d).toLocaleString("fr-FR", { maximumFractionDigits: 2 });
}

const label = (key: string) => RULE_BY_KEY.get(key)?.label ?? key;

// Statuts et sens : accent / ambre / neutre — vert et rouge sont réservés aux résultats.
function StateChip({ state }: { state: string }) {
  const tone =
    state === "SIGNALED" || state === "ACTIVE"
      ? "border-accent/30 bg-accent/10 text-accent"
      : "border-edge bg-surface-2 text-ink-soft";
  return (
    <span className={`rounded border px-1.5 py-px text-[11px] font-semibold ${tone}`}>
      {STATE_LABELS[state] ?? state}
    </span>
  );
}

function Action({ direction }: { direction: string }) {
  return direction === "CALL" ? (
    <span className="font-semibold text-accent">Achat</span>
  ) : (
    <span className="font-semibold text-warn">Vente ou achat de put</span>
  );
}

/** « J'ai suivi » pré-rempli avec le plan du signal (niveaux sur le cours de l'action). */
function Follow({ s }: { s: Setup }) {
  return (
    <FollowButton
      prefill={{
        origin: "SETUP",
        originId: s.id,
        symbol: s.symbol,
        putCall: s.direction,
        targetSpot: Number(s.target1),
        stopSpot: Number(s.stop),
        exitByMax: afterSessions(s.signalDay, s.timeStopDays),
      }}
    />
  );
}

function OutcomeR({ value }: { value: number }) {
  return (
    <span
      className={`font-mono tabular-nums ${
        value > 0 ? "text-gain" : value < 0 ? "text-loss" : "text-ink-soft"
      }`}
    >
      {value > 0 ? "+" : ""}
      {value.toFixed(2)} R
    </span>
  );
}

function entryText(s: Setup): string {
  switch (s.entryMode) {
    case "level_cross":
      return s.state === "ACTIVE"
        ? `Entrée ${fmt(s.entry)}`
        : `Acheter au franchissement de ${fmt(s.entry)} (valable ${s.entryWindowDays} séances)`;
    case "signal_close":
      return `Entrée à la clôture, ${fmt(s.entry)}`;
    default:
      return s.state === "ACTIVE"
        ? `Entrée ${fmt(s.entry)}`
        : `Entrée à l'ouverture de la prochaine séance (repère ${fmt(s.entry)})`;
  }
}

function Sizing({ setup, capital }: { setup: Setup; capital: number | null }) {
  if (capital === null) {
    return (
      <p className="text-xs text-ink-mute">
        Renseigne ton capital dans{" "}
        <Link href="/reglages?tab=trading" className="text-accent">
          Réglages › Trading
        </Link>{" "}
        pour obtenir la taille de position.
      </p>
    );
  }
  const entry = Number(setup.entry);
  const r = Math.abs(entry - Number(setup.stop));
  if (r <= 0) return null;
  const riskAmount = (capital * Number(setup.riskPct)) / 100;
  const shares = Math.floor(riskAmount / r);
  const contracts = Math.floor(riskAmount / (Number(setup.deltaAssumed) * r * 100));
  return (
    <p className="text-xs text-ink-soft">
      Taille pour {fmt(setup.riskPct)} % de risque, soit {fmt(riskAmount)} :{" "}
      <strong className="text-ink">
        {shares} action{shares > 1 ? "s" : ""}
      </strong>{" "}
      (environ {fmt(shares * entry)}) ou{" "}
      <strong className="text-ink">
        {contracts} contrat{contracts > 1 ? "s" : ""}
      </strong>{" "}
      d&apos;option, prime totale plafonnée à {fmt(riskAmount * 1.5)}
      {contracts === 0 ? " — moins d'un contrat : passer par un spread" : ""}.
    </p>
  );
}

function RecommendationCard({ s, capital }: { s: Setup; capital: number | null }) {
  const evidence = s.evidence as unknown as Evidence | null;
  return (
    <article className="rounded-xl border border-edge bg-surface p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="font-mono text-lg font-bold">{s.symbol}</span>
        <Action direction={s.direction} />
        <StateChip state={s.state} />
        <FreshnessBadge kind="eod" />
        <span className="ml-auto text-xs text-ink-mute">signal du {s.signalDay}</span>
      </div>
      <p className="mb-1 text-sm">{label(s.strategy)}</p>
      <p className="mb-2 font-mono text-sm">
        {entryText(s)} · Stop {fmt(s.stop)} · Objectif {fmt(s.target1)}
        <span className="text-ink-mute"> · sortie au plus tard après {s.timeStopDays} séances</span>
      </p>
      <Sizing setup={s} capital={capital} />
      <p className="mt-2 text-xs text-ink-soft">{s.optionAdvice}</p>
      {evidence && (
        <Link
          href={`/setups?tab=regles#${evidence.ruleKey}`}
          className="mt-2 block text-xs text-accent hover:underline"
        >
          {formatEvidence(evidence)} →
        </Link>
      )}
      {(s.state === "SIGNALED" || s.state === "ACTIVE") && (
        <div className="mt-3 flex justify-end">
          <Follow s={s} />
        </div>
      )}
    </article>
  );
}

export default async function SignalsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tab: tabParam } = await searchParams;
  const tab = tabParam === "regles" || tabParam === "idees" ? tabParam : "signaux";
  return (
    <div>
      <PageTitle
        title="Signaux"
        subtitle="Calculés à la clôture de la séance US · seule une règle validée sur dix ans d'historique recommande"
      />
      <Tabs tabs={TABS} active={tab} />
      {tab === "regles" ? <RulesTab /> : tab === "idees" ? <IdeasTab /> : <SignalsTab />}
    </div>
  );
}

async function SignalsTab() {
  const session = await auth();
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - HISTORY_DAYS);

  const [user, setups, validatedCount] = await Promise.all([
    prisma.user.findUnique({
      where: { id: session!.user.id },
      select: { capital: true },
    }),
    prisma.setup.findMany({
      where: { signaledAt: { gte: since } },
      orderBy: { signaledAt: "desc" },
    }),
    prisma.ruleStudyRecord.count({
      where: { payload: { path: ["verdict"], equals: "VALIDEE" } },
    }),
  ]);
  const capital = user?.capital ? Number(user.capital) : null;

  const isOpen = (s: Setup) => s.state === "SIGNALED" || s.state === "ACTIVE";
  const recos = setups.filter((s) => s.recommended);
  const toTake = recos.filter((s) => s.state === "SIGNALED");
  const inPosition = recos.filter((s) => s.state === "ACTIVE");
  const closed = recos.filter((s) => !isOpen(s));
  const measured = closed.filter((s) => s.state !== "CANCELLED" && s.outcomeR !== null);
  const sumR = measured.reduce((sum, s) => sum + Number(s.outcomeR), 0);
  const wins = measured.filter((s) => Number(s.outcomeR) > 0).length;
  const watching = setups.filter((s) => !s.recommended);

  return (
    <div>
      <h2 className="mb-3 text-sm font-semibold">À saisir ({toTake.length})</h2>
      {toTake.length === 0 ? (
        <p className="mb-6 rounded-xl border border-edge bg-surface p-4 text-sm text-ink-soft">
          {validatedCount === 0
            ? "Aucune règle n'a fait ses preuves sur dix ans d'historique : rien n'est recommandé. Les signaux restent suivis ci-dessous."
            : "Aucune recommandation à saisir aujourd'hui."}{" "}
          <Link href="/setups?tab=regles" className="text-accent">
            Voir les règles et leurs résultats →
          </Link>
        </p>
      ) : (
        <div className="mb-6 grid gap-3 lg:grid-cols-2">
          {toTake.map((s) => (
            <RecommendationCard key={s.id} s={s} capital={capital} />
          ))}
        </div>
      )}

      {inPosition.length > 0 && (
        <>
          <h2 className="mb-3 text-sm font-semibold">En position ({inPosition.length})</h2>
          <div className="mb-6 grid gap-3 lg:grid-cols-2">
            {inPosition.map((s) => (
              <RecommendationCard key={s.id} s={s} capital={capital} />
            ))}
          </div>
        </>
      )}

      <h2 className="mb-3 text-sm font-semibold">
        Résultats des recommandations — {HISTORY_DAYS} derniers jours
      </h2>
      {measured.length === 0 ? (
        <p className="mb-6 rounded-xl border border-edge bg-surface p-4 text-sm text-ink-soft">
          Aucune recommandation n&apos;est encore arrivée à son terme.
        </p>
      ) : (
        <div className="mb-6 overflow-x-auto rounded-xl border border-edge bg-surface">
          <p className="border-b border-edge px-3 py-2 text-sm">
            {measured.length} terminée{measured.length > 1 ? "s" : ""} ·{" "}
            {Math.round((wins / measured.length) * 100)} % de gagnantes · total{" "}
            <OutcomeR value={sumR} /> · moyenne <OutcomeR value={sumR / measured.length} />
          </p>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-edge text-left text-xs text-ink-mute">
                <th className="px-3 py-2 font-medium">Signal</th>
                <th className="px-3 py-2 font-medium">Titre</th>
                <th className="px-3 py-2 font-medium">Règle</th>
                <th className="px-3 py-2 font-medium">Issue</th>
                <th className="px-3 py-2 font-medium">Résultat</th>
              </tr>
            </thead>
            <tbody>
              {closed.slice(0, 40).map((s) => (
                <tr key={s.id} className="border-b border-edge-soft last:border-0">
                  <td className="px-3 py-2 font-mono text-xs">{s.signalDay}</td>
                  <td className="px-3 py-2 font-mono">{s.symbol}</td>
                  <td className="px-3 py-2">{label(s.strategy)}</td>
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
      )}

      <details
        className="rounded-xl border border-edge bg-surface"
        open={toTake.length + inPosition.length === 0}
      >
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">
          Signaux en observation ({watching.length})
          <span className="ml-2 font-normal text-ink-mute">
            règles sans avantage prouvé : suivies, jamais notifiées
          </span>
        </summary>
        {watching.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-ink-soft">Aucun signal en observation.</p>
        ) : (
          <div className="overflow-x-auto border-t border-edge">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-edge text-left text-xs text-ink-mute">
                  <th className="px-3 py-2 font-medium">Signal</th>
                  <th className="px-3 py-2 font-medium">Titre</th>
                  <th className="px-3 py-2 font-medium">Sens</th>
                  <th className="px-3 py-2 font-medium">Règle</th>
                  <th className="px-3 py-2 font-medium">État</th>
                  <th className="px-3 py-2 font-medium">Résultat</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {watching.slice(0, 60).map((s) => (
                  <tr key={s.id} className="border-b border-edge-soft last:border-0">
                    <td className="px-3 py-2 font-mono text-xs">{s.signalDay}</td>
                    <td className="px-3 py-2 font-mono">{s.symbol}</td>
                    <td className="px-3 py-2 text-xs text-ink-soft">
                      {s.direction === "CALL" ? "Hausse" : "Baisse"}
                    </td>
                    <td className="px-3 py-2">
                      <Link href={`/setups?tab=regles#${s.strategy}`} className="hover:text-accent">
                        {label(s.strategy)}
                      </Link>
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
                    <td className="px-3 py-2 text-right">{isOpen(s) && <Follow s={s} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </div>
  );
}
