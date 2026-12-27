// Exécution locale volontaire, hors CI. Crée une base éphémère au nom aléatoire.
// Opportunités : envoi des cassures publiques sur Telegram et Discord, services simulés, aucune clé IA.
// node --conditions=react-server --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/check-opportunities-notify-db.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parse } from "dotenv";
import pg from "pg";

const url = new URL(parse(readFileSync(process.env.TEST_ENV_FILE ?? ".env")).DATABASE_URL);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.port === "5433");
const name = "opp_notify_" + randomBytes(10).toString("hex");
const admin = new pg.Client({ connectionString: url.toString() });
await admin.connect();
await admin.query(`CREATE DATABASE "${name}"`);
url.pathname = "/" + name;
const test = new pg.Client({ connectionString: url.toString() });
let db;
const hung = [];
try {
  await test.connect();
  assert.equal((await test.query("select current_database() as name")).rows[0].name, name);
  for (const dir of readdirSync("prisma/migrations").filter((d) => /^\d/.test(d)).sort()) {
    await test.query(readFileSync(`prisma/migrations/${dir}/migration.sql`, "utf8"));
  }
  const USERS = ["disc", "tele", "both", "none", "nocfg"];
  delete process.env.OPPORTUNITIES_RUNNER_TOKEN; // l'envoi doit fonctionner sans clé IA
  Object.assign(process.env, {
    DATABASE_URL: url.toString(), OPPORTUNITIES_ENABLED: "1", TELEGRAM_BOT_TOKEN: "test",
    ALLOWED_EMAILS: USERS.map((id) => id + "@example.invalid").join(","),
    APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  });

  // Services simulés. `plan` : ce que répond chaque destination, appel après appel (par défaut : accepté).
  const calls = [];
  const plan = new Map();
  const accepted = (to) => (to.startsWith("discord") ? new Response(null, { status: 204 }) : Response.json({ ok: true }));
  globalThis.fetch = async (target, options) => {
    const body = JSON.parse(options.body);
    const hook = /^https:\/\/discord\.invalid\/hook\/(\w+)$/.exec(String(target));
    assert.ok(hook || String(target) === "https://api.telegram.org/bottest/sendMessage", "appel réseau inattendu : " + target);
    const to = hook ? "discord:" + hook[1] : "telegram:" + body.chat_id;
    calls.push({ to, text: hook ? body.content : body.text });
    const step = plan.get(to)?.shift() ?? "ok";
    if (step === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (step === "429") return new Response(JSON.stringify({ message: "You are being rate limited.", retry_after: 0.05 }), { status: 429 });
    if (typeof step === "object") return step.promise.then(() => accepted(to)); // réponse retenue par l'essai
    return accepted(to);
  };
  const hold = () => {
    let release;
    const promise = new Promise((r) => (release = r));
    hung.push(release);
    return { promise, release };
  };

  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("../src/generated/prisma/client.ts");
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  globalThis.prisma = db;
  const { seal } = await import("../src/lib/crypto/index.ts");
  const { observeTrade } = await import("../src/lib/opportunities/worker.ts");
  const { breakoutSubscribers, myDeliveryDelays, sendBreakout } = await import("../src/lib/opportunities/notify.ts");
  const { loadAlertRules, evaluateQuote } = await import("../src/lib/engine/alert-evaluator.ts");
  const { VERSION } = await import("../src/lib/opportunities/detector.ts");

  // Cinq comptes : Discord seul, Telegram seul, les deux, aucun (mais abonné au Radar), Discord coché sans canal configuré
  const wants = { disc: [false, true], tele: [true, false], both: [true, true], none: [false, false], nocfg: [false, true] };
  for (const id of USERS) {
    const channels = id === "nocfg" ? [] : [
      { type: "TELEGRAM", configEncrypted: seal(JSON.stringify({ chatId: id })) },
      { type: "DISCORD", configEncrypted: seal(JSON.stringify({ webhookUrl: "https://discord.invalid/hook/" + id })) },
    ];
    await db.user.create({ data: {
      id, email: id + "@example.invalid", opportunityTelegram: wants[id][0], opportunityDiscord: wants[id][1],
      opportunityAlerts: id === "none", notificationChannels: { create: channels },
    } });
  }
  // L'abonnement au Radar n'inscrit personne aux Opportunités
  await db.radarSubscription.create({ data: { userId: "none", telegram: true, discord: true } });
  // Seuil PRIVÉ de « none » : ne doit jamais sortir ailleurs que sur ses propres canaux
  await db.alertRule.create({ data: {
    userId: "none", type: "PRICE_ABOVE", symbol: "GOOGL", threshold: "101.537", rearmMode: "MANUAL",
    notifyTelegram: true, notifyDiscord: true,
  } });
  await loadAlertRules([]);
  assert.deepEqual((await breakoutSubscribers(USERS.map((id) => id + "@example.invalid"))).map((u) => u.id).sort(), ["both", "disc", "nocfg", "tele"]);

  // Horloge simulée et contrôles à +1 min capturés (le minuteur de 60 s n'est jamais attendu pour de vrai)
  let clock = 0;
  Date.now = () => clock;
  const checks = [];
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => {
    if (delay === 60000 && fn.name === "run") return checks.push(fn);
    return timer(fn, delay, ...args);
  };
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
  // Mercredi 8 juil. 2026 : ouverture 9 h 30 – 10 h à New York (13:30 – 14:00 UTC), plage 100 – 102
  const T = Date.parse("2026-07-08T14:00:01Z");
  const LIVE = ["NVDA", "AMD", "AAPL", "MSFT", "TSLA", "AMZN", "META", "GOOGL"];
  for (let i = 0; i < 30; i++) {
    const time = T - (29 - i) * 60000 - 2000;
    trade(time, "SPY", 500);
    for (const symbol of LIVE) trade(time, symbol, i < 25 ? 100 : 102);
  }
  const id = (symbol) => `orb:${VERSION}:2026-07-08:${symbol}`;
  // Cassure publique : première transaction au-dessus de 102, puis son contrôle à +1 min capturé
  async function breakout(symbol, ts) {
    const n = checks.length;
    trade(ts, symbol, 103);
    await until(() => checks.length > n, "cassure " + symbol);
    const row = await db.opportunity.findUnique({ where: { id: id(symbol) } });
    assert.deepEqual([row.userId, row.filterPassed, row.analysisState, Number(row.level)], [null, true, "OFF", 102]);
    return { run: checks[n], detectedAt: row.detectedAt.getTime() };
  }
  // Contrôle à +1 min : `last` = cours de la transaction fraîche à cet instant (null : flux périmé)
  async function confirm(symbol, b, last, late = 10) {
    const at = b.detectedAt + 60_000 + late;
    if (last === null) clock = at;
    else trade(at, symbol, last);
    b.run();
    await until(async () => (await db.opportunity.findUnique({ where: { id: id(symbol) } })).checkedAt !== null, "contrôle " + symbol);
  }
  const deliveries = (symbol) => db.opportunityDelivery.findMany({ where: { opportunityId: id(symbol) }, orderBy: [{ userId: "asc" }, { channel: "asc" }] });
  const settled = (symbol, pending = 0) => until(async () => {
    const rows = await deliveries(symbol);
    return rows.length === 5 && rows.filter((r) => r.status === "PENDING").length === pending;
  }, "envois " + symbol);
  const brief = async (symbol) => (await deliveries(symbol)).map((r) => `${r.userId}/${r.channel} ${r.status} ${r.attempts}`);
  const sentTo = (from = 0) => calls.slice(from).map((c) => c.to).sort();

  // ── 1. Cassure tenue : chacun reçoit selon ses cases, et un canal lent ne retarde pas l'autre
  const nvda = await breakout("NVDA", T);
  const slow = hold();
  plan.set("telegram:both", [slow]);
  await confirm("NVDA", nvda, 103.4);
  // Telegram de « both » ne répond pas encore : son Discord est déjà accepté, les autres abonnés aussi
  await settled("NVDA", 1);
  assert.deepEqual(await brief("NVDA"), [
    "both/discord ACCEPTED 1", "both/telegram PENDING 0", "disc/discord ACCEPTED 1", "nocfg/discord UNCONFIGURED 0", "tele/telegram ACCEPTED 1",
  ]);
  slow.release();
  await settled("NVDA");
  assert.deepEqual(sentTo(), ["discord:both", "discord:disc", "telegram:both", "telegram:tele"], "ni « none », ni son abonnement au Radar");
  for (const c of calls) {
    assert.deepEqual(c.text.split("\n").slice(0, 2), [
      "À l’essai · NVDA · cassure haussière",
      "Niveau 102,00 $ encore franchi à +1 min · cours 103,40 $ · FIGÉ à 10:01:01 à New York",
    ]);
  }
  // Cinq instants distincts, dans l'ordre : transaction, détection, confirmation, tentative, acceptation
  const opp = await db.opportunity.findUnique({ where: { id: id("NVDA") } });
  for (const r of (await deliveries("NVDA")).filter((r) => r.status === "ACCEPTED")) {
    const times = [opp.tickAt, opp.detectedAt, r.confirmedAt, r.attemptedAt, r.acceptedAt].map((d) => d.getTime());
    assert.deepEqual(times, [...times].sort((a, b) => a - b));
    assert.equal(times[2] - times[1], 60_010, "confirmation une minute après la détection");
  }

  // ── 2. Reprise : le même contrôle relancé, puis un second passage d'envoi — rien n'est renvoyé
  let mark = calls.length;
  nvda.run();
  await sleep(150);
  await sendBreakout(id("NVDA"), await breakoutSubscribers(USERS.map((u) => u + "@example.invalid")), "doublon", clock);
  assert.equal(calls.length, mark, "aucun double envoi");
  assert.equal((await deliveries("NVDA")).length, 5);

  // ── 3. Retour sous le seuil à +1 min : rien ne part
  const amd = await breakout("AMD", T + 500);
  await confirm("AMD", amd, 101.9);
  assert.equal((await db.opportunity.findUnique({ where: { id: id("AMD") } })).held, false);
  // ── 4. Flux périmé : aucune transaction fraîche dans la tolérance, état inconnu, rien ne part
  const aapl = await breakout("AAPL", T + 1000);
  await confirm("AAPL", aapl, null, 10_001);
  assert.equal((await db.opportunity.findUnique({ where: { id: id("AAPL") } })).held, null);
  // ── 5. Redémarrage entre la détection et le contrôle : le minuteur est perdu, rien n'est confirmé ni envoyé
  await breakout("MSFT", T + 1500);
  assert.equal((await db.opportunity.findUnique({ where: { id: id("MSFT") } })).checkedAt, null);
  await sleep(100);
  assert.equal(calls.length, mark);
  assert.equal(await db.opportunityDelivery.count({ where: { opportunityId: { in: ["AMD", "AAPL", "MSFT"].map(id) } } }), 0);

  // ── 6. Réponse 429 : une seule nouvelle tentative après l'attente demandée ; l'autre canal n'attend pas
  const tsla = await breakout("TSLA", T + 2000);
  plan.set("discord:disc", ["429"]);
  plan.set("discord:both", ["429", "429"]);
  mark = calls.length;
  await confirm("TSLA", tsla, 103);
  await settled("TSLA");
  assert.deepEqual(await brief("TSLA"), [
    "both/discord RATE_LIMITED 2", "both/telegram ACCEPTED 1", "disc/discord ACCEPTED 2", "nocfg/discord UNCONFIGURED 0", "tele/telegram ACCEPTED 1",
  ]);
  assert.deepEqual(sentTo(mark), ["discord:both", "discord:both", "discord:disc", "discord:disc", "telegram:both", "telegram:tele"]);
  assert.equal((await deliveries("TSLA")).find((r) => r.userId === "both" && r.channel === "discord").httpStatus, 429);

  // ── 7. Délai dépassé : issue inconnue, jamais renvoyé ; Telegram part normalement
  const amzn = await breakout("AMZN", T + 2500);
  plan.set("discord:disc", ["timeout"]);
  mark = calls.length;
  await confirm("AMZN", amzn, 103);
  await settled("AMZN");
  assert.deepEqual(await brief("AMZN"), [
    "both/discord ACCEPTED 1", "both/telegram ACCEPTED 1", "disc/discord UNKNOWN 1", "nocfg/discord UNCONFIGURED 0", "tele/telegram ACCEPTED 1",
  ]);
  assert.equal(calls.slice(mark).filter((c) => c.to === "discord:disc").length, 1, "une issue inconnue n'est pas renvoyée");

  // ── 8. Processus interrompu entre la réservation et la réponse : la ligne reste PENDING, la reprise ne renvoie rien
  const meta = await breakout("META", T + 3000);
  const never = hold();
  plan.set("discord:disc", [never]);
  mark = calls.length;
  await confirm("META", meta, 103);
  await settled("META", 1);
  await sendBreakout(id("META"), await breakoutSubscribers(USERS.map((u) => u + "@example.invalid")), "reprise", clock);
  assert.equal(calls.slice(mark).filter((c) => c.to === "discord:disc").length, 1);
  assert.equal((await deliveries("META")).find((r) => r.userId === "disc").status, "PENDING");

  // ── 9. Alerte PRIVÉE de « none » sur GOOGL (seuil 101,537, sans cassure publique) : elle garde son destinataire
  mark = calls.length;
  const n = checks.length;
  evaluateQuote(trade(T + 3200, "GOOGL", 102));
  await until(() => checks.length > n && calls.length >= mark + 2, "alerte privée");
  const priv = await db.opportunity.findFirst({ where: { userId: "none" } });
  assert.ok(priv.id.startsWith("price:") && Number(priv.level) === 101.537);
  assert.deepEqual(sentTo(mark), ["discord:none", "telegram:none"], "l'alerte privée ne part que chez son titulaire");
  assert.ok(calls.slice(mark).every((c) => c.text.startsWith("ALERT DESK — ")));
  // Son contrôle à +1 min, niveau tenu : aucun message commun
  trade(priv.detectedAt.getTime() + 60_010, "GOOGL", 102.5);
  checks[n]();
  await until(async () => (await db.opportunity.findUnique({ where: { id: priv.id } })).checkedAt !== null, "contrôle privé");
  // Même appelée à tort avec une fiche privée, la fonction d'envoi commun refuse
  await sendBreakout(priv.id, await breakoutSubscribers(USERS.map((u) => u + "@example.invalid")), "seuil 101.537", clock);
  await sleep(100);
  assert.equal(calls.length, mark + 2);
  assert.equal(await db.opportunityDelivery.count({ where: { opportunityId: priv.id } }), 0);
  assert.ok(calls.filter((c) => !c.to.endsWith(":none")).every((c) => !/101[.,]537/.test(c.text)), "aucun seuil privé dans un message commun");
  assert.ok(calls.filter((c) => c.to.endsWith(":none")).every((c) => c.text.startsWith("ALERT DESK — ")), "« none » n'a reçu aucune cassure");

  // ── 10. Mes délais : chacun ne lit que ses envois, les issues non acceptées sont comptées à part
  const mine = Object.fromEntries((await myDeliveryDelays("disc", new Date(0))).map((c) => [c.channel, c]));
  assert.deepEqual([mine.discord.total, mine.discord.counts, mine.discord.steps.total.n, mine.telegram.total],
    [4, { ACCEPTED: 2, UNKNOWN: 1, PENDING: 1 }, 2, 0]);
  assert.equal(mine.discord.steps.confirm.median, 60_010);
  const other = Object.fromEntries((await myDeliveryDelays("both", new Date(0))).map((c) => [c.channel, c]));
  assert.deepEqual([other.telegram.counts, other.discord.counts], [{ ACCEPTED: 4 }, { ACCEPTED: 3, RATE_LIMITED: 1 }]);
  assert.equal(await db.opportunity.count({ where: { analysisState: { not: "OFF" } } }), 0, "aucune analyse IA sans clé");
  console.log("OK · Discord seul, Telegram seul, les deux, aucun, canal non configuré, canal lent, reprise, retour sous le seuil, flux périmé, redémarrage, 429, délai dépassé, envoi interrompu, alerte privée, Radar indépendant, sans clé IA");
} finally {
  for (const release of hung) release();
  await sleep(200);
  await db?.$disconnect();
  await test.end();
  await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  await admin.end();
}
