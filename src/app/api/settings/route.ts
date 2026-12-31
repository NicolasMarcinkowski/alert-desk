/**
 * Réglages du compte utilisateur : capital de référence, règles de risque
 * personnelles (contrôlées avant de suivre une option), brief du matin et
 * inscription aux alertes d'entrée des idées IA.
 * Decimal en DB → string vers Prisma, jamais de Float (invariant n°1).
 * Mise à jour partielle : seuls les champs présents changent.
 */

import { prisma } from "@/lib/db/client";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api/validation";

// Types stricts : Number(true) = 1, Number([5]) = 5 — refusés d'emblée
const numeric = (v: unknown): number =>
  typeof v === "number" || typeof v === "string" ? Number(v) : NaN;

export async function PATCH(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return badRequest("corps JSON attendu");

  const data: {
    capital?: string | null;
    riskPerTradePct?: string;
    maxOpenPlans?: number;
    morningBrief?: boolean;
    ideaDigest?: boolean;
    aiIdeas?: boolean;
  } = {};

  if ("capital" in body) {
    if (body.capital === null) {
      data.capital = null;
    } else {
      const n = numeric(body.capital);
      // Bornes Decimal(18,4) : au-delà, Prisma jette un 500
      if (!Number.isFinite(n) || n <= 0 || n >= 1e14) {
        return badRequest("capital invalide (nombre positif attendu)");
      }
      data.capital = n.toFixed(4);
      // Re-validation post-arrondi : 0.00004 → "0.0000" stockerait zéro
      if (Number(data.capital) <= 0) {
        return badRequest("capital invalide (nombre positif attendu)");
      }
    }
  }
  if ("riskPerTradePct" in body) {
    const n = numeric(body.riskPerTradePct);
    if (!Number.isFinite(n) || n <= 0 || n > 100) {
      return badRequest("risque par trade invalide (entre 0 et 100 %)");
    }
    data.riskPerTradePct = n.toFixed(3);
    if (Number(data.riskPerTradePct) <= 0) {
      return badRequest("risque par trade invalide (entre 0 et 100 %)");
    }
  }
  if ("maxOpenPlans" in body) {
    const n = numeric(body.maxOpenPlans);
    if (!Number.isInteger(n) || n < 1 || n > 50) {
      return badRequest("nombre de plans invalide (entier de 1 à 50)");
    }
    data.maxOpenPlans = n;
  }
  if ("morningBrief" in body) {
    if (typeof body.morningBrief !== "boolean") {
      return badRequest("brief du matin : vrai ou faux attendu");
    }
    data.morningBrief = body.morningBrief;
  }
  if ("ideaDigest" in body) {
    if (typeof body.ideaDigest !== "boolean") return badRequest("Bilan IA invalide");
    data.ideaDigest = body.ideaDigest;
  }
  if ("aiIdeas" in body) {
    if (typeof body.aiIdeas !== "boolean") {
      return badRequest("idées IA : vrai ou faux attendu");
    }
    data.aiIdeas = body.aiIdeas;
  }
  if (Object.keys(data).length === 0) return badRequest("aucun réglage reconnu");

  const user = await prisma.user.update({
    where: { id: session.user!.id },
    data,
    select: {
      capital: true,
      riskPerTradePct: true,
      maxOpenPlans: true,
      morningBrief: true,
      ideaDigest: true,
      aiIdeas: true,
    },
  });
  return Response.json({
    capital: user.capital ? user.capital.toString() : null,
    riskPerTradePct: user.riskPerTradePct.toString(),
    maxOpenPlans: user.maxOpenPlans,
    morningBrief: user.morningBrief,
    ideaDigest: user.ideaDigest,
    aiIdeas: user.aiIdeas,
  });
}
