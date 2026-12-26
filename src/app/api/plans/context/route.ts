import { riskContext } from "@/lib/plans/context";
import { requireSession, unauthorized } from "@/lib/api/validation";

/** Contexte des contrôles « avant d'acheter » : `?symbol=NVDA` (facultatif). */
export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const raw = new URL(request.url).searchParams.get("symbol");
  const symbol = raw ? raw.trim().toUpperCase() : null;
  return Response.json(await riskContext(session.user.id, symbol), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
