import assert from "node:assert/strict";
import { CANDLE_RULES } from "../src/lib/rules/candles.ts";
const down = [110, 111, 99, 100];
const fixtures = [
  ["hammer", "shooting_star", [[100, 102, 97, 101.5]]],
  ["bullish_engulfing", "bearish_engulfing", [down, [99, 112, 98, 111]]],
  [
    "morning_star",
    "evening_star",
    [down, [98, 100, 96, 99], [99, 109, 98, 108]],
  ],
  [
    "three_white_soldiers",
    "three_black_crows",
    [
      [100, 106, 99, 105],
      [104, 110, 103, 109],
      [108, 114, 107, 113],
    ],
  ],
  ["piercing_line", "dark_cloud_cover", [down, [98, 108, 97, 107]]],
  ["bullish_harami", "bearish_harami", [down, [101, 105, 100, 104]]],
];
const trend = Array.from({ length: 6 }, (_, i) => [
  117 - i,
  118 - i,
  115 - i,
  116 - i,
]);
const bar = ([o, h, l, c], t) => ({ o, h, l, c, t: t * 86400000, v: 1 });
assert.equal(CANDLE_RULES.length, 12);
for (const [up, dn, shape] of fixtures)
  for (const key of [up, dn]) {
    const rule = CANDLE_RULES.find((r) => r.key === key);
    const series = [...trend, ...shape].map(([o, h, l, c], i) =>
      bar(key === up ? [o, h, l, c] : [250 - o, 250 - l, 250 - h, 250 - c], i),
    );
    const n = series.length;
    assert.equal(rule.minBars, n);
    assert.equal(rule.direction, key === up ? "CALL" : "PUT");
    assert.equal(rule.detect(series), true, key);
    assert.equal(rule.detect(series.slice(1)), false);
    const wrong = series
      .slice(0, 6)
      .reverse()
      .map((x, i) => ({ ...x, t: series[i].t }));
    assert.equal(rule.detect([...wrong, ...series.slice(6)]), false, key);
    const future = [...series, bar([100, 101, 99, 100], n)];
    assert.equal(rule.detect(future), false, key);
    assert.equal(
      rule.detect(future.filter((b) => b.t <= series[n - 1].t)),
      true,
      key,
    );
  }
console.log("12 figures journalières vérifiées");
