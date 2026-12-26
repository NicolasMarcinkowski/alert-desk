import { badRequest, unauthorized, validateAuthToken } from "@/lib/api/validation";
import { requestSubscriptionRefresh } from "@/lib/engine/runtime";
import { ANSWER_JSON_SCHEMA, parseAnswer } from "@/lib/ideas/answer";
import {
  claimIdeas,
  depositAllowed,
  ideasStatus,
  runIdeas,
  type IdeasRunResult,
} from "@/lib/ideas/job";
import { recordRunnerContact } from "@/lib/ideas/provider-status";
import { isIdeaProvider } from "@/lib/ideas/providers";

export const maxDuration = 300;

const short = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const count = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);

/**
 * Passage des idées IA à la main ou par le lanceur externe (`infra/ai-runner`).
 * Un seul champ d'action par appel ; `provider` vaut "claude" ou "codex".
 *  - `{ "status": true, "provider", "runner"? }` : un passage est-il à faire
 *    maintenant ? Avec le jeton du lanceur, la consultation vaut signe de vie
 *    pour ce fournisseur ; `runner` dit ce que le lanceur sait de lui-même
 *    (`login` vrai ou faux, `loginCheckedAt`, `providers` servis), lu strictement ;
 *  - `{ "dryRun": true, "provider" }` : la consigne et le schéma de réponse,
 *    sans appel de modèle ni écriture ;
 *  - `{ "claim": true, "provider" }` : réserve l'essai du jour AVANT l'appel du
 *    modèle et rend la consigne et le schéma ; « skipped » si rien n'est à
 *    faire ou si un autre lanceur l'a déjà pris ;
 *  - `{ "answer": { provider, model, summary, ideas, inputTokens?, outputTokens? } }` :
 *    réponse d'un modèle appelé hors de l'app — contrôlée et enregistrée comme
 *    en mode API ;
 *  - `{ "failure": { provider, model, error } }` : appel externe en échec, à tracer ;
 *  - sans action : mode API, appel de Claude avec `ANTHROPIC_API_KEY`.
 * `"force": true` passe hors créneau, sans utilisateur inscrit, et par-dessus
 * un passage inachevé du jour. Un passage abouti ne se rejoue pas.
 *
 * Deux jetons : `ADMIN_TOKEN` peut tout ; `IDEAS_RUNNER_TOKEN`, celui du
 * lanceur externe, ne peut que consulter, lire la consigne, réserver son essai
 * et déposer une réponse dans le créneau (ni `force`, ni mode API). Un auteur
 * que l'app appelle elle-même par l'API n'est jamais servi par le lanceur.
 */
export async function POST(request: Request) {
  const admin = validateAuthToken(request, "ADMIN_TOKEN");
  if (!admin && !validateAuthToken(request, "IDEAS_RUNNER_TOKEN")) return unauthorized();
  const body = await request.json().catch(() => ({}));
  const force = admin && body?.force === true;
  const external = body?.answer ?? body?.failure;
  const provider = external?.provider ?? body?.provider ?? "claude";
  if (!isIdeaProvider(provider)) return badRequest("provider : claude ou codex attendu");

  const now = Date.now();
  if (body?.status === true) {
    // Seul le jeton du lanceur laisse un signe de vie, pas une consultation d'administration
    if (!admin) await recordRunnerContact(provider, body.runner, now);
    return Response.json(await ideasStatus(provider, now));
  }
  if (body?.dryRun === true) {
    const result = await runIdeas({ dryRun: true, provider, now });
    return Response.json({ ...result, schema: ANSWER_JSON_SCHEMA });
  }
  if (body?.claim === true) {
    const result = await claimIdeas({ provider, now });
    return Response.json(
      result.status === "claimed" ? { ...result, schema: ANSWER_JSON_SCHEMA } : result
    );
  }

  let result: IdeasRunResult;
  if (external) {
    const model = short(external.model, 80) || `${provider} (lanceur externe)`;
    const answer = body.answer ? parseAnswer(body.answer) : null;
    // Hors schéma : refusée (400), mais l'essai réservé est clos en échec plutôt que laissé en cours
    const malformed = body.answer && !answer ? "réponse du modèle non conforme au schéma" : null;
    if (!force) {
      const allowed = await depositAllowed(provider, now);
      if (!allowed.ok) {
        return malformed
          ? badRequest(malformed)
          : Response.json({ status: "skipped", detail: allowed.detail });
      }
    }
    result = await runIdeas({
      now,
      provider,
      force,
      model,
      external: true,
      propose: async () => {
        if (!answer) {
          throw new Error(malformed ?? (short(external.error, 300) || "appel externe en échec"));
        }
        return {
          kind: "ok",
          ...answer,
          model,
          inputTokens: count(external.inputTokens),
          outputTokens: count(external.outputTokens),
        };
      },
    });
    if (malformed) return badRequest(malformed);
  } else {
    if (!admin) return new Response(null, { status: 403 });
    result = await runIdeas({ now, provider, force });
  }
  if (result.status === "done") requestSubscriptionRefresh();
  return Response.json(result);
}
