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
    OPPORTUNITIES_AI_MODE: "experience", OPPORTUNITIES_OPENAI_KEY: "test", ALLOWED_EMAILS: "owner@example.invalid,other@example.invalid",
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
  const { extraSlots, observeTrade } = await import("../src/lib/opportunities/worker.ts");
  const { loadAlertRules, evaluateQuote } = await import("../src/lib/engine/alert-evaluator.ts");
  const { resolvePendingOutcomes } = await import("../src/lib/outcomes/repository.ts");
  const { saveIntradayBars } = await import("../src/lib/marketdata/intraday-store.ts");
  const { sseHub } = await import("../src/lib/engine/sse-hub.ts");
  const events = [];
  assert.equal(extraSlots([{ kind: "STK", symbol: "SPY" }], 2)[0].symbol, "QQQ");
  assert.equal(extraSlots([], 50).length, 20);
  for (const id of ["owner", "other"]) {
    await db.user.create({ data: {
      id, email: id + "@example.invalid", opportunityAlerts: id === "owner", opportunityTelegram: id === "owner",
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
    trade(time, "AMD", i < 25 ? 100 : 102);
    trade(time, "TSLA", i < 25 ? 100 : 102);
  }
  const q = trade(t, "NVDA", 103);
  evaluateQuote(q);
  evaluateQuote(trade(t, "NVDA", 103));
  await until(async () => await db.opportunity.count({ where: { analysisState: "DONE" } }) === 2);
  assert.equal(await db.alertEvent.count(), 2);
  assert.equal(await db.signalOutcome.count(), 2);
  assert.equal(await db.opportunity.count({ where: { userId: "owner" } }), 1);
  assert.equal(await db.opportunity.count({ where: { userId: "other" } }), 0);
  await until(() => events.length === 8);
  // Fiche commune et fiche privée nées de la même transaction : même requête, UN seul appel partagé, plus le témoin
  assert.equal(calls.length, 2);
  assert.equal(calls.filter(({body}) => body.input.includes("Fait déjà public")).length, 1);
  assert.equal(calls.filter(({body}) => JSON.parse(body.input).news.length === 0).length, 1);
  const saved = await db.opportunity.findFirst({ where: { userId: null } });
  assert.equal(saved.analysis.verdict, "WATCH");
  assert.equal(saved.analysis.withoutNews.verdict, "DISCARD");
  assert.equal(saved.analysis.newsUsed, 1);
  assert.deepEqual((await db.opportunityBudget.findMany({ orderBy: { month: "asc" } })).map((b) => [b.month, b.calls]), [["2026-07", 2], ["2026-07-08", 2]]);
  assert.equal((await db.opportunity.findFirst({ where: { userId: "owner" } })).analysis.verdict, "WATCH");
  assert.ok(calls.every(({ body }) => !/102\.426|owner|other/.test(body.input)));
  assert.equal(events.filter((id) => id === "other").length, 3);
  assert.equal(events.filter((id) => id === "owner").length, 5);
  assert.equal(checks.length, 2);
  trade(t + 60000, "NVDA", 104);
  checks.forEach((fn) => fn());
  await until(() => calls.length >= 3);
  assert.equal(calls[2].body.chat_id, "owner");
  assert.equal(await db.opportunity.count({ where: { held: true } }), 2);
  await db.opportunityBudget.updateMany({ data: { calls: 5000 } });
  // Un deuxième titre avec une horloge d'ouverture distincte du contrôle.
  trade(t + 60001, "AMD", 102);
  trade(t + 60002, "AMD", 103);
  // Filtre incomplet (pas de clôture d'AMD à 10:00) : plus d'avis demandé hors événement admissible.
  // La saturation des plafonds est éprouvée dans test/check-opportunities-advice-db.mjs.
  await until(async () => await db.opportunity.count({ where: { symbol: "AMD", analysisState: "SKIPPED" } }) === 1);
  assert.equal((await db.opportunity.findFirst({ where: { symbol: "AMD" } })).filterPassed, null);
  assert.equal(calls.length, 3);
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
  assert.equal(calls.length, 3);
  const bars = Array.from({ length: 12 }, (_, i) => ({
    t: t - 1000 + (i + 1) * 300000, o: 100, h: 102, l: 99, c: 101, v: 500,
  }));
  await saveIntradayBars("NVDA", "5m", bars, "fixture");
  const result = await resolvePendingOutcomes(t + 70 * 60000, { source: ["RADAR", "OPPORTUNITY"] });
  assert.equal(result.resolved, 2);
  const net = await db.signalOutcome.findMany({ where: { symbol: "NVDA" } });
  assert.ok(net.every((r) => Number(r.netReturnPct) === 0.9));
  console.log("OK · migrations, doublons, alerte privée, SSE, IA simulée, quota, +1 min, Telegram simulé, labo 15m/1h");
} finally {
  await db?.$disconnect();
  await test.end();
  await admin.query(`DROP DATABASE "${name}"`);
  await admin.end();
}
