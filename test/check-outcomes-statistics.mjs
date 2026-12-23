import assert from "node:assert/strict";
import { groupOutcomes, summarize } from "../src/lib/outcomes/statistics.ts";
assert.equal(summarize([]), null);
const sample = summarize([4, -1, 0, 1]);
assert.equal(sample.mean, 1);
assert.equal(sample.median, 0.5);
assert.equal(sample.rate, 0.5);
assert.ok(Math.abs(sample.low - 0.15004) < 0.00001);
assert.ok(Math.abs(sample.high - 0.84996) < 0.00001);
assert.equal(summarize([8, 1, 2]).median, 2);
const row = {
  detectedAt: new Date(0),
  source: "RADAR",
  strategyKey: "a",
  strategyVersion: 1,
  executionVersion: 1,
  horizon: "1h",
  regime: "UNKNOWN",
  symbol: "SPY",
  status: "RESOLVED",
  netReturnPct: 0,
};
const rows = [row, { ...row, regime: "BULL_LOW_VOL", symbol: "QQQ" }];
assert.equal(groupOutcomes(rows).length, 1);
for (const key of ["symbol", "regime"])
  assert.equal(groupOutcomes(rows, key).length, 2);
for (const key of [
  "source",
  "strategyKey",
  "strategyVersion",
  "executionVersion",
  "horizon",
])
  assert.equal(groupOutcomes([row, { ...row, [key]: 2 }]).length, 2);
assert.deepEqual(
  groupOutcomes([
    { ...row, status: "PENDING" },
    { ...row, netReturnPct: null },
  ]),
  [],
);
assert.deepEqual(
  groupOutcomes([{ ...row, strategyKey: "small" }, ...Array(30).fill(row)]).map(
    (g) => g.n,
  ),
  [30, 1],
);
console.log("Statistiques du laboratoire OK");
const a = {
  ...row,
  origin: "LIVE",
  detectedAt: new Date("2026-03-06T15:00Z"),
  grossReturnPct: 2,
  direction: -1,
  benchmarkReturnPct: 1,
  mfePct: 4,
  maePct: 0,
};
const b = {
  ...a,
  detectedAt: new Date("2026-03-09T14:00Z"),
  benchmarkReturnPct: null,
  mfePct: null,
};
const [g] = groupOutcomes([a, b], "hour");
assert.deepEqual(
  [g.n, g.sessions, g.hour, g.excess.mean, g.excess.n, g.mfe.mean, g.mae.mean],
  [2, 2, 10, 3, 1, 4, 0],
);
assert.equal(groupOutcomes([a, { ...a, origin: "BACKFILL" }]).length, 2);
assert.equal(
  groupOutcomes(
    [a, { ...a, detectedAt: new Date("2026-03-06T16:00Z") }],
    "hour",
  ).length,
  2,
);
