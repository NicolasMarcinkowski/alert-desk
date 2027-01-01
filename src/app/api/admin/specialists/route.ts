import { badRequest, unauthorized, validateAuthToken } from "@/lib/api/validation";
import { isIdeaProvider } from "@/lib/ideas/providers";
import { recordContact } from "@/lib/ops/heartbeat";
import { PROMPT_VERSION, PROTOCOL, switches } from "@/lib/specialists/protocol";
import { getBaseline, getDossier, getPilotReport, getPilotView } from "@/lib/specialists/queries";
import {
  cancelOpenTasks,
  claimTask,
  depositAnswer,
  depositFailure,
  memory,
} from "@/lib/specialists/store";

export const maxDuration = 60;

const short = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const tokens = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);
const CONTACT_EVERY_MS = 60_000;

/**
 * Pilote des spécialistes par titre (`lib/specialists`) : la file des avis vue
 * par le lanceur sur abonnement, et les lectures d'administration. Un seul
 * champ d'action par appel.
 *
 * Lanceur — `provider` vaut "claude" ou "codex", chacun sa file :
 *  - `{ "status": true, "provider" }` : le pilote sert-il cet auteur ?
 *  - `{ "claim": true, "provider" }` : réserve la tâche la plus urgente de la
 *    file (tâche, tentative, bail et budget ensemble) et rend la consigne, le
 *    schéma de réponse et le délai accordé ; sinon dit pourquoi il n'y a rien ;
 *  - `{ "answer": { task, attempt, provider, promptVersion, model, output, inputTokens?, outputTokens? } }` :
 *    réponse du modèle — acceptée seulement pour la tentative en cours, avant
 *    la fin de son bail ;
 *  - `{ "failure": { task, attempt, provider, promptVersion, model, error } }` : appel en échec.
 * Ces actions n'existent qu'en mode « appels réels » : pilote coupé, en
 * mémoire seule ou en simulation, la route répond « off » et n'écrit rien.
 *
 * Administration (`ADMIN_TOKEN` seulement) : `{ "state": true }` (interrupteurs,
 * événements, files, mémoire), `{ "report": true }`, `{ "baseline": true }`,
 * `{ "dossier": "<id d'événement>" }`, `{ "stop": true }` (clôt toute tâche
 * ouverte : les réponses qui arriveraient encore sont refusées).
 *
 * Deux jetons : `ADMIN_TOKEN` peut tout ; `SPECIALISTS_RUNNER_TOKEN`, propre
 * au pilote, ne peut que servir la file. Le jeton du lanceur du matin
 * (`IDEAS_RUNNER_TOKEN`) n'ouvre pas cette route, et celui-ci n'ouvre pas la sienne.
 */
export async function POST(request: Request) {
  const admin = validateAuthToken(request, "ADMIN_TOKEN");
  if (!admin && !validateAuthToken(request, "SPECIALISTS_RUNNER_TOKEN")) return unauthorized();
  const body = await request.json().catch(() => ({}));
  const now = Date.now();

  if (body?.state === true || body?.report === true || body?.baseline === true || body?.dossier || body?.stop === true) {
    if (!admin) return new Response(null, { status: 403 });
    if (body.state === true) return Response.json(await getPilotView(now));
    if (body.report === true) return Response.json(await getPilotReport());
    if (body.baseline === true) return Response.json(await getBaseline(now));
    if (body.stop === true) return Response.json({ status: "stopped", cancelled: await cancelOpenTasks() });
    const dossier = typeof body.dossier === "string" ? await getDossier(body.dossier) : null;
    return dossier ? Response.json(dossier) : Response.json({ error: "dossier introuvable" }, { status: 404 });
  }

  const external = body?.answer ?? body?.failure;
  const provider = external?.provider ?? body?.provider;
  if (!isIdeaProvider(provider)) return badRequest("provider : claude ou codex attendu");
  const sw = switches();
  if (sw.mode !== "live") {
    return Response.json({ status: "off", detail: "pilote hors du mode d'appels réels : rien à servir" });
  }
  if (!sw.providers.includes(provider)) {
    return Response.json({ status: "off", detail: "cet auteur est coupé" });
  }
  if (!admin) {
    // Signe de vie du lanceur, au plus une fois par minute et par auteur
    const contacts = memory().contacts;
    if (now - (contacts.get(provider) ?? 0) >= CONTACT_EVERY_MS) {
      contacts.set(provider, now);
      await recordContact(`specialists-runner:${provider}`, new Date(now), {});
    }
  }

  if (body?.status === true) return Response.json({ status: "live", detail: "le pilote sert cet auteur" });
  if (body?.claim === true) {
    return Response.json(await claimTask(provider, now, { simulated: false, slots: PROTOCOL.slots.live }));
  }
  if (!external) return badRequest("action attendue : status, claim, answer ou failure");

  const task = short(external.task, 64);
  const attempt = short(external.attempt, 64);
  if (!task || !attempt) return badRequest("task et attempt attendus");
  const deposit = {
    task,
    attempt,
    provider,
    promptVersion: Number.isSafeInteger(external.promptVersion) ? external.promptVersion : PROMPT_VERSION - 1,
    model: short(external.model, 80) || `${provider} (lanceur externe)`,
  };
  if (body.answer) {
    return Response.json(
      await depositAnswer(
        {
          ...deposit,
          answer: external.output,
          inputTokens: tokens(external.inputTokens),
          outputTokens: tokens(external.outputTokens),
        },
        now
      )
    );
  }
  return Response.json(
    await depositFailure({ ...deposit, error: short(external.error, 300) || "appel externe en échec" }, now)
  );
}
