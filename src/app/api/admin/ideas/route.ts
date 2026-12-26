import { badRequest, unauthorized, validateAuthToken } from "@/lib/api/validation";
import { requestSubscriptionRefresh } from "@/lib/engine/runtime";
import { ANSWER_JSON_SCHEMA, parseAnswer } from "@/lib/ideas/answer";
import { ideasStatus, runIdeas, type IdeasRunResult } from "@/lib/ideas/job";
import { isIdeaProvider } from "@/lib/ideas/providers";

export const maxDuration = 300;

const short = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const count = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);

/**
 * Passage des idées IA à la main ou par le lanceur externe (`infra/ai-runner`).
 * Un seul champ d'action par appel ; `provider` vaut "claude" ou "codex".
 *  - `{ "status": true, "provider" }` : un passage est-il à faire maintenant ?
 *  - `{ "dryRun": true, "provider" }` : la consigne et le schéma de réponse,
 *    sans appel de modèle ni écriture ;
 *  - `{ "answer": { provider, model, summary, ideas, inputTokens?, outputTokens? } }` :
 *    réponse d'un modèle appelé hors de l'app — contrôlée et enregistrée comme
 *    en mode API ;
 *  - `{ "failure": { provider, model, error } }` : appel externe en échec, à tracer ;
 *  - sans action : mode API, appel de Claude avec `ANTHROPIC_API_KEY`.
 * `"force": true` passe hors créneau, sans utilisateur inscrit, et par-dessus
 * un passage inachevé du jour. Un passage abouti ne se rejoue pas.
 *
 * Deux jetons : `ADMIN_TOKEN` peut tout ; `IDEAS_RUNNER_TOKEN`, celui du
 * lanceur externe, ne peut que lire la consigne et déposer une réponse dans
 * le créneau (ni `force`, ni mode API).
 */
export async function POST(request: Request) {
  const admin = validateAuthToken(request, "ADMIN_TOKEN");
  if (!admin && !validateAuthToken(request, "IDEAS_RUNNER_TOKEN")) return unauthorized();
  const body = await request.json().catch(() => ({}));
  const force = admin && body?.force === true;
  const external = body?.answer ?? body?.failure;
  const provider = external?.provider ?? body?.provider ?? "claude";
  if (!isIdeaProvider(provider)) return badRequest("provider : claude ou codex attendu");

  if (body?.status === true) return Response.json(await ideasStatus(provider));
  if (body?.dryRun === true) {
    const result = await runIdeas({ dryRun: true, provider });
    return Response.json({ ...result, schema: ANSWER_JSON_SCHEMA });
  }

  let result: IdeasRunResult;
  if (external) {
    const model = short(external.model, 80) || `${provider} (lanceur externe)`;
    const answer = body.answer ? parseAnswer(body.answer) : null;
    if (body.answer && !answer) return badRequest("réponse du modèle non conforme au schéma");
    if (!force) {
      const status = await ideasStatus(provider);
      if (!status.due) return Response.json({ status: "skipped", detail: status.detail });
    }
    result = await runIdeas({
      provider,
      force,
      model,
      propose: async () => {
        if (!answer) throw new Error(short(external.error, 300) || "appel externe en échec");
        return {
          kind: "ok",
          ...answer,
          model,
          inputTokens: count(external.inputTokens),
          outputTokens: count(external.outputTokens),
        };
      },
    });
  } else {
    if (!admin) return new Response(null, { status: 403 });
    result = await runIdeas({ provider, force });
  }
  if (result.status === "done") requestSubscriptionRefresh();
  return Response.json(result);
}
