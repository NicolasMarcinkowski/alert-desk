import { badRequest, requireSession, unauthorized } from "@/lib/api/validation";
import { deleteDestination } from "@/lib/notify/destinations";

/** Supprime un de MES salons dédiés, s'il n'est plus utilisé par aucune catégorie. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const result = await deleteDestination(session.user.id, (await params).id);
  return result.ok ? Response.json(result) : badRequest(result.error);
}
