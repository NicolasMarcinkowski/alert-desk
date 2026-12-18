import { FlexError, validateFlexQuery } from "@/lib/flex/client";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api/validation";

function testError(e: unknown): string {
  if (!(e instanceof FlexError)) {
    return "Connexion à IBKR impossible. Vérifie l’accès Internet du NAS.";
  }
  const code = e.code && /^\d{4}$/.test(e.code) ? e.code : "";
  const prefix = code ? `IBKR ${code} · ` : "IBKR · ";
  if (e.kind === "RATE_LIMITED") return prefix + "Trop de demandes. Attends une minute avant de réessayer.";
  if (/ip address|invalid ip/i.test(e.message)) return prefix + "Vérifie les restrictions IP du service Flex Web.";
  if (/query/i.test(e.message)) return prefix + "Vérifie le numéro de demande du rapport Flex.";
  if (/token/i.test(e.message) || e.kind === "AUTH") return prefix + "Vérifie le jeton Flex, sa validité et les restrictions IP.";
  const http = e.message.match(/^Flex HTTP (\d{3})/);
  if (http) return prefix + "Erreur HTTP " + http[1];
  if (e.message === "Réponse SendRequest illisible") return prefix + "Réponse du service Flex illisible.";
  return prefix + "Demande refusée par le service Flex.";
}

/**
 * Dry-run SendRequest sur des credentials non persistés — utilisé par le
 * wizard de connexion IBKR (étape Vérification) avant la création du compte.
 * Le token n'est jamais stocké ici ; il ne transite qu'en mémoire.
 */
export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();

  const body = await request.json().catch(() => null);
  const flexToken =
    typeof body?.flexToken === "string" ? body.flexToken.trim() : "";
  const queryIdTradeConfirms =
    typeof body?.queryIdTradeConfirms === "string"
      ? body.queryIdTradeConfirms.trim()
      : "";
  const queryIdActivity =
    typeof body?.queryIdActivity === "string" ? body.queryIdActivity.trim() : "";

  if (!flexToken) return badRequest("flexToken requis");
  if (!queryIdTradeConfirms && !queryIdActivity) {
    return badRequest("au moins un query ID requis");
  }

  const queries = [
    ...(queryIdTradeConfirms
      ? [{ queryId: queryIdTradeConfirms, type: "TRADE_CONFIRMS" }]
      : []),
    ...(queryIdActivity
      ? [{ queryId: queryIdActivity, type: "ACTIVITY" }]
      : []),
  ];

  const results: {
    queryId: string;
    type: string;
    ok: boolean;
    error?: string;
    authError?: boolean;
  }[] = [];

  for (const query of queries) {
    if (results.length) await new Promise(resolve => setTimeout(resolve, 1100));
    try {
      await validateFlexQuery(flexToken, query.queryId);
      results.push({ queryId: query.queryId, type: query.type, ok: true });
    } catch (e) {
      results.push({
        queryId: query.queryId,
        type: query.type,
        ok: false,
        error: testError(e),
        authError: e instanceof FlexError && e.kind === "AUTH",
      });
    }
  }

  return Response.json({
    ok: results.every((r) => r.ok),
    results,
  });
}
