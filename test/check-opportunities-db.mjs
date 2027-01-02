// Exécution locale volontaire, hors CI. Crée une base éphémère au nom aléatoire.
// node --conditions=react-server --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/check-opportunities-db.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parse } from "dotenv";
import pg from "pg";

const url = new URL(parse(readFileSync(process.env.TEST_ENV_FILE ?? ".env")).DATABASE_URL);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.port === "5433");
const name = "opp_test_" + randomBytes(10).toString("hex");
const admin = new pg.Client({ connectionString: url.toString() });
await admin.connect();
await admin.query(`CREATE DATABASE "${name}"`);
url.pathname = "/" + name;
const test = new pg.Client({ connectionString: url.toString() });
let db;
try {
  await test.connect();
  assert.equal((await test.query("select current_database() as name")).rows[0].name, name);
  for (const dir of readdirSync("prisma/migrations").filter((d) => /^\d/.test(d)).sort()) {
    await test.query(readFileSync(`prisma/migrations/${dir}/migration.sql`, "utf8"));
  }
  Object.assign(process.env, {
    DATABASE_URL: url.toString(), OPPORTUNITIES_ENABLED: "1",
    OPPORTUNITIES_AI_MODE: "compare", OPPORTUNITIES_AI_DAILY_LIMIT: "12", OPPORTUNITIES_AI_MONTHLY_LIMIT: "240", OPPORTUNITIES_OPENAI_KEY: "test", ALLOWED_EMAILS: "owner@example.invalid,other@example.invalid",
    TELEGRAM_BOT_TOKEN: "test", APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  });
  const calls = [];
  globalThis.fetch = async (target, options) => {
    calls.push({ target, body: JSON.parse(options.body) });
    if (target === "https://api.telegram.org/bottest/sendMessage") return Response.json({ ok: true });
    assert.equal(target, "https://api.openai.com/v1/responses");
    const withNews = JSON.parse(JSON.parse(options.body).input).news.length > 0;
    const text = JSON.stringify({ verdict: withNews ? "WATCH" : "DISCARD", reason: "Test", risk: "Risque" });
    return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }] });
  };
  // L'adaptateur possède son pool et le ferme avec $disconnect.
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("../src/generated/prisma/client.ts");
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  globalThis.prisma = db;
  const { seal } = await import("../src/lib/crypto/index.ts");
  const { extraSlots, observeTrade, recordPersonal } = await import("../src/lib/opportunities/worker.ts");
  const { loadAlertRules, evaluateQuote } = await import("../src/lib/engine/alert-evaluator.ts");
  const { resolvePendingOutcomes } = await import("../src/lib/outcomes/repository.ts");
  const { saveIntradayBars } = await import("../src/lib/marketdata/intraday-store.ts");
  const { sseHub } = await import("../src/lib/engine/sse-hub.ts");
  const events = [];
  assert.equal(extraSlots([{ kind: "STK", symbol: "SPY" }], 2)[0].symbol, "QQQ");
  assert.equal(extraSlots([], 50).length, 20);
  for (const id of ["owner", "other"]) {
    await db.user.create({ data: {
      id, email: id + "@example.invalid", opportunityAlerts: id === "owner", opportunityPersonalAi: id === "owner", opportunityTelegram: id === "owner",
      notificationChannels: { create: { type: "TELEGRAM", configEncrypted: seal(JSON.stringify({ chatId: id })) } },
      alertRules: { create: {
        type: "PRICE_ABOVE", symbol: "NVDA", threshold: "102.426", notifyTelegram: false, rearmMode: "MANUAL",
      } },
    } });
    sseHub.register(id, new Set(), (event) => { if (event === "opportunity") events.push(id); });
  }
  await loadAlertRules([]);
  const t = Date.parse("2026-07-08T14:00:01Z");
  await db.radarScan.create({ data: {
    symbol: "NVDA", updated: new Date(t - 1000),
    payload: { newsOk: true, news: [{ headline: "Annonce", time: t - 5000, summary: "Fait déjà public", source: "Test" }] },
  } });
  const checks = [];
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => {
    if (delay === 60000 && fn.name === "run") return checks.push(fn);
    return timer(fn, delay, ...args);
  };
  function trade(ts, symbol, last) {
    Date.now = () => ts;
    const q = { ts, symbol, last, source: "finnhub", delayed: false, websocket: true };
    observeTrade(q);
    return q;
  }
  async function until(fn) {
    for (let i = 0; i < 200; i++) {
      if (await fn()) return;
      await sleep(50);
    }
    assert.fail("Délai dépassé");
  }
  for (let i = 0; i < 30; i++) {
    const time = t - (29 - i) * 60000 - 2000;
    trade(time, "SPY", 500);
    trade(time, "NVDA", i < 25 ? 100 : 102);
    trade(time, "AMD", i < 26 ? 100 : 102);
    trade(time, "TSLA", i < 26 ? 100 : 102);
  }
  const { rememberHeadlines } = await import("../src/lib/radar/news-cache.ts");
  rememberHeadlines("NVDA", [{ headline: "Annonce", time: t - 5000, summary: "Fait déjà public", source: "Test" }], t - 1000);
  const q = trade(t, "NVDA", 103);
  rememberHeadlines("NVDA", [{ headline: "Titre antidaté", time: t - 5000 }], t + 1);
  await db.radarScan.update({ where: { symbol: "NVDA" }, data: { updated: new Date(t+1), payload: { newsOk: true, news: [] } } });
  evaluateQuote(q);
  evaluateQuote(trade(t, "NVDA", 103));
  await until(async () => await db.opportunity.count({ where: { analysisState: "DONE" } }) === 2);
  assert.equal(await db.alertEvent.count(), 2);
  assert.equal(await db.signalOutcome.count(), 2);
  assert.equal(await db.opportunity.count({ where: { userId: "owner" } }), 1);
  assert.equal(await db.opportunity.count({ where: { userId: "other" } }), 0);
  await until(() => events.length === 8);
  assert.equal(calls.length, 3);
  assert.equal(calls.filter(({body}) => body.input.includes("Fait déjà public")).length, 2);
  assert.equal(calls.filter(({body}) => JSON.parse(body.input).news.length === 0).length, 1);
  const saved = await db.opportunity.findFirst({ where: { userId: null } });
  assert.equal(saved.analysis.verdict, "WATCH");
  assert.equal(saved.analysis.withoutNews.verdict, "DISCARD");
  assert.equal(saved.analysis.newsUsed, 1);
  assert.equal((await db.opportunityBudget.findFirst()).calls, 3);
  assert.equal((await db.opportunityDailyBudget.findFirst()).calls, 3);
  assert.equal(saved.analysis.observedAt, new Date(t - 1000).toISOString());
  assert.equal(saved.analysis.news[0].headline, "Annonce");
  assert.ok(calls.every(({ body }) => !/102\.426|owner|other/.test(body.input)));
  assert.equal(events.filter((id) => id === "other").length, 3);
  assert.equal(events.filter((id) => id === "owner").length, 5);
  assert.equal(checks.length, 2);
  trade(t + 58000, "AMD", 102);
  trade(t + 58000, "TSLA", 102);
  trade(t + 58000, "SPY", 500);
  trade(t + 60000, "NVDA", 104);
  checks.forEach((fn) => fn());
  await until(() => calls.length >= 4);
  assert.equal(calls[3].body.chat_id, "owner");
  assert.equal(await db.opportunity.count({ where: { held: true } }), 2);
  await db.opportunityBudget.updateMany({ data: { calls: 5000 } });
  // Un deuxième titre avec une horloge d'ouverture distincte du contrôle.
  trade(t + 60001, "AMD", 102);
  trade(t + 60002, "AMD", 103);
  await until(async () => await db.opportunity.count({ where: { analysisState: "LIMIT" } }) === 1);
  assert.equal(calls.length, 4);
  delete process.env.OPPORTUNITIES_OPENAI_KEY;
  await db.radarScan.create({ data: {
    symbol: "TSLA", updated: new Date(t),
    payload: { newsOk: true, news: [{ headline: "Titre sans IA", time: t - 500 }] },
  } });
  trade(t + 60003, "TSLA", 102);
  trade(t + 60004, "TSLA", 103);
  await until(async () => {
    const row = await db.opportunity.findFirst({ where: { symbol: "TSLA", analysisState: "OFF" } });
    return row?.analysis?.news?.[0]?.headline === "Titre sans IA";
  });
  assert.equal(calls.length, 4);
  const bars = Array.from({ length: 12 }, (_, i) => ({
    t: t - 1000 + (i + 1) * 300000, o: 100, h: 102, l: 99, c: 101, v: 500,
  }));
  await saveIntradayBars("NVDA", "5m", bars, "fixture");
  // Les issues se mesurent sur des bougies définitives : 15 min après la fin de la bougie de sortie
  // À +70 min, seule l'issue à 15 min a sa bougie de sortie définitive ; celle à 1 h attend +85 min
  const early = await resolvePendingOutcomes(t + 70 * 60000, { source: ["RADAR", "OPPORTUNITY"] });
  assert.equal(early.resolved, 1);
  const result = await resolvePendingOutcomes(t + 85 * 60000, { source: ["RADAR", "OPPORTUNITY"] });
  assert.equal(result.resolved, 1);
  const net = await db.signalOutcome.findMany({ where: { symbol: "NVDA" } });
  assert.ok(net.every((r) => Number(r.netReturnPct) === 0.9));
  const { readComparison } = await import("../src/lib/opportunities/study-query.ts");
  const { study, groups } = await readComparison(new Date(t), t + 70 * 60000);
  assert.equal(groups[0].stats.n, 1);
  assert.equal(study.local.n, 1);
  assert.equal(study.local.eligible, 3);
  assert.equal(study.news.n, 1);
  assert.equal(study.news.mean, 0.9);
  assert.equal(study.excluded.limit, 1);
  assert.equal(study.excluded.off, 1);
  assert.equal(study.news.verdict, "Non concluant");
  const delayedReading = await readComparison(new Date(t + 100 * 86400000), t + 190 * 86400000);
  assert.equal(delayedReading.groups[0].stats, null);
  assert.equal(delayedReading.study.news.mean, 0.9);
  // Réservation par paire, simultanéité et annulation de la seconde écriture.
  const { reserveReviews } = await import("../src/lib/opportunities/budget.ts");
  const limits = { daily: 3, monthly: 4 };
  const date = Date.parse("2026-08-01T14:00:00Z");
  const attempts = await Promise.all(Array.from({ length: 5 }, () => reserveReviews(limits, 2, date)));
  assert.equal(attempts.filter(Boolean).length, 1);
  assert.equal((await db.opportunityBudget.findUnique({ where: { month: "2026-08" } })).calls, 2);
  assert.equal(await reserveReviews(limits, 1, date), true);
  assert.equal(await reserveReviews(limits, 1, date), false);
  assert.equal(await reserveReviews(limits, 1, date + 86400000), true);
  assert.equal(await reserveReviews(limits, 1, date + 86400000), false);
  assert.equal((await db.opportunityDailyBudget.findUnique({ where: { day: "2026-08-02" } })).calls, 1);
  assert.equal(await reserveReviews(limits, 2, Date.parse("2026-09-01T14:00:00Z")), true);

  const manual = { symbol: "AMD", direction: 1, price: 103, level: 102.426, filterPassed: true,
    tickAt: date, detectedAt: date, context: { benchmark: "SPY", movePct: 1, typicalPct: 0.1, benchmarkPct: 0 } };
  Date.now = () => date;
  process.env.OPPORTUNITIES_OPENAI_KEY = "test";
  await db.user.update({where:{ id:"owner" },data:{ opportunityPersonalAi:false }});
  await recordPersonal("owner", "sans-accord", manual);
  assert.equal((await db.opportunity.findUnique({where:{id:"price:sans-accord"}})).analysisState, "OFF");
  assert.equal(calls.length, 4);
  await db.user.update({where:{ id:"owner" },data:{ opportunityPersonalAi:true }});
  const day = () => db.opportunityDailyBudget.findUnique({ where: { day: "2026-08-01" } });
  let failures = 0;
  globalThis.fetch = async () => { failures++; throw new Error("fournisseur simulé"); };
  await Promise.all([recordPersonal("owner","panne",manual),recordPersonal("owner","panne",manual)]);
  assert.equal((await db.opportunity.findUnique({where:{id:"price:panne"}})).analysisState, "ERROR");
  assert.equal(failures, 1);
  assert.equal((await day()).calls, 4);
  globalThis.fetch = async () => {
    Date.now = () => date + 8000;
    return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",
      text:JSON.stringify({verdict:"WATCH",reason:"Fictif",risk:"Fictif"})}]}]});
  };
  await recordPersonal("owner","tardif",manual);
  const late = await db.opportunity.findUnique({where:{id:"price:tardif"}});
  assert.equal(late.analysisState, "LATE");
  assert.equal(late.analyzedAt, null);
  assert.equal(late.analysis.verdict, undefined);
  assert.equal((await day()).calls, 5);
  assert.equal(await db.signalOutcome.count({where:{signalId:{startsWith:"price:"}}}), 0);
  // Chronomètre réel dans le processus. Garder l'IA en attente jusqu'au départ
  // de l'alerte et mesurer le délai, sans joindre aucun service extérieur.
  await db.alertRule.create({ data: {
    userId: "owner", symbol: "QQQ", type: "PRICE_ABOVE", threshold: "408.12345",
    notifyTelegram: true, notifyDiscord: false, rearmMode: "MANUAL",
  } });
  await loadAlertRules([]);
  const tt = Date.parse("2026-09-02T14:00:00Z");
  const hold = Promise.withResolvers();
  let sent = null, answer = null, requests = 0, messages = 0;
  globalThis.fetch = async (target, options) => {
    if (target === "https://api.telegram.org/bottest/sendMessage") {
      sent = performance.now() - start;
      messages++;
      return Response.json({ ok: true });
    }
    assert.equal(target, "https://api.openai.com/v1/responses");
    assert.ok(!/408\.12345|owner/.test(options.body));
    requests++;
    await hold.promise;
    await sleep(200);
    answer = performance.now() - start;
    Date.now = () => tt + Math.round(answer);
    const text = JSON.stringify({ verdict: "WAIT", reason: "Données manquantes", risk: "Repli" });
    return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }] });
  };
  const start = performance.now();
  const last = trade(tt, "QQQ", 410);
  evaluateQuote(last);
  evaluateQuote(last);
  await until(() => sent !== null && requests > 0);
  const event = () => db.opportunity.findFirst({ where: { userId: "owner", symbol: "QQQ" } });
  assert.equal((await event()).analysisState, "PENDING");
  hold.resolve();
  await until(async () => (await event())?.analysisState === "DONE");
  assert.equal((await event()).analyzedAt.getTime() - tt, Math.round(answer));
  assert.equal(messages, 1);
  assert.equal(requests, 1);
  assert.ok(sent < answer);
  assert.equal((await readComparison(new Date(t), tt + 10000)).study.local.eligible, 3);
  console.log(`Essai privé · 2 passages, 1 envoi Telegram simulé à +${sent.toFixed(1)} ms, 1 avis simulé à +${answer.toFixed(1)} ms, 1 doublon évité`);
  console.log("OK · migrations, doublons, alerte privée, SSE, IA simulée, quota, +1 min, Telegram simulé, labo 15m/1h");
} finally {
  await db?.$disconnect();
  await test.end();
  await admin.query(`DROP DATABASE "${name}"`);
  await admin.end();
}
