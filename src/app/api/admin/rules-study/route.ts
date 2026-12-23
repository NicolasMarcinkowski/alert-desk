import { validateAuthToken, unauthorized } from "@/lib/api/validation";
import { getRecommendations, getRuleStudies } from "@/lib/rules/queries";
import { runRuleStudies } from "@/lib/rules/store";

export const maxDuration = 300;

/**
 * Relance l'étude historique des règles (dix ans de bougies journalières,
 * ~20 appels Yahoo, une dizaine de secondes de calcul) et renvoie le
 * classement ainsi que les recommandations en cours. Le cron nightly le fait
 * chaque jour ; cette route sert à la mise en service et à la vérification.
 */
export async function POST(request: Request) {
  if (!validateAuthToken(request, "ADMIN_TOKEN")) return unauthorized();
  const summary = await runRuleStudies();
  const [studies, recommendations] = await Promise.all([
    getRuleStudies(),
    getRecommendations(),
  ]);
  return Response.json({
    summary,
    recommendations,
    ranking: studies.map((s) => ({
      rank: s.rank,
      key: s.key,
      label: s.label,
      verdict: s.verdict,
      n: s.overall.n,
      expectancyR: s.overall.expectancyR,
      edgeR: s.overall.edgeR,
      holdoutN: s.holdout.n,
      holdoutEdgeR: s.holdout.edgeR,
    })),
  });
}
