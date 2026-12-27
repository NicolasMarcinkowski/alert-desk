import { badRequest, requireSession, unauthorized } from "@/lib/api/validation";
import { testDestination } from "@/lib/notify/destinations";

/** Essai d'un seul de MES salons. Body : { destination: "default" | id }. */
export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const body = await request.json().catch(() => null);
  const result = await testDestination(session.user.id, body?.destination);
  return result.ok ? Response.json(result) : badRequest(result.error);
}
