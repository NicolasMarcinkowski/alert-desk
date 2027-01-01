/**
 * Hook de démarrage Next.js (runtime nodejs uniquement).
 * M1 : sweep des SyncRun RUNNING orphelins après crash.
 * M2 : démarrage du moteur market data (souscriptions, polling, SSE).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { sweepStaleSyncRuns } = await import("@/lib/sync/orchestrator");
  try {
    const swept = await sweepStaleSyncRuns();
    if (swept > 0) {
      console.warn(`[startup] ${swept} SyncRun orphelin(s) marqué(s) ERROR`);
    }
  } catch (e) {
    // DB potentiellement indisponible au boot (migrations en cours) — non fatal
    console.error("[startup] sweep SyncRuns impossible:", e);
  }

  try {
    const { startEngine } = await import("@/lib/engine/runtime");
    startEngine();
    const { startRadar } = await import("@/lib/radar/worker");
    startRadar();
  } catch (e) {
    console.error("[startup] démarrage moteur impossible:", e);
  }

  // Pilote des spécialistes par titre : à part, coupé par défaut — son échec
  // ne doit jamais empêcher le moteur ni le Radar de démarrer.
  try {
    const { startSpecialists } = await import("@/lib/specialists/worker");
    startSpecialists();
  } catch (e) {
    console.error("[startup] pilote des spécialistes non démarré:", e);
  }
}
