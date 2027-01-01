import { nyDay, nyMinute, SESSION_OPEN_MINUTE, sessionCloseMinute } from "@/lib/marketdata/ny-time";

// Yahoo date le sous-jacent, sans garantir l'heure du bid/ask de la jambe.
export function currentChain(at: number | undefined, now: number): at is number {
  if (!at || !Number.isFinite(at) || at > now || now - at > 25 * 60_000) return false;
  const day = nyDay(now);
  return nyDay(at) === day && nyMinute(at) >= SESSION_OPEN_MINUTE &&
    nyMinute(at) <= sessionCloseMinute(day);
}

export function matchesContract(symbol: string, expiry: string, right: string, strike: number, occ?: string) {
  const ticks = Math.round(strike * 1000);
  return !!occ && (right === "CALL" || right === "PUT") && ticks > 0 &&
    occ === symbol + expiry.slice(2).replaceAll("-", "") +
      (right === "CALL" ? "C" : "P") + String(ticks).padStart(8,"0");
}
