// Exécution locale volontaire, hors CI. Crée une base éphémère au nom aléatoire.
// Opportunités : actualités connues au signal, figées dans la fiche — sans clé IA, puis avec un modèle simulé.
// node --conditions=react-server --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/check-opportunities-news-db.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parse } from "dotenv";
import pg from "pg";

const url = new URL(parse(readFileSync(process.env.TEST_ENV_FILE ?? ".env")).DATABASE_URL);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.port === "5433");
const name = "opp_news_" + randomBytes(10).toString("hex");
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
  for (const key of ["OPPORTUNITIES_OPENAI_KEY", "OPPORTUNITIES_AI_MODE", "RADAR_OPENAI_KEY", "FINNHUB_API_KEY"]) delete process.env[key];
  Object.assign(process.env, {
    DATABASE_URL: url.toString(), OPPORTUNITIES_ENABLED: "1", TELEGRAM_BOT_TOKEN: "test",
    ALLOWED_EMAILS: "owner@example.invalid", APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  });
  // Tout appel réseau est noté. Le modèle simulé répond « à surveiller » s'il reçoit des actualités, « écartée » sinon.
  const calls = [];
  globalThis.fetch = async (target, options) => {
    const body = JSON.parse(options.body);
    calls.push({ target: String(target), body });
    assert.equal(String(target), "https://api.openai.com/v1/responses", "appel réseau inattendu : " + target);
    const withNews = JSON.parse(body.input).news.length > 0;
    const text = JSON.stringify({ verdict: withNews ? "WATCH" : "DISCARD", reason: "Test", risk: "Risque" });
    return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }] });
  };

  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("../src/generated/prisma/client.ts");
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  globalThis.prisma = db;
  const { observeTrade } = await import("../src/lib/opportunities/worker.ts");
  const { VERSION } = await import("../src/lib/opportunities/detector.ts");
  const { storedNews, storedNewsStatus } = await import("../src/lib/opportunities/news.ts");
  const { loadAlertRules, evaluateQuote } = await import("../src/lib/engine/alert-evaluator.ts");
  assert.equal(VERSION, 3, "consigne : extraits (v2) puis données manquantes (v3) ; les fiches précédentes restent à part");

  await db.user.create({ data: { id: "owner", email: "owner@example.invalid", opportunityAlerts: true } });
  // Seuil PRIVÉ sur GOOGL, sans cassure publique
  await db.alertRule.create({ data: { userId: "owner", type: "PRICE_ABOVE", symbol: "GOOGL", threshold: "101.537", rearmMode: "MANUAL", notifyTelegram: false } });
  await loadAlertRules([]);

  let clock = 0;
  Date.now = () => clock;
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => (delay === 60000 && fn.name === "run" ? 0 : timer(fn, delay, ...args)); // contrôles à +1 min hors sujet ici
  async function until(fn, what) {
    for (let i = 0; i < 200; i++) {
      if (await fn()) return;
      await sleep(25);
    }
    assert.fail("Délai dépassé : " + what);
  }
  function trade(ts, symbol, last) {
    clock = ts;
    const q = { ts, symbol, last, source: "finnhub", delayed: false, websocket: true };
    observeTrade(q);
    return q;
  }
  // Mercredi 8 juil. 2026, plage d'ouverture 100 – 102 pour huit titres
  const T = Date.parse("2026-07-08T14:00:01Z");
  const LIVE = ["NVDA", "AMD", "AAPL", "MSFT", "TSLA", "AMZN", "META", "GOOGL"];
  for (let i = 0; i < 30; i++) {
    const time = T - (29 - i) * 60000 - 2000;
    trade(time, "SPY", 500);
    for (const symbol of LIVE) trade(time, symbol, i < 25 ? 100 : 102);
  }
  const id = (symbol) => `orb:${VERSION}:2026-07-08:${symbol}`;
  const scan = (symbol, observedAt, payload) => db.radarScan.upsert({
    where: { symbol }, create: { symbol, updated: new Date(observedAt), payload }, update: { updated: new Date(observedAt), payload },
  });
  // Cassure publique, puis attente de la fiche analysée (la photo des actualités y est rangée, avec ou sans IA)
  async function breakout(symbol, ts) {
    trade(ts, symbol, 103);
    await until(async () => (await db.opportunity.findUnique({ where: { id: id(symbol) } }))?.analysis != null, "fiche " + symbol);
    await sleep(60); // laisse passer un éventuel avis témoin
    return db.opportunity.findUnique({ where: { id: id(symbol) } });
  }
  const min = 60_000;

  // ── 1. SANS clé IA : la fiche garde ce qui était connu, sans aucun appel réseau
  await scan("NVDA", T - min, { newsOk: true, news: [
    { headline: "Contrat annoncé", time: T - 20 * min, source: "Agence", url: "https://presse.example.org/contrat", summary: "<p>Montant   non précisé</p>" },
    { headline: "  contrat ANNONCÉ ", time: T - 19 * min, url: "https://autre.example.org/b" },
    { headline: "Lien douteux", time: T - 5 * min, url: "javascript:alert(1)" },
    { headline: "Datée après le relevé", time: T - 30_000 },
  ] });
  let row = await breakout("NVDA", T);
  assert.deepEqual([row.analysisState, row.analyzedAt, row.analysis.model, row.analysis.newsUsed], ["OFF", null, null, 0]);
  assert.deepEqual([row.analysis.newsStatus, row.analysis.observedAt], ["ok", new Date(T - min).toISOString()]);
  assert.deepEqual(row.analysis.news, [
    { headline: "Contrat annoncé", publishedAt: T - 20 * min, url: "https://presse.example.org/contrat", source: "Agence", summary: "Montant non précisé" },
    { headline: "Lien douteux", publishedAt: T - 5 * min },
  ], "doublon écarté, lien invalide retiré, titre daté après le relevé écarté");
  assert.equal(calls.length, 0, "sans clé : aucun modèle, aucune requête");

  // ── 2. Nouvelle ANTIDATÉE vue après la détection : le relevé suivant la contient, la fiche ne change pas
  const frozen = JSON.stringify(row.analysis);
  await scan("NVDA", T + 2 * min, { newsOk: true, news: [
    { headline: "Révélation antidatée", time: T - 3 * 60 * min, url: "https://presse.example.org/antidate" },
    { headline: "Contrat annoncé", time: T - 20 * min },
  ] });
  await sleep(150);
  row = await db.opportunity.findUnique({ where: { id: id("NVDA") } });
  assert.equal(JSON.stringify(row.analysis), frozen, "la photo est prise une fois, à la détection");
  assert.ok(!storedNews(row.analysis).some((n) => n.headline.includes("antidatée")));

  // ── 3. Cache remplacé : au moment de l'analyse, le relevé lu est postérieur à la détection
  await scan("AMD", T + 500 + 1000, { newsOk: true, news: [{ headline: "Vue trop tard", time: T - 60 * min }] });
  row = await breakout("AMD", T + 500);
  assert.deepEqual([row.analysis.newsStatus, row.analysis.news, row.analysis.observedAt], ["replaced", [], null]);
  // ── 4. Source indisponible au dernier relevé, puis aucun relevé du tout
  await scan("AAPL", T + 1000 - min, { newsOk: false, news: [] });
  row = await breakout("AAPL", T + 1000);
  assert.deepEqual([row.analysis.newsStatus, row.analysis.news], ["unavailable", []]);
  row = await breakout("MSFT", T + 1500);
  assert.deepEqual([row.analysis.newsStatus, row.analysis.news], ["unavailable", []]);
  // ── 5. Données trop anciennes (relevé de plus de dix minutes), et relevé utilisable sans actualité
  await scan("TSLA", T + 2000 - 11 * min, { newsOk: true, news: [{ headline: "Relevé périmé", time: T - 30 * min }] });
  row = await breakout("TSLA", T + 2000);
  assert.deepEqual([row.analysis.newsStatus, row.analysis.news], ["stale", []]);
  await scan("AMZN", T + 2500 - min, { newsOk: true, news: [{ headline: "Vieille de sept heures", time: T - 7 * 60 * min }] });
  row = await breakout("AMZN", T + 2500);
  assert.deepEqual([row.analysis.newsStatus, row.analysis.news, row.analysis.observedAt], ["none", [], new Date(T + 2500 - min).toISOString()]);
  assert.equal(calls.length, 0, "toujours aucun appel réseau sans clé");
  assert.equal(await db.opportunityBudget.count(), 0, "aucun budget d'analyse entamé");
  assert.equal(await db.radarBudget.count(), 0, "budget du Radar intact");

  // ── 6. Événement PRIVÉ (alerte personnelle), avec une clé et l'expérience activée pour l'essai :
  //       la fiche privée reçoit la même photo, UN seul avis (pas de témoin), et son seuil ne part pas au modèle
  process.env.OPPORTUNITIES_OPENAI_KEY = "test";
  process.env.OPPORTUNITIES_AI_MODE = "experience";
  await scan("GOOGL", T + 2700 - min, { newsOk: true, news: [{ headline: "Annonce publique", time: T - 10 * min, summary: "Fait déjà public", source: "Test" }] });
  evaluateQuote(trade(T + 2700, "GOOGL", 102));
  await until(async () => (await db.opportunity.findFirst({ where: { userId: "owner" } }))?.analysisState === "DONE", "fiche privée");
  await sleep(100);
  const priv = await db.opportunity.findFirst({ where: { userId: "owner" } });
  assert.deepEqual([priv.analysis.newsStatus, priv.analysis.newsUsed, priv.analysis.verdict, "withoutNews" in priv.analysis], ["ok", 1, "WATCH", false]);
  assert.equal(calls.length, 1, "événement privé : jamais d'avis témoin");
  assert.ok(!/101[.,]537|owner/.test(JSON.stringify(calls[0].body)), "ni seuil privé ni identité dans la requête");
  assert.ok(!calls[0].body.input.includes("example.org"), "aucun lien transmis au modèle");
  assert.equal(await db.opportunity.count({ where: { userId: null, symbol: "GOOGL" } }), 0, "aucune fiche commune pour cette alerte");

  // ── 7. Cassure publique avec clé : sans activation, un seul avis ; l'expérience n'ajoute son témoin que si elle est activée
  process.env.OPPORTUNITIES_AI_MODE = "avis";
  await scan("META", T + 3000 - min, { newsOk: true, news: [{ headline: "Annonce publique", time: T - 10 * min }] });
  row = await breakout("META", T + 3000);
  assert.deepEqual([row.analysisState, row.analysis.newsUsed, "withoutNews" in row.analysis, calls.length], ["DONE", 1, false, 2]);
  assert.deepEqual((await db.opportunityBudget.findMany({ orderBy: { month: "asc" } })).map((b) => b.calls), [2, 2], "un appel réservé par avis, au mois et au jour");
  assert.equal(storedNewsStatus(row.analysis), "ok");
  console.log("OK · sans clé (aucun appel), nouvelle antidatée, doublon, lien invalide, cache remplacé, source indisponible, données trop anciennes, aucune actualité, événement privé, expérience désactivée par défaut");
} finally {
  await db?.$disconnect();
  await test.end();
  await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  await admin.end();
}
