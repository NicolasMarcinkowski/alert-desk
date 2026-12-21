import { runSetupsScan } from "@/lib/setups/scanner";
import { isWithinCloseWindow } from "@/lib/setups/market-hours";
import { validateAuthToken, unauthorized } from "@/lib/api/validation";

export const maxDuration = 300;

/**
 * Cron NAS (toutes les 15 min en fin d'après-midi, ex. 19:00–21:30 UTC) :
 * la route ne travaille que dans les ~25 dernières minutes de la séance US —
 * clôture réelle calculée DST-aware (20:00 ou 21:00 UTC), jamais de fenêtre
 * UTC fixe. `?force=true` court-circuite la garde (tests / rattrapage).
 */
export async function GET(request: Request) {
  if (!validateAuthToken(request, "CRON_SECRET")) return unauthorized();

  const force = new URL(request.url).searchParams.get("force") === "true";
  if (!force && !isWithinCloseWindow(new Date(), 25)) {
    return Response.json({
      skipped: true,
      reason: "hors fenêtre de clôture US",
    });
  }

  const summary = await runSetupsScan();
  return Response.json(summary);
}
