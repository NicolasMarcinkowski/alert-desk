import type { Bar } from "../marketdata/bars";
import { nyDay } from "../marketdata/ny-time.ts";
import { clean, evaluate } from "./patterns.ts";
import { radarContext } from "./context.ts";
import { selectSignals, detectionDelayMs } from "./selection.ts";
import { radarInput } from "./outcome-input.ts";

export function replay(
  symbol: string,
  history: Bar[],
  spy: Map<number, Bar>,
  now: number,
) {
  const bars = clean(history, now);
  const days = [...new Set(bars.map((b) => nyDay(b.t)))];
  if (days.length <= 10) return [];
  const lookup = new Map(bars.map((b) => [b.t, b]));
  const frames = [5, 15, 60].map((m) => evaluate(bars, m, lookup));
  return selectSignals(frames)
    .filter((s) => nyDay(s.end) >= days[10] && s.end + detectionDelayMs <= now)
    .map((s) =>
      radarInput(
        symbol + "-" + s.end,
        symbol,
        { ...s, news: [] },
        s.end + detectionDelayMs,
        radarContext(s, frames, lookup, spy),
      ),
    );
}
