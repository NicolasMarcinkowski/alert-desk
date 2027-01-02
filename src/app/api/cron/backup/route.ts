import { validateAuthToken, unauthorized } from "@/lib/api/validation";
import { JOBS, withHeartbeat } from "@/lib/ops/heartbeat";

/**
 * Issue de la sauvegarde de nuit, rapportée par le planificateur juste après
 * `scripts/backup.sh` (`?exit=<code de sortie>`). La sauvegarde elle-même ne
 * passe pas par l'app : cette route ne fait que la rendre visible dans
 * Réglages › Santé — un échec y est une erreur, une nuit sans rapport un retard.
 */
export async function GET(request: Request) {
  if (!validateAuthToken(request, "CRON_SECRET")) return unauthorized();
  const raw = new URL(request.url).searchParams.get("exit");
  const code = raw !== null && /^\d{1,3}$/.test(raw) ? Number(raw) : null;
  try {
    await withHeartbeat(
      JOBS.backup.key,
      async () => {
        if (code !== 0) throw new Error(code === null ? "sauvegarde : issue inconnue" : `sauvegarde en échec (code ${code})`);
        return code;
      },
      () => ({ sauvegarde: "faite" })
    );
    return Response.json({ recorded: "ok" });
  } catch (e) {
    return Response.json({ recorded: "error", detail: e instanceof Error ? e.message : String(e) });
  }
}
