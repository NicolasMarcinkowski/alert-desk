import { requestSubscriptionRefresh } from "@/lib/engine/runtime";
import { riskContext } from "@/lib/plans/context";
import { entryIv } from "@/lib/plans/estimate";
import { parsePlan } from "@/lib/plans/plan";
import { createPlan, originError } from "@/lib/plans/store";
import { badRequest, requireSession, unauthorized } from "@/lib/api/validation";

/** Déclare une option achetée en suivant une idée (« J'ai suivi »). */
export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const userId = session.user.id;

  const body = await request.json().catch(() => null);
  // Dernier cours connu du sous-jacent et calendrier de résultats. Sans
  // cours, les niveaux ne sont contrôlés qu'entre eux et la prime n'est pas estimée.
  const ctx = await riskContext(userId, typeof body?.symbol === "string" ? body.symbol : null);

  const parsed = parsePlan(body, { today: ctx.today, spot: ctx.spot });
  if ("error" in parsed) return badRequest(parsed.error);
  const { plan } = parsed;

  const estimate = entryIv(plan, {
    spot: ctx.spot,
    today: ctx.today,
    earnings: ctx.earnings,
    nowMs: Date.now(),
  });
  if (
    "reason" in estimate &&
    (plan.premiumTargetPct !== null || plan.premiumStopPct !== null)
  ) {
    return badRequest(`sorties sur prime indisponibles : ${estimate.reason}`);
  }

  const missing = await originError(userId, plan);
  if (missing) return badRequest(missing);

  const id = await createPlan(userId, plan, ctx.spot, "iv" in estimate ? estimate.iv : null);
  requestSubscriptionRefresh();
  return Response.json({ id }, { status: 201 });
}
