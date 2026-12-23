import { validateAuthToken, unauthorized, badRequest } from "@/lib/api/validation";
import { backfillIntradayBars } from "@/lib/marketdata/intraday-store";
import { symbols as RADAR_SYMBOLS } from "@/lib/radar/patterns";

export const maxDuration = 300;

const RANGES = new Set(["5d", "1mo", "60d"]);
const SYMBOL = /^[A-Z][A-Z0-9.\-]{0,9}$/;

/**
 * Remplit `intraday_bars` avec l'historique 5 min disponible (Yahoo : 60 jours
 * max) — à lancer une fois après le déploiement, puis au besoin après une
 * coupure. Idempotent. Corps JSON optionnel : { symbols?: string[], range?: "5d"|"1mo"|"60d" }.
 * Par défaut : l'univers du radar (qui contient celui des setups et SPY, la
 * référence de marché des issues).
 */
export async function POST(request: Request) {
  if (!validateAuthToken(request, "ADMIN_TOKEN")) return unauthorized();

  const body = (await request.json().catch(() => ({}))) as {
    symbols?: unknown;
    range?: unknown;
  };
  const range = body.range === undefined ? "60d" : body.range;
  if (typeof range !== "string" || !RANGES.has(range)) {
    return badRequest("range invalide (5d, 1mo ou 60d)");
  }
  let symbols: readonly string[] = RADAR_SYMBOLS;
  if (body.symbols !== undefined) {
    if (
      !Array.isArray(body.symbols) ||
      body.symbols.length === 0 ||
      body.symbols.length > 50 ||
      !body.symbols.every((s) => typeof s === "string" && SYMBOL.test(s))
    ) {
      return badRequest("symbols invalide (1 à 50 tickers en majuscules)");
    }
    symbols = body.symbols as string[];
  }

  const results = await backfillIntradayBars(symbols, range);
  const failed = Object.entries(results).filter(([, r]) => "error" in r).length;
  return Response.json({ range, symbols: symbols.length, failed, results });
}
