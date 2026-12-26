import { requireSession, unauthorized } from "@/lib/api/validation";
import { quoteMid, realQuotesOf } from "@/lib/plans/real-quotes";
import { ibkrOwnerId } from "@/lib/plans/real-quotes-job";

/**
 * GET /api/plans/quotes — primes réelles des contrats suivis, cotées par la
 * passerelle IBKR. Réservé au titulaire de l'abonnement (403 pour les autres) ;
 * ne rend que des cotations de moins d'une minute.
 */
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  if ((await ibkrOwnerId()) !== session.user.id) return new Response(null, { status: 403 });

  const quotes: Record<string, { bid: number; ask: number; mid: number | null }> = {};
  for (const [occSymbol, q] of realQuotesOf(session.user.id, Date.now())) {
    quotes[occSymbol] = { bid: q.bid, ask: q.ask, mid: quoteMid(q) };
  }
  return Response.json(quotes, { headers: { "Cache-Control": "private, no-store" } });
}
