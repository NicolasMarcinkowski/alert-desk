// Escalier intraday de bout en bout sur une base éphémère : une séance simulée
// (ouverture, formation, franchissement, contrôles), le contrat coté par une
// chaîne factice, le message Discord créé puis réécrit, l'inscription au labo.
// Exécution locale volontaire, hors CI :
// TEST_ENV_FILE=<fichier avec DATABASE_URL locale> node --conditions=react-server \
//   --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/check-stairs-db.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "dotenv";
import pg from "pg";

const url = new URL(parse(readFileSync(process.env.TEST_ENV_FILE ?? ".env")).DATABASE_URL);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname), "base locale seulement");
const name = "stairs_test_" + randomBytes(10).toString("hex");
const admin = new pg.Client({ connectionString: url.toString() });
await admin.connect();
await admin.query(`CREATE DATABASE "${name}"`);
url.pathname = "/" + name;
const test = new pg.Client({ connectionString: url.toString() });
let db;

// Horloge de l'essai : mardi 29 déc. 2026, heure de New York
const at = (hms) => Date.parse(`2026-12-29T${hms}-05:00`);
let now = at("09:29:00");
const realNow = Date.now;
Date.now = () => now;

// Marché et Discord factices
const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789";
const epoch = (day) => Date.parse(`${day}T00:00:00Z`) / 1000;
const EXPIRATIONS = ["2026-12-29", "2026-12-30", "2027-01-04"].map(epoch);
const market = { spot: 100, call101: [1.8, 1.85] };
const discord = [];
globalThis.fetch = async (target, options = {}) => {
  const u = new URL(String(target));
  if (u.hostname === "discord.com") {
    const text = JSON.parse(options.body).content;
    if (options.method === "PATCH") {
      discord.push({ kind: "edit", id: u.pathname.split("/").pop(), text });
      return Response.json({ id: u.pathname.split("/").pop() });
    }
    assert.equal(u.searchParams.get("wait"), "true");
    discord.push({ kind: "post", id: `m${discord.length + 1}`, text });
    return Response.json({ id: discord.at(-1).id });
  }
  if (u.hostname === "fc.yahoo.com") return new Response("", { headers: { "set-cookie": "A1=essai; Path=/" } });
  if (u.pathname.endsWith("/getcrumb")) return new Response("crumbessai");
  if (u.pathname.startsWith("/v7/finance/options/")) {
    const exp = Number(u.searchParams.get("date")) || EXPIRATIONS[0];
    const legs = (right) => [99, 100, 101, 102].map((strike) => {
      const [bid, ask] = right === "C" && strike === 101 ? market.call101 : [0.5, 0.55];
      return { contractSymbol: `QQQ${exp}${right}${strike}`, strike, bid, ask, contractSize: "REGULAR", currency: "USD", impliedVolatility: 0.2, openInterest: 100, volume: 10 };
    });
    return Response.json({ optionChain: { result: [{ expirationDates: EXPIRATIONS, quote: { regularMarketPrice: market.spot, regularMarketTime: now / 1000 }, options: [{ expirationDate: exp, calls: legs("C"), puts: legs("P") }] }] } });
  }
  return new Response("", { status: 500 });
};

try {
  await test.connect();
  for (const dir of readdirSync("prisma/migrations").filter((d) => /^\d/.test(d)).sort()) {
    await test.query(readFileSync(`prisma/migrations/${dir}/migration.sql`, "utf8"));
  }
  Object.assign(process.env, {
    DATABASE_URL: url.toString(), STAIRS_ENABLED: "1", ALLOWED_EMAILS: "owner@example.test",
    APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  });
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("../src/generated/prisma/client.ts");
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  globalThis.prisma = db;
  const { seal } = await import("../src/lib/crypto/index.ts");
  const { setBars } = await import("../src/lib/marketdata/bar-cache.ts");
  const { observeStair, stairsSettled } = await import("../src/lib/stairs/worker.ts");

  await db.user.create({ data: { id: "owner", email: "owner@example.test", opportunityDiscord: true } });
  await db.notificationChannel.create({ data: { userId: "owner", type: "DISCORD", enabled: true, configEncrypted: seal(JSON.stringify({ webhookUrl: WEBHOOK })) } });
  // Veille : plus haut 105, plus bas 95 — hors de portée, pour ne tester que l'ouverture
  setBars("QQQ", [{ t: Date.parse("2026-12-28T14:30:00Z"), o: 100, h: 105, l: 95, c: 100, v: 1 }]);

  const tick = async (hms, price, symbol = "QQQ") => {
    now = at(hms);
    market.spot = price;
    observeStair({ symbol, last: price, ts: now, delayed: false, websocket: true, source: "finnhub" });
    await stairsSettled();
  };
  const row = () => db.stairEvent.findFirst({ where: { symbol: "QQQ", kind: "OPENING", direction: 1 } });

  // ── Ouverture : fourchette 100–101, une transaction par minute ──
  for (let m = 0; m < 30; m++) {
    await tick(`09:${String(30 + m).padStart(2, "0")}:00`, Math.floor(m / 5) % 2 === 0 ? 101 : 100);
  }
  await tick("10:00:00", 100.2);
  await tick("10:01:00", 100.5);
  assert.equal(await db.stairEvent.count(), 0, "rien avant l'approche du niveau");
  assert.equal(discord.length, 0);

  // ── En formation ──
  await tick("10:02:00", 100.7);
  let r = await row();
  assert.equal(r.stage, "FORMING");
  assert.deepEqual([r.contract.right, r.contract.strike, r.contract.expiry, r.contract.ask], ["CALL", 102, "2026-12-30", 0.55], "contrat de la règle : échéance du lendemain, un rang hors de la monnaie");
  assert.equal(discord.length, 1);
  assert.equal(discord[0].kind, "post");
  assert.match(discord[0].text, /^EN FORMATION · QQQ 12\/30 102C @ 0\.55 \(~15 min\) · à l'essai\nQQQ approche du plus haut de l'ouverture \(101,00\), cours 100,70/);
  // Le titre a été à la monnaie de 101 à la formation : la suite garde le MÊME contrat
  await tick("10:03:00", 100.9);
  assert.equal(discord.length, 1, "pas de second message pendant l'approche");

  // ── Déclenché : même message, réécrit ──
  await tick("10:03:58", 100.95);
  market.call101 = [1.9, 1.95];
  await tick("10:04:00", 101.05);
  r = await row();
  assert.equal(r.stage, "TRIGGERED");
  assert.equal(Number(r.triggerPrice), 101.05);
  assert.equal(r.contract.strike, 102, "le contrat annoncé ne change pas au franchissement");
  assert.deepEqual(discord.map((d) => d.kind), ["post", "edit"]);
  assert.equal(discord[1].id, "m1");
  assert.match(discord[1].text, /^DÉCLENCHÉ · QQQ 12\/30 102C @ 0\.55 \(~15 min\) · à l'essai\nQQQ casse le plus haut de l'ouverture \(101,00\) à 101,05\n/);
  assert.match(discord[1].text, /invalide si QQQ repasse sous 101,00$/);
  const outcomes = await db.signalOutcome.findMany({ where: { signalId: r.id } });
  assert.deepEqual([...new Set(outcomes.map((o) => `${o.source}/${o.strategyKey}/${o.origin}`))], ["OPPORTUNITY/escalier_ouverture/LIVE"]);
  assert.deepEqual(outcomes.map((o) => o.horizon).sort(), ["15m", "1h"]);

  // ── Suivi : tient à +10 min, échoue à +20 ──
  await tick("10:14:00", 101.4);
  await tick("10:24:30", 100.8);
  r = await row();
  assert.deepEqual([r.stage, r.held, r.checks.map((c) => [c.rank, c.held, c.price])], ["FAILED", false, [[1, true, 101.4], [2, false, 100.8]]]);
  assert.deepEqual(discord.map((d) => d.kind), ["post", "edit", "edit", "edit"]);
  const last = discord.at(-1).text.split("\n");
  assert.match(last[0], /^ÉCHOUÉ · /);
  // Option relevée 0,50 côté acheteur pour 0,55 payé : ×0,91
  assert.equal(last.at(-2), "+10 min : tient (101,40) · option 0.50, soit ×0,91");
  assert.equal(last.at(-1), "+20 min : échoué (100,80) · option 0.50, soit ×0,91");
  assert.equal(r.contract.quotes.length, 4, "une prime relevée à chaque marche");
  assert.deepEqual(Object.keys(r.messages), ["owner"]);

  // ── Titre hors de la liste suivie : ignoré ──
  await tick("10:30:00", 50, "XOM");
  assert.equal(await db.stairEvent.count({ where: { symbol: "XOM" } }), 0);

  console.log(`OK · ${discord.length} appels Discord (1 création, ${discord.length - 1} mises à jour) · formation, franchissement, suivi, contrat conservé, labo`);
} finally {
  Date.now = realNow;
  await db?.$disconnect();
  await test.end();
  // STAIRS_TEST_KEEP=1 : garder la base pour regarder l'écran sur ces données
  if (process.env.STAIRS_TEST_KEEP === "1") console.log(`base conservée : ${name}`);
  else await admin.query(`DROP DATABASE "${name}"`);
  await admin.end();
}
