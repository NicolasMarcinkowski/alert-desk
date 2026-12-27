import assert from "node:assert/strict";
import { checkLevel, Detector, usable } from "../../src/lib/opportunities/detector.ts";
import { analysisBody, prepareReview, MAX_BYTES, MAX_CALLS, OUTPUT_TOKENS, parseReview } from "../../src/lib/opportunities/analysis.ts";
import { NEWS_STATUS_LABELS, newsSnapshot, storedNews, storedNewsStatus } from "../../src/lib/opportunities/news.ts";
import { compare, compareNews } from "../../src/lib/opportunities/comparison.ts";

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
const pair = {
  ...good,
  analysis: { ...analysis, newsUsed: 1, controlAt: new Date(t).toISOString(),
    withoutNews: { ...analysis, verdict: "WAIT" } },
};
const stats = compareNews([pair, { ...pair, net: -2, analysis: { ...pair.analysis, verdict: "WAIT", withoutNews: analysis } },
  { ...pair, filterPassed: false }, { ...pair, analysis: { ...pair.analysis, controlAt: new Date(at).toISOString() } },
  { ...pair, analyzedAt: new Date(at) }, { ...pair, analysis: { ...pair.analysis, newsUsed: 0 } }, good]);
assert.equal(stats.n, 2);
assert.equal(stats.changed, 2);
assert.equal(stats.withNews?.rate, 1);
assert.equal(stats.withoutNews?.rate, 0);
assert.equal(stats.difference?.mean, 1.5);

// ── Actualités connues au moment du signal : chronologie, états, liens, textes de tiers ──
const min = 60_000;
const item = (headline: string, ago: number, more: object = {}) => ({ headline, time: t - ago, ...more });
const scanAt = (ago: number, news: unknown, newsOk: boolean | undefined = true) =>
  ({ updated: new Date(t - ago), payload: { news, ...(newsOk === undefined ? {} : { newsOk }) } });
const states = (scan: Parameters<typeof newsSnapshot>[0], at = t) => {
  const snap = newsSnapshot(scan, at);
  return [snap.newsStatus, snap.news.length, snap.observedAt];
};
// Cinq états distincts : connues, aucune, source indisponible, trop ancien, relevé remplacé
assert.deepEqual(states(scanAt(min, [item("Résultats publiés", 2 * min)])), ["ok", 1, new Date(t - min).toISOString()]);
assert.deepEqual(states(scanAt(min, [])), ["none", 0, new Date(t - min).toISOString()]);
assert.deepEqual(states(scanAt(min, [], false)), ["unavailable", 0, null]);
assert.deepEqual(states(scanAt(min, "pas une liste")), ["unavailable", 0, null]);
assert.deepEqual(states(null), ["unavailable", 0, null]);
assert.deepEqual(states(scanAt(10 * min, [item("Encore valable", 11 * min)])), ["ok", 1, new Date(t - 10 * min).toISOString()]);
assert.deepEqual(states(scanAt(10 * min + 1, [item("Trop vieux relevé", 11 * min)])), ["stale", 0, null]);
assert.deepEqual(states(scanAt(-1, [item("Vu après le signal", min)])), ["replaced", 0, null]);

// Nouvelle ANTIDATÉE : le relevé d'avant la détection ne la contient pas ; elle n'apparaît que dans
// le relevé suivant, avec une heure de publication ancienne. Elle ne rejoint jamais la fiche.
const before = scanAt(min, [item("Connue avant", 30 * min)]);
const after = scanAt(-30_000, [item("Connue avant", 30 * min), item("Antidatée par le fournisseur", 3 * 60 * min)]);
assert.deepEqual(newsSnapshot(before, t).news.map((n) => n.headline), ["Connue avant"]);
assert.deepEqual(states(after), ["replaced", 0, null]);
// … et dans un même relevé, un titre daté APRÈS l'observation est écarté (horloge du fournisseur en avance)
assert.deepEqual(newsSnapshot(scanAt(min, [item("Datée après le relevé", 30_000), item("Datée avant", 2 * min)]), t).news.map((n) => n.headline), ["Datée avant"]);
// Six heures au plus avant la détection, pas une milliseconde de plus
assert.deepEqual(states(scanAt(min, [item("Limite", 6 * 60 * min)])), ["ok", 1, new Date(t - min).toISOString()]);
assert.equal(newsSnapshot(scanAt(min, [item("Hors limite", 6 * 60 * min + 1)]), t).newsStatus, "none");
// Heure absente ou farfelue : écartée, jamais devinée
assert.equal(newsSnapshot(scanAt(min, [{ headline: "Sans heure" }, item("Heure nulle", t), { headline: "Texte", time: "hier" }]), t).newsStatus, "none");

// Doublons : même titre à la casse ou aux espaces près, même lien sous un autre titre ; trois titres au plus
const dup = newsSnapshot(scanAt(min, [
  item("Accord signé", 5 * min, { url: "https://presse.example.org/a" }),
  item("  ACCORD   signé ", 4 * min),
  item("Reprise par une autre agence", 3 * min, { url: "https://presse.example.org/a" }),
  item("Deuxième", 6 * min), item("Troisième", 7 * min), item("Quatrième", 8 * min),
]), t);
assert.deepEqual(dup.news.map((n) => n.headline), ["Accord signé", "Deuxième", "Troisième"]);

// Liens : seul un lien https vers un nom de domaine public est gardé ; sinon l'article reste, sans lien
const link = (url: unknown) => newsSnapshot(scanAt(min, [item("Titre " + String(url).slice(0, 12), 2 * min, { url })]), t).news[0];
assert.equal(link("https://www.example.org/article?id=7").url, "https://www.example.org/article?id=7");
for (const bad of [
  "http://www.example.org/a", "javascript:alert(1)", "data:text/html,x", "https://user:secret@example.org/a",
  "https://127.0.0.1/a", "https://localhost/a", "https://example.org:8443/a", "https://[::1]/a",
  "//example.org/a", "https://example.org/" + "a".repeat(1500), 42, null,
]) {
  const kept = link(bad);
  assert.ok(kept && kept.url === undefined, "lien refusé, article gardé : " + String(bad).slice(0, 40));
}
// Textes de tiers : balises retirées, caractères invisibles et inversions d'écriture neutralisés, longueur bornée
const dirty = newsSnapshot(scanAt(min, [item("<b>Titre</b>\u202Eétrange\u0007 \n fin", 2 * min, {
  summary: "<script>alert(1)</script>Résumé " + "x".repeat(400), source: "Agence\u200B <i>X</i>" + "y".repeat(80),
})]), t).news[0];
assert.equal(dirty.headline, "Titre étrange fin");
assert.ok(dirty.summary!.startsWith("alert(1) Résumé x") && dirty.summary!.length === 240 && !/[<>]/.test(dirty.summary!));
assert.ok(dirty.source!.startsWith("Agence X") && dirty.source!.length === 50);
assert.equal(newsSnapshot(scanAt(min, [item("Identique", 2 * min, { summary: " Identique " })]), t).news[0].summary, undefined);

// La photo rangée dans la fiche se relit telle quelle, et son état aussi ; les fiches d'avant restent lisibles
const frozen = newsSnapshot(before, t);
assert.deepEqual(storedNews({ ...frozen, verdict: "WATCH" }).map((n) => [n.headline, n.publishedAt]), [["Connue avant", t - 30 * min]]);
assert.equal(storedNewsStatus({ ...frozen }), "ok");
assert.equal(storedNewsStatus({ ...newsSnapshot(scanAt(min, [], false), t) }), "unavailable");
assert.equal(storedNewsStatus({ news: [{ headline: "Ancienne fiche v1", publishedAt: t }], observedAt: null }), "ok");
assert.equal(storedNewsStatus({ verdict: "WATCH", news: [], observedAt: "2026-07-08T13:59:00.000Z" }), "unknown");
assert.equal(storedNewsStatus(null), "unknown");
assert.equal(storedNewsStatus({ newsStatus: "inventé", news: [] }), "unknown");
assert.equal(typeof NEWS_STATUS_LABELS.replaced, "string");
// Le modèle ne reçoit ni lien ni niveau privé, et reçoit des heures lisibles
const sent = JSON.parse(JSON.parse(prepareReview({ ...d, level: 98765.43 }, dup.news).body!).input);
assert.deepEqual(Object.keys(sent.news[0]).sort(), ["headline", "publishedAt"]);
assert.ok(!JSON.stringify(sent).includes("example.org") && !JSON.stringify(sent).includes("98765.43"));
console.log("Opportunités · flux, cassures, confirmation, IA, groupes et actualités connues au signal vérifiés");
