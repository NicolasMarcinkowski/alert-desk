import type { Bar } from "../marketdata/bars";
import { nyDay } from "../marketdata/ny-time.ts";
import { step, type Signal } from "./patterns.ts";

// Six consecutive five-minute candles, from first open to last close.
function change(bars: Map<number, Bar>, end: number) {
  const start = end - 6 * step;
  const first = bars.get(start);
  if (!first || first.o <= 0 || nyDay(start) !== nyDay(end)) return null;
  for (let t = start; t < end; t += step) if (!bars.has(t)) return null;
  return 100 * (bars.get(end - step)!.c / first.o - 1);
}
export function radarContext(
  s: Signal,
  frames: { minutes: number; signals: Signal[] }[],
  bars: Map<number, Bar>,
  spy: Map<number, Bar>,
) {
  const agreeingMinutes = frames
    .filter(({ minutes, signals }) => {
      if (minutes >= 390) return false;
      const last = signals.findLast((x) => x.end <= s.end);
      return (
        last &&
        last.end > s.end - minutes * 60000 &&
        nyDay(last.end) === nyDay(s.end) &&
        last.direction === s.direction
      );
    })
    .map((f) => f.minutes);
  const a = change(bars, s.end),
    b = change(spy, s.end);
  return {
    agreeingMinutes,
    relative30mPct: a === null || b === null ? null : a - b,
  };
}
