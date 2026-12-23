import { nyMinute } from "../marketdata/ny-time.ts";
import type { Signal } from "./patterns.ts";

export const detectionDelayMs = 15_000;
export type Candidate = Signal & { minutes: number };
export function eligible(s: Signal, minutes: number) {
  return minutes < 390 && s.score >= 80 && nyMinute(s.end) < 900;
}
// One symbol per call. Selection must precede any check for future prices.
export function selectSignals(
  frames: { minutes: number; signals: Signal[] }[],
) {
  const best = new Map<number, Candidate>();
  for (const { minutes, signals } of frames)
    for (const s of signals) {
      if (!eligible(s, minutes)) continue;
      const old = best.get(s.end);
      if (
        !old ||
        s.score > old.score ||
        (s.score === old.score && minutes > old.minutes)
      )
        best.set(s.end, { ...s, minutes });
    }
  return [...best.values()].sort((a, b) => a.end - b.end);
}
