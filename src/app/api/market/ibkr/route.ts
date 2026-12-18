import { readFile } from "node:fs/promises";
import { requireSession, unauthorized } from "@/lib/api/validation";

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const owner = process.env.IBKR_OWNER_EMAIL?.trim().toLowerCase();
  if (!owner || session.user.email?.toLowerCase() !== owner) {
    return new Response(null, { status: 403 });
  }
  const quotes: Record<string, { price: number; ts: number }> = {};
  try {
    const data = JSON.parse(await readFile("/quotes/market.json", "utf8"));
    const now = Date.now();
    for (const symbol of ["SPY", "QQQ"]) {
      const row = data?.[symbol];
      if (row && Number.isFinite(row.price) && row.price > 0 &&
          Number.isSafeInteger(row.ts) && row.ts <= now && now - row.ts <= 25000) {
        quotes[symbol] = { price: row.price, ts: row.ts };
      }
    }
  } catch {
    // No bridge or gateway still starting. Keep the historical dashboard available.
  }
  return Response.json(quotes, { headers: { "Cache-Control": "private, no-store" } });
}
