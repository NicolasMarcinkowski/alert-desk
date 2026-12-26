import assert from "node:assert/strict";
import { checkLevel, Detector, usable } from "../../src/lib/opportunities/detector.ts";
import { analysisBody, knownNews, MAX_BYTES, MAX_CALLS, OUTPUT_TOKENS, parseReview } from "../../src/lib/opportunities/analysis.ts";
import { compare } from "../../src/lib/opportunities/comparison.ts";

const t = Date.parse("2026-07-08T14:00:00Z");
function tick(ts: number, last = 100, symbol = "NVDA") {
  return { symbol, ts, last, source: "finnhub", delayed: false, websocket: true };
}
assert.ok(usable(tick(t), t));
for (const q of [
  { ...tick(t), websocket: false }, { ...tick(t), delayed: true },
  { ...tick(t), source: "inject" }, tick(t, -1), tick(t, NaN),
  tick(t - 5_001), tick(t + 1),
]) assert.equal(usable(q, t), false);
for (const iso of ["2026-07-11T14:00Z", "2026-01-02T14:15Z", "2026-11-27T18:00Z"]) {
  const ms = Date.parse(iso);
  assert.equal(usable(tick(ms), ms), false);
}

function opening(skip = -1, withSpy = true) {
  const detector = new Detector();
  for (let i = 0; i < 30; i++) {
    if (i === skip) continue;
    const time = t - (29 - i) * 60_000 - 1000;
    assert.equal(detector.observe(tick(time, i < 25 ? 100 : 102), time), null);
    if (withSpy) detector.observe(tick(time, 100, "SPY"), time);
  }
  return detector;
}
const tape = opening();
assert.equal(tape.observe(tick(t, 102), t), null);
assert.equal(tape.observe(tick(t - 1, 200), t), null);
assert.equal(tape.observe({ ...tick(t, 103), delayed: true }, t), null);
const d = tape.observe(tick(t + 1, 103), t + 5);
assert.ok(d);
assert.equal(d.detectedAt, t + 5);
assert.equal(d.level, 102);
assert.equal(d.direction, 1);
assert.equal(d.context.typicalPct, 0);
assert.equal(d.context.benchmarkPct, 0);
assert.equal(d.filterPassed, true);
assert.equal(tape.observe(tick(t + 6, 90), t + 6), null);
assert.equal(opening(2).observe(tick(t, 103), t), null);
assert.equal(opening().observe(tick(t + 10_000, 103), t + 10_000), null);
assert.equal(opening().observe(tick(t, 99), t)?.filterPassed, false);
assert.equal(opening(-1, false).observe(tick(t, 99), t)?.filterPassed, null);
assert.equal(opening().observe(tick(t, 99), t)?.direction, -1);

const at = d.detectedAt + 60_000;
assert.equal(checkLevel(d, tick(at - 1, 103), at), null);
assert.equal(checkLevel(d, tick(at, 103, "AMD"), at), null);
assert.equal(checkLevel(d, tick(at, 102), at)?.held, false);
assert.equal(checkLevel(d, tick(at, 103), at)?.held, true);
assert.equal(checkLevel(d, tick(at + 11_000, 103), at + 11_000), null);
const scan = { updated: new Date(t), payload: { news: [
  { headline: "ancienne", time: t - 7 * 3600000 },
  { headline: "connue", time: t - 5000 }, { headline: "future", time: t + 1 },
] } };
assert.equal(knownNews(scan, t - 1).length, 0);
assert.equal(knownNews(scan, t + 610_000).length, 0);
assert.deepEqual(knownNews(scan, t), [{ headline: "connue", publishedAt: t - 5000 }]);
const body = analysisBody({ ...d, level: 12345.98 }, knownNews(scan, t));
assert.ok(body && !body.includes("12345.98") && !body.includes("future"));
assert.equal(JSON.parse(body).store, false);
assert.equal(analysisBody(d, [{ headline: "A".repeat(5000), publishedAt: t }]), null);
assert.ok(((MAX_BYTES + 1000) * 0.1 + OUTPUT_TOKENS * 0.5) * MAX_CALLS / 1e6 <= 5);
const analysis = { verdict: "WATCH", reason: "Mouvement", risk: "Repli" };
assert.deepEqual(parseReview(analysis), analysis);
assert.equal(parseReview({ ...analysis, verdict: "BUY" }), null);
assert.equal(parseReview({ ...analysis, risk: "https://example.com" }), null);
const good = { filterPassed: true, analyzedAt: new Date(t), entryAt: new Date(at), analysis, net: 1 };
const groups = compare([good, { ...good, analysis: { ...analysis, verdict: "DISCARD" }, net: -2 },
  { ...good, analyzedAt: new Date(at) }, { ...good, filterPassed: false }, { ...good, analysis: null }]);
assert.deepEqual(groups.map((s) => s.stats?.n), [5, 4, 2, 1, 1]);
assert.equal(groups[2].stats?.mean, -0.5);
console.log("Opportunités · flux, cassures, confirmation, IA et groupes vérifiés");
