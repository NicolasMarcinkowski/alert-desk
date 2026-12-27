// Exécution locale volontaire, hors CI. Crée une base éphémère au nom aléatoire.
// Plusieurs salons Discord : migration sur des données d'avant, routage par catégorie, pannes, droits. Webhooks fictifs.
// L'ordre des deux --loader compte (le dernier est appliqué en premier) :
// node --conditions=react-server --experimental-transform-types --loader ./test/checks/alias-loader.mjs --loader ./test/stub-auth-loader.mjs test/check-notify-routing-db.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parse } from "dotenv";
import pg from "pg";

const url = new URL(parse(readFileSync(process.env.TEST_ENV_FILE ?? ".env")).DATABASE_URL);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.port === "5433");
const name = "notify_routes_" + randomBytes(10).toString("hex");
const admin = new pg.Client({ connectionString: url.toString() });
await admin.connect();
await admin.query(`CREATE DATABASE "${name}"`);
url.pathname = "/" + name;
const test = new pg.Client({ connectionString: url.toString() });
let db;
try {
  await test.connect();
  assert.equal((await test.query("select current_database() as name")).rows[0].name, name);
  Object.assign(process.env, {
    DATABASE_URL: url.toString(), TELEGRAM_BOT_TOKEN: "test", APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    ALLOWED_EMAILS: "old@example.invalid,a@example.invalid,b@example.invalid",
  });
  delete process.env.OPPORTUNITIES_ENABLED;
  const { seal } = await import("../src/lib/crypto/index.ts");
  const hook = (id, token) => `https://discord.com/api/webhooks/${id}/${token.padEnd(40, "x")}`;
  const OLD = hook("100000000000000001", "ancien"), HOOK_A = hook("100000000000000002", "defautA"), HOOK_B = hook("100000000000000003", "defautB");
  const HOOK_RADAR = hook("100000000000000004", "radar"), HOOK_PRIVE = hook("100000000000000005", "prive");

  // ── 1. Une base d'AVANT ce lot : un utilisateur, ses deux canaux chiffrés, une alerte
  const migrations = readdirSync("prisma/migrations").filter((d) => /^\d/.test(d)).sort();
  const routing = migrations.indexOf("20261227110000_discord_destinations");
  assert.ok(routing > 0, "la migration des salons doit être présente après le schéma initial");
  for (const dir of migrations.slice(0, routing)) await test.query(readFileSync(`prisma/migrations/${dir}/migration.sql`, "utf8"));
  await test.query(`INSERT INTO app.users (id, email) VALUES ('old', 'old@example.invalid')`);
  await test.query(`INSERT INTO app.notification_channels (id, user_id, type, config_encrypted) VALUES ('c1', 'old', 'DISCORD', $1), ('c2', 'old', 'TELEGRAM', $2)`,
    [seal(JSON.stringify({ webhookUrl: OLD })), seal(JSON.stringify({ chatId: "old" }))]);
  await test.query(`INSERT INTO app.alert_rules (id, user_id, type, symbol, threshold, rearm_mode, notify_telegram, notify_discord) VALUES ('r1', 'old', 'PRICE_ABOVE', 'NVDA', 100, 'MANUAL', true, true)`);
  const before = (await test.query(`SELECT id, user_id, type, config_encrypted, enabled FROM app.notification_channels ORDER BY id`)).rows;

  // ── 2. La migration : rien de l'existant ne change, la contrainte « un canal par type » demeure
  for (const dir of migrations.slice(routing)) await test.query(readFileSync(`prisma/migrations/${dir}/migration.sql`, "utf8"));
  assert.equal((await test.query("SELECT opportunity_personal_ai FROM app.users WHERE id = 'old'")).rows[0].opportunity_personal_ai, false);
  assert.deepEqual((await test.query(`SELECT id, user_id, type, config_encrypted, enabled FROM app.notification_channels ORDER BY id`)).rows, before, "configurations chiffrées intactes");
  await assert.rejects(test.query(`INSERT INTO app.notification_channels (id, user_id, type, config_encrypted) VALUES ('c3', 'old', 'DISCORD', 'x')`), /notification_channels_user_id_type_key/);
  assert.deepEqual((await test.query(`SELECT count(*)::int AS n FROM app.notification_routes`)).rows, [{ n: 0 }], "aucune destination inventée par la migration");

  // Webhooks fictifs : chaque appel est noté ; `plan` dit ce que répond une adresse (par défaut : accepté)
  const calls = [];
  const plan = new Map();
  globalThis.fetch = async (target, options) => {
    const body = JSON.parse(options.body);
    const telegram = String(target) === "https://api.telegram.org/bottest/sendMessage";
    assert.ok(telegram || String(target).startsWith("https://discord.com/api/webhooks/"), "appel réseau inattendu : " + target);
    const to = telegram ? "telegram:" + body.chat_id : String(target);
    calls.push({ to, text: telegram ? body.text : body.content, mentions: body.allowed_mentions });
    const step = plan.get(to) ?? "ok";
    if (step === "timeout") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (step === "404") return new Response('{"message":"Unknown Webhook","code":10015}', { status: 404 });
    return telegram ? Response.json({ ok: true }) : new Response(null, { status: 204 });
  };
  const sent = (from = 0) => calls.slice(from).map((c) => c.to).sort();
  // Les nouvelles tentatives de l'envoi commun attendent 1 s puis 3 s : on ne les attend pas pour de vrai
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => timer(fn, delay === 1000 || delay === 3000 ? 0 : delay, ...args);

  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("../src/generated/prisma/client.ts");
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  globalThis.prisma = db;
  const { dispatchToUser } = await import("../src/lib/notify/dispatch.ts");
  const { CATEGORIES } = await import("../src/lib/notify/routing.ts");
  const { createDestination, deleteDestination, getDiscordSettings, setRoute, testDestination } = await import("../src/lib/notify/destinations.ts");
  const { loadAlertRules, evaluateQuote } = await import("../src/lib/engine/alert-evaluator.ts");
  const { sendBreakout } = await import("../src/lib/opportunities/notify.ts");
  const routesApi = await import("../src/app/api/notifications/routes/route.ts");
  const salonsApi = await import("../src/app/api/notifications/destinations/route.ts");
  const salonApi = await import("../src/app/api/notifications/destinations/[id]/route.ts");
  const testApi = await import("../src/app/api/notifications/destinations/test/route.ts");
  const both = { telegram: true, discord: true };
  const keys = CATEGORIES.map((c) => c.key);

  // ── 3. L'utilisateur existant reçoit les mêmes messages qu'avant, pour toutes les catégories, sans rien ressaisir
  for (const category of keys) {
    const mark = calls.length;
    const deliveries = await dispatchToUser("old", both, "message " + category, category);
    assert.deepEqual(sent(mark), [OLD, "telegram:old"], category);
    assert.deepEqual([deliveries.telegram.ok, deliveries.discord.ok], [true, true]);
  }
  // … et son alerte de prix arrive au même endroit par le vrai chemin (évaluateur d'alertes)
  await loadAlertRules([]);
  let mark = calls.length;
  evaluateQuote({ ts: Date.now(), symbol: "NVDA", last: 101, source: "finnhub", delayed: false, websocket: true });
  for (let i = 0; i < 100 && !(await db.alertEvent.findFirst({ where: { alertRuleId: "r1", NOT: { deliveries: { equals: null } } } })); i++) await sleep(25);
  assert.deepEqual(sent(mark), [OLD, "telegram:old"]);
  assert.ok(calls.slice(mark).every((c) => c.text.startsWith("ALERT DESK — ")));
  const event = await db.alertEvent.findFirst({ where: { alertRuleId: "r1" } });
  assert.deepEqual([event.deliveries.telegram.ok, event.deliveries.discord.ok], [true, true]);
  // Aucune mention automatique : ni @everyone ni rôle ne peut être notifié par un texte
  assert.ok(calls.filter((c) => !c.to.startsWith("telegram")).every((c) => JSON.stringify(c.mentions) === '{"parse":[]}'));

  // ── 4. Deux autres comptes, chacun son salon par défaut
  for (const [id, webhookUrl] of [["a", HOOK_A], ["b", HOOK_B]]) {
    await db.user.create({ data: { id, email: id + "@example.invalid", opportunityDiscord: true, notificationChannels: { create: [
      { type: "DISCORD", configEncrypted: seal(JSON.stringify({ webhookUrl })) },
      { type: "TELEGRAM", configEncrypted: seal(JSON.stringify({ chatId: id })) },
    ] } } });
  }
  const radar = await createDestination("a", { label: "Radar", webhookUrl: HOOK_RADAR });
  const prive = await createDestination("a", { label: " Privé ", webhookUrl: HOOK_PRIVE });
  assert.ok(radar.ok && prive.ok);
  // Doublons et saisies refusés : même webhook, même nom, webhook du salon par défaut, adresse hors Discord
  assert.deepEqual(await createDestination("a", { label: "Autre", webhookUrl: HOOK_RADAR }), { ok: false, error: "ce webhook est déjà enregistré" });
  assert.deepEqual(await createDestination("a", { label: "radar", webhookUrl: hook("100000000000000009", "neuf") }), { ok: false, error: "un salon porte déjà ce nom" });
  assert.deepEqual(await createDestination("a", { label: "Défaut bis", webhookUrl: HOOK_A }), { ok: false, error: "ce webhook est déjà enregistré" });
  assert.equal((await createDestination("a", { label: "Ailleurs", webhookUrl: "https://exemple.invalid/api/webhooks/1/x" })).ok, false);
  assert.equal(await db.notificationDestination.count(), 2);
  // Aucune adresse ne sort vers l'écran
  let settings = await getDiscordSettings("a");
  assert.ok(!JSON.stringify(settings).includes("discord.com"), "les URL restent côté serveur");
  assert.deepEqual(settings.salons.map((s) => s.label), ["Radar", "Privé"]);

  // ── 5. Destinations : salon dédié, catégorie privée confirmée, catégorie désactivée
  assert.deepEqual(await setRoute("a", { category: "radar", mode: "DEDICATED", destinationId: radar.id }), { ok: true });
  assert.equal((await setRoute("a", { category: "alerts", mode: "DEDICATED", destinationId: prive.id })).ok, false, "catégorie privée : confirmation exigée");
  assert.equal(await db.notificationRoute.count({ where: { userId: "a", category: "alerts" } }), 0);
  assert.deepEqual(await setRoute("a", { category: "alerts", mode: "DEDICATED", destinationId: prive.id, acknowledged: true }), { ok: true });
  assert.ok((await db.notificationRoute.findUnique({ where: { userId_category: { userId: "a", category: "alerts" } } })).acknowledgedAt);
  assert.deepEqual(await setRoute("a", { category: "ideas", mode: "OFF" }), { ok: true });
  const expected = { alerts: [HOOK_PRIVE], brief: [HOOK_A], signals: [HOOK_A], ideas: [], opportunities: [HOOK_A], radar: [HOOK_RADAR] };
  for (const category of keys) {
    mark = calls.length;
    const deliveries = await dispatchToUser("a", both, "message " + category, category);
    assert.deepEqual(sent(mark), [...expected[category], "telegram:a"], category);
    assert.equal("discord" in deliveries, category !== "ideas", "une catégorie désactivée reste silencieuse sur Discord, Telegram continue");
  }
  // Les préférences d'abonnement gardent la main : sans la case Discord, rien ne part, quel que soit le salon
  mark = calls.length;
  await dispatchToUser("a", { telegram: false, discord: false }, "non demandé", "radar");
  assert.equal(calls.length, mark);
  // « old » et « b » ne sont pas touchés par les choix de « a »
  mark = calls.length;
  await dispatchToUser("b", both, "radar de b", "radar");
  assert.deepEqual(sent(mark), [HOOK_B, "telegram:b"]);

  // ── 6. Panne du salon dédié d'une catégorie PRIVÉE : échec, et aucun autre salon ne reçoit le message
  for (const failure of ["404", "timeout"]) {
    plan.set(HOOK_PRIVE, failure);
    mark = calls.length;
    const deliveries = await dispatchToUser("a", both, "alerte privée " + failure, "alerts");
    assert.equal(deliveries.discord.ok, false);
    assert.ok(sent(mark).every((to) => to === HOOK_PRIVE || to === "telegram:a"), "aucune redirection vers un autre salon");
    assert.ok(calls.every((c) => c.to === HOOK_PRIVE || c.to === "telegram:a" || !c.text.startsWith("alerte privée")));
  }
  plan.delete(HOOK_PRIVE);
  // Configuration du salon dédié devenue illisible : même règle, rien ne part ailleurs
  const sealed = (await db.notificationDestination.findUnique({ where: { id: prive.id } })).configEncrypted;
  await db.notificationDestination.update({ where: { id: prive.id }, data: { configEncrypted: "v1:illisible" } });
  mark = calls.length;
  let deliveries = await dispatchToUser("a", both, "alerte privée illisible", "alerts");
  assert.equal(deliveries.discord.ok, false);
  assert.deepEqual(sent(mark), ["telegram:a"]);
  await db.notificationDestination.update({ where: { id: prive.id }, data: { configEncrypted: sealed } });

  // ── 7. Un utilisateur ne peut ni viser, ni supprimer, ni essayer le salon d'un autre
  assert.deepEqual(await setRoute("b", { category: "radar", mode: "DEDICATED", destinationId: radar.id }), { ok: false, error: "salon inconnu" });
  assert.deepEqual(await deleteDestination("b", radar.id), { ok: false, error: "salon inconnu" });
  mark = calls.length;
  assert.deepEqual(await testDestination("b", radar.id), { ok: false, error: "salon inconnu" });
  assert.equal(calls.length, mark, "aucun message envoyé au salon d'un autre");
  assert.deepEqual((await getDiscordSettings("b")).salons, []);
  // Par les routes HTTP : 401 sans session, 400 avec la session de « b » sur le salon de « a »
  const json = (method, body) => new Request("http://app.invalid/api", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const attempts = [
    () => routesApi.PUT(json("PUT", { category: "radar", mode: "DEDICATED", destinationId: radar.id })),
    () => salonApi.DELETE(new Request("http://app.invalid/api", { method: "DELETE" }), { params: Promise.resolve({ id: radar.id }) }),
    () => testApi.POST(json("POST", { destination: radar.id })),
  ];
  globalThis.__testSession = null;
  for (const attempt of [...attempts, () => salonsApi.POST(json("POST", { label: "X", webhookUrl: HOOK_B }))]) assert.equal((await attempt()).status, 401);
  globalThis.__testSession = { user: { id: "b" } };
  for (const attempt of attempts) {
    const res = await attempt();
    assert.deepEqual([res.status, (await res.json()).error], [400, "salon inconnu"]);
  }
  assert.equal(await db.notificationRoute.count({ where: { userId: "b" } }), 0);
  assert.equal(await db.notificationDestination.count({ where: { userId: "a" } }), 2, "les salons de « a » sont intacts");
  // Même une ligne forgée en base (route de « b » vers le salon de « a ») n'envoie rien chez « a »
  await db.notificationRoute.create({ data: { userId: "b", category: "radar", mode: "DEDICATED", destinationId: radar.id } });
  mark = calls.length;
  deliveries = await dispatchToUser("b", both, "radar forgé", "radar");
  assert.equal(deliveries.discord.ok, false);
  assert.deepEqual(sent(mark), ["telegram:b"]);
  await db.notificationRoute.deleteMany({ where: { userId: "b" } });
  // La même route, avec la session de « a » : acceptée
  globalThis.__testSession = { user: { id: "a" } };
  assert.equal((await routesApi.PUT(json("PUT", { category: "signals", mode: "DEDICATED", destinationId: radar.id }))).status, 200);
  assert.equal((await routesApi.PUT(json("PUT", { category: "signals", mode: "DEFAULT" }))).status, 200);
  assert.equal(await db.notificationRoute.count({ where: { userId: "a", category: "signals" } }), 0, "retour au salon par défaut : plus de ligne");

  // ── 8. Essai d'un seul salon, sur clic : un seul message, au seul salon choisi, résultat filtré et daté
  mark = calls.length;
  let tried = await testDestination("a", prive.id);
  assert.deepEqual([tried.ok, tried.accepted, tried.text], [true, true, "Accepté par Discord"]);
  assert.deepEqual(sent(mark), [HOOK_PRIVE]);
  mark = calls.length;
  tried = await testDestination("a", "default");
  assert.deepEqual(sent(mark), [HOOK_A]);
  plan.set(HOOK_RADAR, "404");
  mark = calls.length;
  tried = await testDestination("a", radar.id);
  assert.deepEqual([tried.accepted, tried.text], [false, "Webhook introuvable : il a peut-être été supprimé dans Discord"]);
  assert.deepEqual(sent(mark), [HOOK_RADAR], "un essai, pas de nouvelle tentative ni d'autre salon");
  assert.ok(!JSON.stringify(tried).includes("discord.com") && !JSON.stringify(tried).includes("Unknown Webhook"));
  plan.delete(HOOK_RADAR);
  settings = await getDiscordSettings("a");
  assert.deepEqual(settings.salons.map((s) => [s.label, s.lastTestOk, s.usedBy]), [["Radar", false, ["radar"]], ["Privé", true, ["alerts"]]]);
  assert.deepEqual([settings.defaultSalon.lastTestOk, Math.abs(Date.parse(settings.defaultSalon.lastTestAt) - Date.now()) < 60_000], [true, true]);

  // ── 9. Cassures publiques (leur propre envoi) : même routage, et silence si la catégorie est désactivée
  await db.opportunity.create({ data: {
    id: "orb:1:2026-12-23:NVDA", symbol: "NVDA", direction: 1, strategyVersion: 1, tickAt: new Date(), detectedAt: new Date(),
    price: "103", level: "102", context: {}, filterPassed: true, analysisState: "OFF",
  } });
  const subscriber = [{ id: "a", opportunityTelegram: false, opportunityDiscord: true }];
  await setRoute("a", { category: "opportunities", mode: "OFF" });
  mark = calls.length;
  await sendBreakout("orb:1:2026-12-23:NVDA", subscriber, "cassure", Date.now());
  assert.deepEqual([calls.length - mark, await db.opportunityDelivery.count()], [0, 0]);
  await setRoute("a", { category: "opportunities", mode: "DEDICATED", destinationId: radar.id });
  await sendBreakout("orb:1:2026-12-23:NVDA", subscriber, "cassure", Date.now());
  assert.deepEqual(sent(mark), [HOOK_RADAR]);
  assert.equal((await db.opportunityDelivery.findFirst()).status, "ACCEPTED");

  // ── 10. Un salon encore utilisé ne se supprime pas ; une fois libéré, si
  const refusal = await deleteDestination("a", radar.id);
  assert.equal(refusal.ok, false);
  assert.match(refusal.error, /encore utilisé par : .*Radar/);
  await setRoute("a", { category: "radar", mode: "DEFAULT" });
  await setRoute("a", { category: "opportunities", mode: "DEFAULT" });
  assert.deepEqual(await deleteDestination("a", radar.id), { ok: true });
  mark = calls.length;
  await dispatchToUser("a", both, "radar après suppression", "radar");
  assert.deepEqual(sent(mark), [HOOK_A, "telegram:a"]);

  console.log("OK · migration sans perte, mêmes alertes qu'avant, salon dédié, catégorie désactivée, confirmation des catégories privées, pannes sans redirection, droits par utilisateur, doublons, essai d'un seul salon, URL masquées, mentions désactivées");
} finally {
  await db?.$disconnect();
  await test.end();
  await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  await admin.end();
}
