/**
 * Réglages du compte utilisateur. Pour l'instant : le capital de référence
 * servant au sizing des setups (risque par trade = % de ce capital).
 * Decimal en DB → string vers Prisma, jamais de Float (invariant n°1).
 */

import { prisma } from "@/lib/db/client";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api/validation";

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();

  const user = await prisma.user.findUnique({
    where: { id: session.user!.id },
    select: { capital: true },
  });
  return Response.json({
    capital: user?.capital ? user.capital.toString() : null,
  });
}

export async function PATCH(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || !("capital" in body)) {
    return badRequest("champ capital attendu (nombre positif ou null)");
  }

  let capital: string | null = null;
  if (body.capital !== null) {
    // Types stricts : Number(true) = 1, Number([5]) = 5 — refusés d'emblée
    if (typeof body.capital !== "number" && typeof body.capital !== "string") {
      return badRequest("capital invalide (nombre positif attendu)");
    }
    const n = Number(body.capital);
    // Bornes Decimal(18,4) : au-delà, Prisma jette un 500
    if (!Number.isFinite(n) || n <= 0 || n >= 1e14) {
      return badRequest("capital invalide (nombre positif attendu)");
    }
    capital = n.toFixed(4);
    // Re-validation post-arrondi : 0.00004 → "0.0000" stockerait zéro
    if (Number(capital) <= 0) {
      return badRequest("capital invalide (nombre positif attendu)");
    }
  }

  const user = await prisma.user.update({
    where: { id: session.user!.id },
    data: { capital },
    select: { capital: true },
  });
  return Response.json({
    capital: user.capital ? user.capital.toString() : null,
  });
}
