import { badRequest, requireSession, unauthorized } from "@/lib/api/validation";
import { setRoute } from "@/lib/notify/destinations";

/**
 * Destination Discord d'une catégorie de messages.
 * Body : { category, mode: "DEFAULT" | "DEDICATED" | "OFF", destinationId?, acknowledged? }.
 * `acknowledged: true` est exigé pour diriger une catégorie privée vers un salon dédié.
 */
export async function PUT(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return badRequest("corps JSON attendu");
  const result = await setRoute(session.user.id, body);
  return result.ok ? Response.json(result) : badRequest(result.error);
}
