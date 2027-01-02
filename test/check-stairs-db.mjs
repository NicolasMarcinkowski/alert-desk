// Escalier intraday de bout en bout sur une base éphémère : une séance simulée
// (ouverture, formation, franchissement, constat, échec avant le contrôle), le
// contrat coté par une chaîne factice, le message Discord créé puis réécrit —
// l'état d'abord, la prime ensuite —, ses reprises (429, message disparu,
// annonce non remise, panne), une écriture perdue réparée, la reprise après
// redémarrage, le silence du radar par titre et par abonné, l'inscription au labo.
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
let DAY = "2026-12-29";
const at = (hms) => Date.parse(`${DAY}T${hms}-05:00`);
let now = at("09:29:00");
const realNow = Date.now;
Date.now = () => now;

// ── Marché et Discord factices ──
const HOOKS = { owner: "111111111111111111", radar: "222222222222222222", tg: "333333333333333333" };
const webhook = (user) => `https://discord.com/api/webhooks/${HOOKS[user]}/abcdefghijklmnopqrstuvwxyz0123456789`;
const userOf = (id) => Object.keys(HOOKS).find((u) => HOOKS[u] === id);
const epoch = (day) => Date.parse(`${day}T00:00:00Z`) / 1000;
const EXPIRATIONS = ["2026-12-29", "2026-12-30", "2027-01-04"].map(epoch);
const market = { spot: 100, call102: [0.5, 0.55] };
/** Appels Discord reçus, et réponses d'erreur à servir aux prochains appels d'un abonné */
const discord = [];
const failures = [];
const calls = { chain: 0 };
globalThis.fetch = async (target, options = {}) => {
  const u = new URL(String(target));
  if (u.hostname === "discord.com") {
    const [, , , hook, , , messageId] = u.pathname.split("/");
    const user = userOf(hook);
    const method = options.method === "PATCH" ? "PATCH" : "POST";
    const text = JSON.parse(options.body).content;
    const failure = failures.findIndex((f) => f.user === user && f.method === method);
    if (failure >= 0) {
      const { status } = failures.splice(failure, 1)[0];
      discord.push({ user, kind: `${method} ${status}`, text });
      return status === 429
        ? Response.json({ retry_after: 0.05 }, { status })
        : new Response("refus", { status });
    }
    if (method === "PATCH") {
      discord.push({ user, kind: "edit", id: messageId, text });
      return Response.json({ id: messageId });
    }
    assert.equal(u.searchParams.get("wait"), "true");
    const id = `${user}-${discord.filter((d) => d.user === user && d.kind === "post").length + 1}`;
    discord.push({ user, kind: "post", id, text });
    return Response.json({ id });
  }
  if (u.hostname === "fc.yahoo.com") return new Response("", { headers: { "set-cookie": "A1=essai; Path=/" } });
  if (u.pathname.endsWith("/getcrumb")) return new Response("crumbessai");
  if (u.pathname.startsWith("/v7/finance/options/")) {
    calls.chain++;
    const exp = Number(u.searchParams.get("date")) || EXPIRATIONS[0];
    const legs = (right) => [99, 100, 101, 102].map((strike) => {
      const [bid, ask] = right === "C" && strike === 102 ? market.call102 : [0.5, 0.55];
      return { contractSymbol: `QQQ${exp}${right}${strike}`, strike, bid, ask, contractSize: "REGULAR", currency: "USD", impliedVolatility: 0.2, openInterest: 100, volume: 10 };
    });
    return Response.json({ optionChain: { result: [{ expirationDates: EXPIRATIONS, quote: { regularMarketPrice: market.spot, regularMarketTime: now / 1000 }, options: [{ expirationDate: exp, calls: legs("C"), puts: legs("P") }] }] } });
  }
  if (u.pathname.startsWith("/v8/finance/chart/")) {
    // Bougies journalières : la veille (28 déc.) entre 95 et 105 — hors de portée —, et la bougie du jour en cours
    const days = ["2026-12-24", "2026-12-28", "2026-12-29"];
    return Response.json({ chart: { result: [{ timestamp: days.map((d) => Date.parse(`${d}T14:30:00Z`) / 1000), indicators: { quote: [{ open: [100, 100, 100], high: [103, 105, 101], low: [97, 95, 100], close: [100, 100, 100], volume: [1, 1, 1] }] } }] } });
  }
  return new Response("", { status: 500 });
};
const of = (user) => discord.filter((d) => d.user === user);
const kinds = (user) => of(user).map((d) => d.kind);

try {
  await test.connect();
  for (const dir of readdirSync("prisma/migrations").filter((d) => /^\d/.test(d)).sort()) {
    await test.query(readFileSync(`prisma/migrations/${dir}/migration.sql`, "utf8"));
  }
  Object.assign(process.env, {
    DATABASE_URL: url.toString(), STAIRS_ENABLED: "1",
    ALLOWED_EMAILS: "owner@example.test,radar@example.test,tg@example.test",
    APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  });
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("../src/generated/prisma/client.ts");
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  globalThis.prisma = db;
  const { seal } = await import("../src/lib/crypto/index.ts");
  const { observeStair, stairAudience, stairsSettled, stairsTick } = await import("../src/lib/stairs/worker.ts");

  // Trois comptes : abonné aux Opportunités sur Discord, abonné au radar sur Discord, abonné au radar sur Telegram seul
  for (const user of Object.keys(HOOKS)) {
    await db.user.create({ data: { id: user, email: `${user}@example.test`, opportunityDiscord: user === "owner" } });
    await db.notificationChannel.create({ data: { userId: user, type: "DISCORD", enabled: true, configEncrypted: seal(JSON.stringify({ webhookUrl: webhook(user) })) } });
  }
  await db.radarSubscription.create({ data: { userId: "radar", telegram: false, discord: true } });
  await db.radarSubscription.create({ data: { userId: "tg", telegram: true, discord: false } });

  const tick = async (hms, price, symbol = "QQQ") => {
    now = at(hms);
    market.spot = price;
    observeStair({ symbol, last: price, ts: now, delayed: false, websocket: true, source: "finnhub" });
    await stairsSettled();
  };
  const row = (direction) => db.stairEvent.findFirst({ where: { symbol: "QQQ", kind: "OPENING", direction } });

  // ── Avant l'ouverture : reprise (rien à reprendre) et lecture de la veille ──
  await tick("09:29:00", 100);
  assert.deepEqual([...(await stairAudience("QQQ", now))], [], "avant le premier cours de séance, rien n'est armé : le radar garde la parole");
  await tick("09:30:00", 101);
  assert.deepEqual([...(await stairAudience("QQQ", now))], [], "extrêmes de la veille armés mais loin du cours : le radar garde la parole");

  // ── Ouverture : fourchette 100–101, une transaction par minute ──
  for (let m = 0; m < 30; m++) {
    await tick(`09:${String(30 + m).padStart(2, "0")}:00`, Math.floor(m / 5) % 2 === 0 ? 101 : 100);
  }
  await tick("10:00:00", 100.2);
  await tick("10:01:00", 100.5);
  assert.equal(await db.stairEvent.count(), 0, "rien avant l'approche du niveau");
  assert.equal(discord.length, 0);

  // ── En formation : un message par abonné, avec le contrat ──
  await tick("10:02:00", 100.7);
  let r = await row(1);
  assert.equal(r.stage, "FORMING");
  assert.deepEqual([r.contract.right, r.contract.strike, r.contract.expiry, r.contract.ask], ["CALL", 102, "2026-12-30", 0.55], "contrat de la règle : échéance du lendemain, un rang hors de la monnaie");
  assert.deepEqual([kinds("owner"), kinds("radar"), kinds("tg")], [["post"], ["post"], []], "abonnés Discord des Opportunités et du radar servis, pas l'abonné Telegram");
  assert.match(of("owner")[0].text, /^EN FORMATION · QQQ · Option CALL[^\n]*\nPrix d’exercice 102,00 \$ · Échéance 30\/12\/2026\nPrime vendeur 0,55 \$ · 55,00 \$ pour 100 actions hors frais \(~15 min\)\nQQQ approche du plus haut de l'ouverture \(101,00\), cours 100,70/);
  await tick("10:03:00", 100.9);
  assert.equal(of("owner").length, 1, "pas de second message pendant l'approche");

  // ── Qui se tait ailleurs : par titre, pour les abonnés que l'escalier sert, tant qu'il reçoit des cours ──
  assert.deepEqual([...(await stairAudience("QQQ", now))].sort(), ["owner", "radar"]);
  assert.deepEqual([...(await stairAudience("NVDA", now))], [], "titre sans escalier armé : le radar et les Opportunités parlent");
  assert.deepEqual([...(await stairAudience("XOM", now))], [], "titre hors de la liste de l'escalier : idem");
  assert.deepEqual([...(await stairAudience("QQQ", now + 6 * 60_000))], [], "plus de cours depuis 6 minutes : ils reprennent la parole");

  // ── Déclenché : l'état part tout de suite, la prime du moment suit ──
  await tick("10:03:58", 100.95);
  market.call102 = [0.6, 0.65];
  const chainCalls = calls.chain;
  await tick("10:04:00", 101.05);
  r = await row(1);
  assert.equal(r.stage, "TRIGGERED");
  assert.equal(Number(r.triggerPrice), 101.05);
  assert.equal(r.contract.strike, 102, "le contrat annoncé ne change pas au franchissement");
  assert.equal(calls.chain - chainCalls, 1, "contrat déjà choisi : une seule lecture de chaîne");
  assert.deepEqual(kinds("owner"), ["post", "edit", "edit"]);
  assert.ok(of("owner").every((d) => d.id === "owner-1"), "un seul message, réécrit");
  assert.match(of("owner")[1].text, /^DÉCLENCHÉ · QQQ · Option CALL[^\n]*\nPrix d’exercice 102,00 \$ · Échéance 30\/12\/2026\nPrime vendeur 0,55 \$ · 55,00 \$ pour 100 actions hors frais /, "premier envoi : l'état, avec la prime déjà connue");
  assert.match(of("owner")[2].text, /^DÉCLENCHÉ · QQQ · Option CALL[^\n]*\nPrix d’exercice 102,00 \$ · Échéance 30\/12\/2026\nPrime vendeur 0,65 \$ · 65,00 \$ pour 100 actions hors frais \(~15 min\)\nQQQ casse le plus haut de l'ouverture \(101,00\) à 101,05\n/, "second envoi : la prime du moment");
  assert.match(of("owner")[2].text, /Scénario invalidé si QQQ clôture une minute sous 101,00 \$/);
  const outcomes = await db.signalOutcome.findMany({ where: { signalId: r.id } });
  assert.deepEqual([...new Set(outcomes.map((o) => `${o.source}/${o.strategyKey}/${o.origin}`))], ["OPPORTUNITY/escalier_ouverture/LIVE"]);
  assert.deepEqual(outcomes.map((o) => o.horizon).sort(), ["15m", "1h"]);

  // ── Tient à +10 min, puis une minute finit sous le niveau : échec sans attendre +20 ──
  await tick("10:14:00", 101.4);
  market.call102 = [0.4, 0.45];
  await tick("10:16:30", 100.8);
  assert.equal((await row(1)).stage, "HELD", "sous le niveau en cours de minute : pas encore un échec");
  await tick("10:17:02", 100.85);
  r = await row(1);
  assert.deepEqual([r.stage, r.held, r.checks.map((c) => [c.rank, c.held, c.price, c.afterMinutes])], ["FAILED", false, [[1, true, 101.4, 10], [2, false, 100.8, 13]]]);
  assert.deepEqual(kinds("owner"), ["post", "edit", "edit", "edit", "edit", "edit", "edit"]);
  let last = of("owner").at(-1).text.split("\n");
  assert.match(last[0], /^ÉCHOUÉ · /);
  // Primes relevées côté acheteur pour 0,65 payé : 0,60 puis 0,40
  assert.equal(last.at(-2), "+10 min : tient (101,40) · Prime acheteur 0,60 $ (cotée avec ~15 min de retard, hors frais)");
  assert.equal(last.at(-1), "+13 min : échoué, une minute a fini sous le niveau (100,80) · Prime acheteur 0,40 $ (cotée avec ~15 min de retard, hors frais)");
  assert.equal(r.contract.quotes.length, 4, "une prime relevée à chaque marche");
  assert.deepEqual(Object.keys(r.messages).sort(), ["owner", "radar"]);
  await tick("10:18:00", 101.6);
  assert.equal(of("owner").length, 7, "verdict rendu : plus rien sur cet escalier");

  // ── Second escalier, par le bas, avec un Discord capricieux ──
  const before = of("owner").length;
  await tick("10:20:58", 100.05);
  failures.push({ user: "owner", method: "POST", status: 429 });
  await tick("10:21:00", 99.9);
  assert.deepEqual(kinds("owner").slice(before), ["POST 429", "post"], "429 à la création : attente demandée, puis envoi");
  assert.match(of("owner").at(-1).text, /^DÉCLENCHÉ · QQQ · Option PUT[^\n]*\nPrix d’exercice 99,00 \$ · Échéance 30\/12\/2026\nPrime vendeur 0,55 \$ · 55,00 \$ pour 100 actions hors frais /);
  const first = (await row(-1)).messages.owner;

  // L'écriture du franchissement est perdue (comme après une coupure de la base) : la suite la répare
  await test.query(`UPDATE app.stair_events SET stage = 'FORMING', triggered_at = NULL, trigger_price = NULL WHERE symbol = 'QQQ' AND direction = -1`);
  // Message disparu, puis panne à l'envoi du remplaçant : l'annonce reste due et repart
  failures.push({ user: "owner", method: "PATCH", status: 404 }, { user: "owner", method: "POST", status: 500 });
  const before31 = of("owner").length;
  await tick("10:31:00", 99.5);
  r = await row(-1);
  assert.deepEqual([r.stage, r.triggeredAt.getTime(), Number(r.triggerPrice), r.checks.length], ["HELD", at("10:21:00"), 99.9, 1], "franchissement réécrit avec son constat");
  assert.deepEqual(kinds("owner").slice(before31), ["PATCH 404", "POST 500", "post"], "message disparu, envoi du remplaçant en panne, puis remis");
  assert.notEqual(r.messages.owner, first, "le nouveau message est gardé pour la suite");
  assert.match(of("owner").at(-1).text, /^TIENT · [\s\S]*\+10 min : tient \(99,50\) · Prime acheteur 0,50 \$ \(cotée avec ~15 min de retard, hors frais\)$/);
  assert.equal(of("owner").at(-1).id, r.messages.owner);

  // Panne de Discord pendant tout le dernier constat : repris au passage d'horloge suivant
  for (let i = 0; i < 6; i++) failures.push({ user: "owner", method: "PATCH", status: 500 });
  await tick("10:41:00", 99.4);
  r = await row(-1);
  assert.deepEqual([r.stage, r.held], ["HELD", true]);
  assert.equal(failures.length, 0, "trois essais pour chacun des deux envois");
  assert.equal(of("owner").at(-1).kind, "PATCH 500");
  stairsTick(now);
  await stairsSettled();
  last = of("owner").at(-1);
  assert.deepEqual([last.kind, last.id], ["edit", r.messages.owner]);
  assert.match(last.text, /^TIENT · [\s\S]*\+20 min : tient \(99,40\) · Prime acheteur 0,50 \$ \(cotée avec ~15 min de retard, hors frais\)$/);
  const settled = discord.length;
  stairsTick(now);
  await stairsSettled();
  assert.equal(discord.length, settled, "envoi rattrapé : plus de reprise");
  assert.equal(of("radar").filter((d) => d.kind === "post").length, 2, "l'autre abonné n'a rien vu de ces pannes");

  // ── Redémarrage en séance : ce qui était en cours est clos « sans suite », jamais repris ──
  await db.stairEvent.create({ data: { id: "esc:1:2026-12-29:NVDA:OPENING:H", version: 1, day: "2026-12-29", symbol: "NVDA", kind: "OPENING", direction: 1, level: "50", stage: "TRIGGERED", triggeredAt: new Date(at("10:40:00")), triggerPrice: "50.1", messages: { owner: "ancien" } } });
  delete globalThis.__alertDeskStairs;
  delete globalThis.__alertDeskStairsStatus;
  await tick("10:45:00", 99.4);
  const nvda = await db.stairEvent.findUnique({ where: { id: "esc:1:2026-12-29:NVDA:OPENING:H" } });
  assert.deepEqual([nvda.stage, nvda.closedReason, nvda.held], ["CLOSED", "interrupted", null]);
  last = of("owner").at(-1);
  assert.deepEqual([last.kind, last.id], ["edit", "ancien"]);
  assert.match(last.text, /^SANS SUITE · NVDA · Titre seul · à l’essai · Aucun contrat coté\n[\s\S]*Suivi interrompu : l'app a redémarré, la suite n'a pas été observée\.$/);
  assert.equal(await db.stairEvent.count({ where: { stage: { in: ["FORMING", "TRIGGERED"] } } }), 0, "aucun escalier laissé en cours");

  // ── Titre hors de la liste suivie : ignoré ──
  await tick("10:50:00", 50, "XOM");
  assert.equal(await db.stairEvent.count({ where: { symbol: "XOM" } }), 0);

  // ── Lendemain : un même mouvement passe le plus haut de l'ouverture (100) puis celui de la veille (101) ──
  // L'abonné principal détient un plan PUT sur SPY : son message le dit, en sens contraire.
  await db.tradePlan.create({ data: { userId: "owner", origin: "MANUAL", symbol: "SPY", strike: "98", expiry: new Date("2027-01-16"), putCall: "PUT", occSymbol: "SPY   270116P00098000", quantity: "1", entryPremium: "1.2" } });
  delete globalThis.__alertDeskStairs;
  DAY = "2026-12-30";
  const spyPosts = (user) => of(user).filter((d) => d.kind === "post" && /^\S+ · SPY · Option CALL/.test(d.text));
  await tick("09:29:00", 99.8, "SPY");
  for (let m = 0; m < 30; m++) {
    await tick(`09:${String(30 + m).padStart(2, "0")}:00`, Math.floor(m / 5) % 2 === 0 ? 99.5 : 100, "SPY");
  }
  const ramp = [
    ["10:00:00", 99.7], ["10:01:00", 99.75], ["10:02:00", 99.8], ["10:03:00", 99.85], ["10:04:00", 99.9],
    ["10:04:58", 99.95], ["10:05:00", 100.05],
    ["10:06:00", 100.2], ["10:07:00", 100.35], ["10:08:00", 100.5], ["10:09:00", 100.65], ["10:10:00", 100.8],
    ["10:11:00", 100.9], ["10:11:58", 100.98], ["10:12:00", 101.05],
  ];
  for (const [hms, price] of ramp) await tick(hms, price, "SPY");
  const spy = await db.stairEvent.findMany({ where: { symbol: "SPY", direction: 1 }, orderBy: { kind: "asc" } });
  assert.deepEqual(spy.map((e) => [e.kind, e.direction, e.stage]), [["OPENING", 1, "TRIGGERED"], ["PREVIOUS_DAY", 1, "TRIGGERED"]], "les deux escaliers sont suivis et mesurés");
  assert.deepEqual(Object.keys(spy[0].messages).sort(), ["owner", "radar"]);
  assert.deepEqual(spy[1].messages, {}, "le second, même sens, pendant que le premier est suivi : aucun nouveau message");
  assert.equal(spyPosts("owner").length, 1, "un seul message pour ce mouvement");
  assert.ok((await db.signalOutcome.count({ where: { signalId: spy[1].id } })) > 0, "le second reste inscrit au labo");
  const spyText = of("owner").filter((d) => /^\S+ · SPY · Option CALL/.test(d.text)).at(-1).text;
  assert.match(spyText, /\n⚠️ Sens contraire à ce que tu détiens sur SPY : PUT 98 · 16\/01 \(plan suivi\)$/);
  assert.ok(!of("radar").some((d) => d.text.includes("Sens contraire")), "la ligne ne concerne que celui qui détient");
  assert.deepEqual([...(await stairAudience("SPY", now))].sort(), ["owner", "radar"], "escalier déclenché : le radar se tait sur SPY");

  const posts = of("owner").filter((d) => d.kind === "post").length;
  console.log(`OK · abonné principal : ${posts} messages créés, ${of("owner").filter((d) => d.kind === "edit").length} réécritures · formation, franchissement, échec avant le contrôle, reprises Discord, écriture réparée, redémarrage, silence du radar par titre, labo`);
} finally {
  Date.now = realNow;
  await db?.$disconnect();
  await test.end();
  // STAIRS_TEST_KEEP=1 : garder la base pour regarder l'écran sur ces données
  if (process.env.STAIRS_TEST_KEEP === "1") console.log(`base conservée : ${name}`);
  else await admin.query(`DROP DATABASE "${name}"`);
  await admin.end();
}
