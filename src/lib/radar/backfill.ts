import { loadIntradayBars } from "@/lib/marketdata/intraday-store";
import {
  registerSignals,
  resolvePendingOutcomes,
  spyDailyBars,
} from "@/lib/outcomes/repository";
import { replay } from "./replay";
import { step } from "./patterns";

export async function backfill(symbols: string[], now = Date.now()) {
  const read = (symbol: string) =>
    loadIntradayBars(symbol, "5m", now - 60 * 86400000, now - step);
  const reference = await read("SPY");
  const spy = new Map(reference.map((b) => [b.t, b]));
  const inputs = [];
  for (const symbol of new Set(symbols)) {
    inputs.push(
      ...replay(
        symbol,
        symbol === "SPY" ? reference : await read(symbol),
        spy,
        now,
      ),
    );
  }
  const created = inputs.length
    ? await registerSignals(inputs, await spyDailyBars(), {
        origin: "BACKFILL",
      })
    : 0;
  const resolution = await resolvePendingOutcomes(now, {
    source: "RADAR",
    origin: "BACKFILL",
  });
  return { signals: inputs.length, created, resolution };
}
