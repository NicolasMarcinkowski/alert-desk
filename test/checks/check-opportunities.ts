import assert from "node:assert/strict";
import { checkLevel, Detector, usable } from "../../src/lib/opportunities/detector.ts";
import { analysisBody, prepareReview, MAX_BYTES, MODEL, OUTPUT_TOKENS, parseReview } from "../../src/lib/opportunities/analysis.ts";
import { newsSnapshot, storedNews } from "../../src/lib/opportunities/news.ts";
import { pilotConfig, reviewPlan } from "../../src/lib/opportunities/pilot.ts";
import { headlinesAt, rememberHeadlines } from "../../src/lib/radar/news-cache.ts";
import { compare, pairedStudy, type Trial } from "../../src/lib/opportunities/comparison.ts";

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
assert.equal(newsSnapshot(scan, t - 1).news.length, 0);
assert.equal(newsSnapshot(scan, t + 610_000).news.length, 0);
assert.deepEqual(newsSnapshot(scan, t).news, [{ headline: "connue", publishedAt: t - 5000 }]);
const report = newsSnapshot({ updated: new Date(t), payload: { newsOk: true, news: [
  { headline: "Conférence", summary: "<p>Chiffres   publiés</p>", source: "Émetteur", time: t - 1, url: "https://example.org/a" },
  { headline: " conférence ", time: t },
  { headline: "Même URL", time: t, url: "https://example.org/a" },
  { headline: "Autre", time: t, url: "javascript:alert(1)" },
  { headline: "Après", time: t + 1 },
] } }, t + 2);
assert.equal(report.news.length, 2);
assert.equal(report.news[0].summary, "Chiffres publiés");
assert.equal(storedNews(report)[1].url, undefined);
assert.equal(newsSnapshot({ updated: new Date(t), payload: { newsOk: false, news: [] } }, t).observedAt, null);
const enriched = prepareReview(d, report.news);
assert.ok(enriched.body && !enriched.body.includes("example.org") && enriched.body.includes("Chiffres publiés"));
assert.equal(enriched.count, 2);
const huge = prepareReview(d, [...report.news, { headline: "X".repeat(5000), publishedAt: t }]);
assert.equal(huge.count, 2);
const body = analysisBody({ ...d, level: 12345.98 }, newsSnapshot(scan, t).news);
assert.ok(body && !body.includes("12345.98") && !body.includes("future"));
assert.equal(JSON.parse(body).store, false);
assert.equal(analysisBody(d, [{ headline: "A".repeat(5000), publishedAt: t }]), null);
assert.ok(Buffer.byteLength(body) <= MAX_BYTES);
assert.equal(JSON.parse(body).max_output_tokens, OUTPUT_TOKENS);
assert.ok(!analysisBody(d, [{ headline: "Bilan https://example.org", publishedAt: t }])?.includes("example.org"));
assert.equal(newsSnapshot(scan, t + 600_001).newsState, "STALE");
assert.equal(newsSnapshot(null, t).newsState, "UNAVAILABLE");
assert.equal(newsSnapshot({ updated: new Date(t), payload: { newsOk: true, news: [] } }, t).newsState, "EMPTY");
assert.equal(newsSnapshot({ ...scan, payload: { ...scan.payload, newsObservedAt: t + 1 } }, t).newsState, "UNAVAILABLE");
assert.equal(storedNews({ news: [{ headline: "titre", publishedAt: t, url: "https://id:mdp@example.org" }] })[0].url, undefined);
rememberHeadlines("AMD", scan.payload.news, t);
rememberHeadlines("AMD", [{ time: t - 10, headline: "antidatée" }], t + 10);
assert.equal(newsSnapshot(headlinesAt("AMD", t)!, t).news[0].headline, "connue");
rememberHeadlines("AMD", null, t + 20);
assert.equal(newsSnapshot(headlinesAt("AMD", t + 20)!, t + 20).newsState, "UNAVAILABLE");
const key = {
  OPPORTUNITIES_OPENAI_KEY: "test", OPPORTUNITIES_AI_DAILY_LIMIT: "12", OPPORTUNITIES_AI_MONTHLY_LIMIT: "240",
};
assert.equal(pilotConfig({ OPPORTUNITIES_AI_MODE: "review", OPPORTUNITIES_OPENAI_KEY: "test" }).mode, "local");
assert.equal(pilotConfig({ ...key, OPPORTUNITIES_AI_MODE: "review", OPPORTUNITIES_AI_MONTHLY_LIMIT: "0" }).mode, "local");
assert.deepEqual(pilotConfig(key), { mode: "local", daily: 12, monthly: 240 });
assert.equal(pilotConfig({ OPPORTUNITIES_AI_MODE: "review" }).mode, "local");
assert.equal(pilotConfig({ ...key, OPPORTUNITIES_AI_MODE: "compare" }).mode, "compare");
assert.equal(pilotConfig({ ...key, OPPORTUNITIES_AI_MODE: "compar" }).mode, "local");
assert.equal(pilotConfig({ ...key, OPPORTUNITIES_NEWS_COMPARISON: "1" }).mode, "local");
assert.equal(pilotConfig({ OPPORTUNITIES_AI_DAILY_LIMIT: "-1" }).daily, 0);
assert.equal(pilotConfig({ OPPORTUNITIES_AI_MONTHLY_LIMIT: "5001" }).monthly, 0);
assert.equal(reviewPlan("local", d, false, false, report.news).state, "OFF");
assert.equal(reviewPlan("compare", d, true, false, report.news).state, "OFF");
assert.equal(reviewPlan("compare", { ...d, filterPassed: null }, false, false, []).state, "SKIPPED");
assert.equal(reviewPlan("compare", d, true, true, report.news).control, null);
assert.equal(reviewPlan("compare", d, false, false, []).control, null);
assert.equal(reviewPlan("review", d, false, false, report.news).control, null);
assert.ok(reviewPlan("compare", d, false, false, report.news).control);
const analysis = { verdict: "WATCH", reason: "Mouvement", risk: "Repli" };
assert.deepEqual(parseReview(analysis), analysis);
assert.equal(parseReview({ ...analysis, verdict: "BUY" }), null);
assert.equal(parseReview({ ...analysis, risk: "https://example.com" }), null);
const good = { filterPassed: true, analyzedAt: new Date(t), entryAt: new Date(at), analysis, net: 1 };
const groups = compare([good, { ...good, analysis: { ...analysis, verdict: "DISCARD" }, net: -2 },
  { ...good, analyzedAt: new Date(at) }, { ...good, filterPassed: false }, { ...good, analysis: null }]);
assert.deepEqual(groups.map((s) => s.stats?.n), [5, 4, 2, 1, 1]);
assert.equal(groups[2].stats?.mean, -0.5);

// Cas A–E du protocole. Les deux avis sont horodatés indépendamment.
const first = new Date(t);
function trial(symbol: string, net: number | null, verdict: string, without: string, ts = t): Trial {
  return {
    ...good, symbol, net, detectedAt: new Date(ts), analyzedAt: new Date(ts + 100),
    entryAt: new Date(ts + 3_000), analysisState: "DONE", status: net === null ? "INSUFFICIENT_DATA" : "RESOLVED",
    analysis: { ...analysis, verdict, ...report, newsUsed: 1, mode: "compare", model: MODEL,
      controlState: "DONE", controlAt: new Date(ts + 120).toISOString(),
      withoutNews: { ...analysis, verdict: without } },
  };
}
const a = trial("A", 1, "WATCH", "WAIT");
const b = trial("B", -2, "DISCARD", "WATCH");
const c = trial("C", 3, "WAIT", "WAIT");
const late = { ...trial("D", 4, "WATCH", "WAIT"), analyzedAt: a.entryAt };
const missing = trial("E", null, "WATCH", "WATCH");
const finalDate = t + 91 * 86400000;
const results = pairedStudy([a, b, c, late, missing, { ...a, filterPassed: false }], first, finalDate);
assert.equal(results.end, "2026-10-06");
assert.equal(results.news.n, 3);
assert.equal(results.news.changed, 2);
assert.equal(results.news.coverage, 0.6);
assert.equal(results.news.primary.retained?.rate, 1);
assert.equal(results.news.baseline.retained?.rate, 0);
assert.equal(results.news.mean, 1);
assert.equal(results.local.mean, -1 / 3);
assert.equal(results.local.verdict, "Non concluant");
assert.equal(results.news.interval, null);
assert.equal(results.excluded.afterEntry, 1);
assert.equal(results.excluded.missing, 1);
const control = (override: object) => ({ ...a, analysis: { ...(a.analysis as object), ...override } });
const rejects = pairedStudy([
  ...["ERROR", "OFF", "LIMIT", "LATE"].map(analysisState => ({ ...a, analysisState })),
  control({ controlAt: a.entryAt!.toISOString() }), control({ controlState: "LATE" }),
  control({ newsUsed: 0 }), { ...a, status: "PENDING" }, control({ news: [] }),
], first, finalDate);
assert.deepEqual(rejects.excluded, {
  pending: 1, missing: 0, off: 1, limit: 1, failed: 1, late: 1, afterEntry: 0,
  controlFailed: 1, controlLate: 1, controlAfterEntry: 1,
});
assert.equal(rejects.complete, false);
assert.equal(rejects.local.n, 4);
assert.equal(rejects.news.eligible, 8);
assert.equal(rejects.news.n, 0);
// Deux séances de deux paires. Écarts 1,1 puis 3,3. Erreur type groupée = 1.
const second = trial("D", 3, "WATCH", "WAIT", t + 86400000);
const interval = pairedStudy([a, { ...a, symbol: "B" }, second, { ...second, symbol: "C" }], first, finalDate);
assert.equal(interval.news.interval?.high, 4.242);
assert.equal(interval.news.verdict, "Non concluant");
// 40 séances fictives, 6 titres par séance. Toutes les pertes sont évitées.
const sample = Array.from({ length: 240 }, (_, i) =>
  trial("S" + (i % 6), i % 2 ? 2 : -1, i % 2 ? "WATCH" : "WAIT", "WATCH", t + Math.floor(i / 6) * 86400000));
const full = pairedStudy(sample, first, finalDate);
assert.equal(full.local.sessions, 40);
assert.equal(full.local.verdict, "Gain exploratoire");
assert.equal(full.news.verdict, "Gain exploratoire");
assert.equal(pairedStudy(sample, first, t + 45 * 86400000).news.verdict, "Non concluant");
assert.equal(pairedStudy(sample.map(r => ({ ...r, symbol: "A" })), first, finalDate).news.verdict, "Non concluant");
assert.equal(pairedStudy(sample.map((r, i) => i < 50 ? { ...r, analysisState: "ERROR" } : r), first, finalDate).local.verdict, "Non concluant");
assert.equal(pairedStudy(sample.map(r => ({ ...r, net: 2 })), first, finalDate).local.verdict, "Critère non atteint");
console.log("Opportunités · flux, chronologie, IA, exclusions et incertitude par séance vérifiés");
