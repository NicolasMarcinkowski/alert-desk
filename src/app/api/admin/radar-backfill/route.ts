import {
  validateAuthToken,
  unauthorized,
  badRequest,
} from "@/lib/api/validation";
import { symbols } from "@/lib/radar/patterns";
import { backfill } from "@/lib/radar/backfill";
export const maxDuration = 300;
export async function POST(request: Request) {
  if (!validateAuthToken(request, "ADMIN_TOKEN")) return unauthorized();
  const raw = await request.text();
  let body;
  try {
    body = JSON.parse(raw.trim() || "{}");
  } catch {
    return badRequest("JSON invalide");
  }
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((k) => k !== "symbols")
  )
    return badRequest("Objet { symbols?: string[] } attendu");
  const selected = body.symbols === undefined ? symbols : body.symbols;
  if (
    !Array.isArray(selected) ||
    !selected.length ||
    selected.length > symbols.length ||
    !selected.every((s) => symbols.includes(s))
  )
    return badRequest("Titres hors univers Radar ou liste invalide");
  return Response.json(await backfill(selected));
}
