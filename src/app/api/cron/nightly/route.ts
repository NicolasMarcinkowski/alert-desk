import { prisma } from "@/lib/db/client";
import { runSync } from "@/lib/sync/orchestrator";
import { captureOptionsSnapshots } from "@/lib/options/snapshot";
import { SETUPS_UNIVERSE } from "@/lib/setups/strategies";
import { resolvePendingOutcomes } from "@/lib/outcomes/repository";
import { pruneIntradayBars } from "@/lib/marketdata/intraday-store";
import { JOBS, withHeartbeat } from "@/lib/ops/heartbeat";
import { runRuleStudies, type StudyRunSummary } from "@/lib/rules/store";
import { validateAuthToken, unauthorized } from "@/lib/api/validation";

export const maxDuration = 300;

/** Rétention des données d'exploitation volumineuses (jours). */
const RAW_RETENTION_DAYS = 30;
const SYNC_RUN_RETENTION_DAYS = 90;

/**
 * Cron NAS quotidien (~08h00 Paris, après génération des relevés IBKR) :
 * import Activity autoritaire + réconciliation + rebuild round-trips, puis
 * purge des données d'exploitation qui gonflent sans limite (le XML brut est
 * réimportable, les SyncRun sont de l'historique).
 */
export async function GET(request: Request) {
  if (!validateAuthToken(request, "CRON_SECRET")) return unauthorized();

  const payload = await withHeartbeat(JOBS.nightly.key, runNightly, (p) => ({
    comptes: p.results.length,
    erreursSync: p.results.filter((r) => r.status === "ERROR").length,
    photosOptions: p.optionsSnapshots.captured.length,
    photosOptionsEchec: p.optionsSnapshots.failed.length,
    issuesResolues: p.outcomes.resolved,
    issuesEnAttente: p.outcomes.stillPending,
    erreursIssues: p.outcomes.errors.length,
    bougiesPurgees: p.purged.intradayBars,
    reglesEtudiees: p.rules.rules,
    reglesValidees: p.rules.validated.length,
  }));
  return Response.json(payload);
}

async function runNightly() {
  const results = await runSync({ kind: "ACTIVITY", trigger: "CRON" });

  const rawCutoff = new Date(
    Date.now() - RAW_RETENTION_DAYS * 24 * 60 * 60 * 1000
  );
  const runCutoff = new Date(
    Date.now() - SYNC_RUN_RETENTION_DAYS * 24 * 60 * 60 * 1000
  );
  // Garde les relevés en échec (processedOk=false) pour le debug.
  const [rawPurged, runsPurged] = await Promise.all([
    prisma.flexStatementRaw.deleteMany({
      where: { processedOk: true, fetchedAt: { lt: rawCutoff } },
    }),
    prisma.syncRun.deleteMany({
      where: { startedAt: { lt: runCutoff } },
    }),
  ]);

  // Photo options de la séance écoulée (IV rank, percentiles P/C, stabilité
  // des murs) — fail-loud : les symboles en échec sont listés dans la réponse.
  const optionsSnapshots = await captureOptionsSnapshots(
    SETUPS_UNIVERSE.map((u) => u.symbol)
  );
  for (const line of optionsSnapshots.failed) {
    console.warn(`[nightly] snapshot options: ${line}`);
  }

  // Issues de signaux (radar ∪ setups) : mesure des horizons désormais clos,
  // puis purge des bougies 5 min au-delà de la rétention (2 ans).
  const outcomes = await resolvePendingOutcomes();
  for (const line of outcomes.errors) console.warn(`[nightly] issues: ${line}`);
  const intradayPurged = await pruneIntradayBars();

  // Étude historique des règles : verdicts et classement à jour chaque matin.
  // Un échec ici ne doit pas faire échouer le nightly (verdicts précédents gardés).
  let rules: StudyRunSummary;
  try {
    rules = await runRuleStudies();
  } catch (e) {
    rules = {
      rules: 0,
      symbols: 0,
      bars: 0,
      validated: [],
      observation: [],
      durationMs: 0,
      errors: [e instanceof Error ? e.message : String(e)],
    };
  }
  for (const line of rules.errors) console.warn(`[nightly] étude des règles: ${line}`);

  return {
    results,
    purged: {
      rawStatements: rawPurged.count,
      syncRuns: runsPurged.count,
      intradayBars: intradayPurged,
    },
    optionsSnapshots,
    outcomes,
    rules,
  };
}
