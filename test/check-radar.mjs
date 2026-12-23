import assert from "node:assert/strict";
import {
  currentStrategy,
  strategyVersion,
  clean,
  aggregate,
  evaluate,
  outcome,
  step,
  minute,
} from "../src/lib/radar/patterns.ts";

assert.equal(currentStrategy({ strategyVersion }), true);
assert.equal(currentStrategy({}), false);
assert.equal(currentStrategy({ strategyVersion: "other" }), false);
assert.equal(currentStrategy(null), false);

const t = Date.parse("2026-03-02T14:30:00Z");
assert.equal(minute(t), 570);
assert.equal(minute(Date.parse("2026-03-09T13:30:00Z")), 570);
const bars = Array.from({ length: 78 }, (_, i) => ({
  t: t + i * step,
  o: 100,
  c: 100.5,
  h: 101,
  l: 99,
  v: 100,
}));
const byTime = (xs) => new Map(xs.map((b) => [b.t, b]));
assert.equal(
  clean([...bars, bars[2], { ...bars[4], v: null }], t + 77 * step).length,
  77,
);
assert.equal(aggregate(bars, 15).length, 26);
assert.equal(aggregate(bars, 60).length, 6);
assert.equal(aggregate(bars, 390).length, 1);
assert.equal(
  aggregate(
    bars.filter((_, i) => i !== 7),
    390,
  ).length,
  0,
);
assert.equal(outcome(byTime(bars.slice(0, 11)), t, 1), null);
assert.ok(Math.abs(outcome(byTime(bars), t, 1) - 0.4) < 1e-8);
assert.ok(Math.abs(outcome(byTime(bars), t, -1) + 0.6) < 1e-8);
const xs = Array.from({ length: 6 }, (_, d) =>
  bars.map((b) => ({ ...b, t: b.t - d * 86400000 })),
)
  .reverse()
  .flat();
const k = xs.length - 40;
xs[k] = { ...xs[k], h: 104, c: 103.9, v: 300 };
const x = evaluate(xs.slice(0, k + 1), 5, byTime(xs.slice(0, k + 1)));
assert.ok(x.last.patterns.includes("Cassure 20 bougies"));
assert.equal(x.last.volume, 3);
assert.ok(x.last.score >= 80);
assert.deepEqual(x.stats, {});
const full = evaluate(xs, 5, byTime(xs));
assert.equal(full.stats["Cassure 20 bougies ↑"].n, 1);
assert.equal(full.stats["Cassure 20 bougies ↑"].wins, 1);
assert.equal(aggregate(bars.slice(1), 15).length, 25);
console.log("Radar: OK");

const sample = [
  { ...bars[0], o: 105, c: 100, h: 106, l: 99 },
  { ...bars[1], o: 99, c: 99.1, h: 100, l: 98 },
  { ...bars[2], o: 100, c: 104, h: 105, l: 100 },
];
assert.ok(
  evaluate(sample, 5, byTime(sample)).last.patterns.includes("Étoile du matin"),
);
const down = [
  { ...bars[0], c: 101 },
  { ...bars[1], o: 101, c: 99 },
];
assert.ok(evaluate(down, 5, byTime(down)).last.patterns.includes("Englobante"));
const gap = bars.slice(1, 7);
gap[5] = { ...gap[5], c: 103, h: 104 };
assert.ok(
  !evaluate(gap, 5, byTime(gap)).last.patterns.includes("Cassure ouverture"),
);

import { radarInput } from "../src/lib/radar/outcome-input.ts";
const event = {
  end: t,
  score: 90,
  patterns: ["Cassure", "VWAP"],
  volume: 2,
  pressure: -0.8,
  minutes: 15,
  direction: -1,
};
assert.deepEqual(radarInput("abc", "SPY", event, t + 12000), {
  source: "RADAR",
  signalId: "abc",
  symbol: "SPY",
  strategyKey: "Cassure + VWAP",
  strategyVersion: 2,
  direction: -1,
  detectedAt: t + 12000,
  entry: { kind: "next_open" },
  costBps: 10,
  context: {
    score: 90,
    figures: event.patterns,
    volume: 2,
    pressure: -0.8,
    minutes: 15,
  },
});
assert.equal(
  radarInput("abc", "SPY", { ...event, patterns: [] }, t).strategyKey,
  "confluence",
);

import { selectSignals, detectionDelayMs } from "../src/lib/radar/selection.ts";
import { replay } from "../src/lib/radar/replay.ts";
import { radarContext } from "../src/lib/radar/context.ts";
const frame = (minutes, score, end = t) => ({
  minutes,
  signals: [{ ...event, score, end }],
});
const picks = selectSignals([
  frame(5, 80),
  frame(15, 80),
  frame(60, 79),
  frame(390, 100),
  frame(5, 99, t + step),
  frame(15, 90, t + step),
  frame(5, 100, t + 66 * step),
]);
assert.deepEqual(
  picks.map((s) => s.minutes),
  [15, 5],
);
assert.equal(
  radarInput("a", "SPY", { ...event, patterns: ["VWAP", "Cassure"] }, t)
    .strategyKey,
  "Cassure + VWAP",
);
const history = Array.from({ length: 11 }, (_, i) =>
  bars.map((b) => ({
    ...b,
    t: b.t - [14, 13, 12, 11, 10, 7, 6, 5, 4, 3, 0][i] * 86400000,
  })),
).flat();
history[history.length - 40] = xs[k];
const end = xs[k].t + step;
const run = (now) => replay("QQQ", history, byTime(bars), now);
assert.equal(run(end).length, 0);
const first = run(end + detectionDelayMs);
assert.equal(first.length, 1);
assert.ok(Math.abs(first[0].context.relative30mPct - 3.4) < 1e-8);
assert.equal(first[0].detectedAt, end + 15000);
const ids = new Set();
for (let i = 0; i < 2; i++) {
  const again = run(t + 78 * step);
  assert.deepEqual(again, first);
  again.forEach((s) => ids.add(s.signalId));
}
assert.equal(ids.size, 1);
assert.deepEqual(
  replay("QQQ", history.slice(78), byTime(bars), t + 78 * step),
  [],
);
const past = frame(15, 90, end);
past.signals.push({ ...event, end: end + step, direction: 1 });
assert.deepEqual(
  radarContext({ ...event, end }, [past], new Map(), byTime(bars)),
  { agreeingMinutes: [15], relative30mPct: null },
);
