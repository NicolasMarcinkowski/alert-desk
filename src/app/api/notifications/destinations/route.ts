import { badRequest, requireSession, unauthorized } from "@/lib/api/validation";
import { createDestination } from "@/lib/notify/destinations";

/** Ajoute un salon Discord dédié. Body : { label, webhookUrl }. L'URL n'est jamais renvoyée. */
export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return badRequest("corps JSON attendu");
  const result = await createDestination(session.user.id, body);
  return result.ok ? Response.json(result) : badRequest(result.error);
}
