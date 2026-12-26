import { requestSubscriptionRefresh } from "@/lib/engine/runtime";
import { closePlan, deletePlan } from "@/lib/plans/store";
import { badRequest, requireSession, unauthorized } from "@/lib/api/validation";

/** Body : { action: "close" } — « J'ai vendu ». */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const { id } = await params;

  const body = await request.json().catch(() => null);
  if (body?.action !== "close") return badRequest("action invalide (close)");

  const closed = await closePlan({ id, userId: session.user.id }, "CLOSED", new Date());
  if (!closed) return badRequest("plan introuvable ou déjà clos");
  requestSubscriptionRefresh();
  return Response.json({ ok: true });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const { id } = await params;

  if (!(await deletePlan(session.user.id, id))) return unauthorized();
  requestSubscriptionRefresh();
  return Response.json({ ok: true });
}
