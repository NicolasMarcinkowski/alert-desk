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
