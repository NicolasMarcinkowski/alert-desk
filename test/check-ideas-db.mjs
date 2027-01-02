// Exécution locale volontaire, hors CI. Crée une base éphémère au nom aléatoire.
// Idées IA : la vraie route admin sur une vraie base, horloge simulée, aucun modèle ni réseau.
// La route s'exécute sous Node, pas sous Next : sa logique est prouvée ici, pas le serveur (voir /verify-app).
// L'ordre des deux --loader compte (le dernier est appliqué en premier) :
// node --conditions=react-server --experimental-transform-types --loader ./test/checks/alias-loader.mjs --loader ./test/stub-auth-loader.mjs test/check-ideas-db.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "dotenv";
import pg from "pg";

const url = new URL(parse(readFileSync(process.env.TEST_ENV_FILE ?? ".env")).DATABASE_URL);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.port === "5433");
const name = "ideas_test_" + randomBytes(10).toString("hex");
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
  const RUNNER = randomBytes(16).toString("hex");
  const ADMIN = randomBytes(16).toString("hex");
  delete process.env.ANTHROPIC_API_KEY;
  Object.assign(process.env, {
    DATABASE_URL: url.toString(), ADMIN_TOKEN: ADMIN, IDEAS_RUNNER_TOKEN: RUNNER,
    ALLOWED_EMAILS: "owner@example.invalid", APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  });
  // Aucun appel réseau n'est permis : ni Yahoo, ni modèle, ni messagerie
  const network = [];
  globalThis.fetch = async (target) => {
    network.push(String(target));
    throw new Error("réseau interdit dans cet essai");
  };
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("../src/generated/prisma/client.ts");
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  globalThis.prisma = db;
  const { POST } = await import("../src/app/api/admin/ideas/route.ts");
  const { symbolSnapshot } = await import("../src/lib/ideas/snapshot.ts");
  const { getIdeasProviders } = await import("../src/lib/ideas/provider-status.ts");

  // Photo du marché factice : 210 séances, clôture 204,5, ATR 2 (mêmes chiffres que check-ideas.ts)
  const bars = Array.from({ length: 210 }, (_, i) => {
    const c = 100 + 0.5 * i;
    return { t: Date.UTC(2026, 0, 1) + i * 86_400_000, o: c, h: c + 1, l: c - 1, c, v: 1000 };
  });
  const snapshots = new Map(
    ["SPY", "QQQ", "IWM", "DIA", "XLF", "XLK", "XLE", "XLV", "SMH", "TLT"].map((s) => [s, symbolSnapshot(s, true, bars, null)])
  );
  // Horloge simulée : la photo est gardée 45 min, on la repose à chaque déplacement
  const at = (iso) => {
    const now = Date.parse(iso + "Z");
    Date.now = () => now;
    globalThis.__alertDeskIdeasSnapshot = { day: iso.slice(0, 10), at: now, data: { snapshots, spy: bars, histories: new Map([["SPY", bars]]) } };
    return now;
  };
  const call = async (token, body) => {
    const res = await POST(new Request("http://app.invalid/api/admin/ideas", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
    return { http: res.status, ...(await res.json().catch(() => ({}))) };
  };
  const runner = (body) => call(RUNNER, body);
  const declared = (login = true, providers = ["claude", "codex"]) => ({ login, providers, loginCheckedAt: new Date(Date.now() - 60_000).toISOString() });
  const states = async () => Object.fromEntries((await getIdeasProviders(Date.now())).providers.map((p) => [p.provider, p]));
  const row = (provider, day = "2026-12-28") => db.ideaRun.findUnique({ where: { day_provider: { day, provider } } });
  const EMPTY = { summary: "Rien ne se détache.", ideas: [] };
  const idea = { symbol: "SPY", direction: "CALL", entryLevel: 205.5, stopSpot: 203.5, targetSpot: 208.5, validDays: 3, thesis: "Cassure du plus haut de vingt séances, tendance intacte." };

  // 1. Premier démarrage, samedi, sans clé d'API ni lanceur : rien n'est branché, et c'est dit
  at("2026-12-26T22:00");
  let s = await states();
  assert.deepEqual([s.claude.code, s.codex.code, s.claude.route], ["off", "off", "none"]);
  assert.equal(s.claude.result, "Aucune analyse effectuée à ce jour.");

  // 2. Le lanceur consulte l'app : signe de vie par fournisseur, hors créneau, personne d'inscrit
  assert.equal((await call("mauvais-jeton", { status: true, provider: "claude" })).http, 401);
  let r = await runner({ status: true, provider: "claude", runner: declared() });
  assert.deepEqual([r.http, r.due], [200, false]);
  assert.match(r.detail, /hors créneau/);
  await runner({ status: true, provider: "codex", runner: { ...declared(), compte: "titulaire@example.invalid" } });
  s = await states();
  assert.deepEqual([s.claude.code, s.codex.code], ["no_subscriber", "no_subscriber"], "en contact, mais aucun inscrit");
  assert.deepEqual([s.claude.route, s.claude.login.state, s.claude.contact.fresh], ["runner", "ok", true]);
  assert.ok(!JSON.stringify(await db.jobHeartbeat.findMany()).includes("example.invalid"), "rien d'autre que oui/non, date et fournisseurs n'est gardé");
  // Une consultation d'administration n'est pas un signe de vie du lanceur
  const before = (await db.jobHeartbeat.findUnique({ where: { job: "ideas-runner:claude" } })).lastCallAt.getTime();
  at("2026-12-26T22:05");
  await call(ADMIN, { status: true, provider: "claude" });
  assert.equal((await db.jobHeartbeat.findUnique({ where: { job: "ideas-runner:claude" } })).lastCallAt.getTime(), before);

  // 3. Un inscrit ; 17 minutes sans consultation : contact perdu
  await db.user.create({ data: { id: "owner", email: "owner@example.invalid", aiIdeas: true } });
  at("2026-12-26T22:17");
  s = await states();
  assert.deepEqual([s.claude.code, s.codex.code], ["lost", "lost"]);
  assert.match(s.claude.action, /ai-runner/);

  // 4. Lundi 7 h 30 à New York (12:30 UTC) : dû pour les deux, l'inscrit ou non ne change pas l'état des fournisseurs
  at("2026-12-28T12:30");
  for (const provider of ["claude", "codex"]) {
    r = await runner({ status: true, provider, runner: declared() });
    assert.deepEqual([r.due, r.detail], [true, "passage à faire"], provider);
  }
  assert.equal((await states()).claude.title, "Passage attendu dans ce créneau");

  // 5. Deux lanceurs réservent en même temps le même jour et le même fournisseur : un seul l'obtient
  let claims = await Promise.all([runner({ claim: true, provider: "claude" }), runner({ claim: true, provider: "claude" })]);
  assert.deepEqual(claims.map((c) => c.status).sort(), ["claimed", "skipped"]);
  assert.equal(claims.find((c) => c.status === "claimed").prompt.system.length > 0, true);
  assert.ok(claims.find((c) => c.status === "claimed").schema, "la consigne vient avec le schéma de réponse");
  assert.deepEqual([(await row("claude")).status, (await row("claude")).attempts], ["PENDING", 1]);
  r = await runner({ status: true, provider: "claude", runner: declared() });
  assert.deepEqual([r.due, r.detail], [false, "passage en cours"]);
  assert.equal((await states()).claude.code, "running");

  // 6. Deux dépôts de la même réponse en même temps : idées et alertes écrites une seule fois
  const answer = { provider: "claude", model: "grand-modele (Claude Code)", summary: "Tendance intacte.", ideas: [idea], inputTokens: 4302, outputTokens: 150 };
  // Vie déjà ouverte sous les règles en vigueur : aucun cours de change à lire
  const { PAPER_VERSION } = await import("../src/lib/paper/rules.ts");
  await db.paperPortfolio.create({ data: { provider: "claude", life: 1, version: PAPER_VERSION, startCash: "1000", startFx: "1" } });
  answer.opens = [{ symbol: "SPY", right: "CALL", expiryDays: 14, moneyness: "ATM",
    contracts: 1, stopSpot: 200, targetSpot: 210, exitDays: 3, reason: "Tendance intacte." }];
  // Échec de la dernière écriture dans la base éphémère. Le même dépôt reste possible.
  await test.query("ALTER TABLE app.paper_orders ADD CONSTRAINT essai CHECK (false)");
  await assert.rejects(runner({ answer }), /essai|constraint/i);
  assert.equal((await row("claude")).status, "PENDING");
  assert.deepEqual([await db.idea.count(), await db.alertRule.count(), await db.signalOutcome.count()], [0, 0, 0]);
  await test.query("ALTER TABLE app.paper_orders DROP CONSTRAINT essai");
  const deposits = await Promise.all([runner({ answer }), runner({ answer })]);
  assert.deepEqual(deposits.map((d) => d.status).sort(), ["done", "skipped"]);
  assert.deepEqual([await db.idea.count(), await db.alertRule.count()], [1, 1]);
  assert.equal(await db.signalOutcome.count({ where: { source: "IDEAS", strategyKey: "idee_ia_claude" } }) > 0, true);
  assert.equal(await db.paperOrder.count(), 1);
  const outcome = await db.signalOutcome.findFirst({ where: { source: "IDEAS", horizon: "1h" } });
  assert.equal(outcome.strategyVersion, 5, "PROMPT_VERSION 5 : suivi des titres tenus et repères stables");
  assert.equal(outcome.context.potential.rows.length, 4);
  assert.match((await db.alertRule.findFirst()).params.note, /Aucun contrat/);
  const { getIdeas } = await import("../src/lib/ideas/queries.ts");
  assert.equal((await getIdeas("owner")).ideas[0].potential.version, 1);
  assert.equal(await db.ideaTracking.count({ where: { version: 2, origin: "LIVE" } }), 1);
  const claudeRun = await row("claude");
  assert.deepEqual([claudeRun.status, claudeRun.attempts, claudeRun.proposed, claudeRun.model], ["DONE", 1, 1, "grand-modele (Claude Code)"]);
  r = await runner({ claim: true, provider: "claude" });
  assert.deepEqual([r.status, r.detail], ["skipped", "passage déjà fait aujourd'hui"]);

  // 7. Codex : quota épuisé. Claude a déjà fait son analyse — l'un n'arrête pas l'autre
  r = await runner({ claim: true, provider: "codex" });
  assert.equal(r.status, "claimed");
  r = await runner({ failure: { provider: "codex", model: "modèle par défaut (Codex)", error: "You’ve hit your usage limit." } });
  assert.equal(r.status, "error");
  s = await states();
  assert.deepEqual([s.claude.code, s.codex.code], ["done", "blocked"]);
  assert.equal(s.claude.result, "Analyse faite : 1 idée proposée, 1 retenue.");
  assert.match(s.codex.result, /limite d'usage atteinte/);
  assert.ok(!JSON.stringify(s).includes("usage limit"), "le message brut du fournisseur ne sort pas des lectures");
  // Après un redémarrage du lanceur (sa mémoire est vide) : l'app répond toujours non pour aujourd'hui
  r = await runner({ status: true, provider: "codex", runner: declared() });
  assert.deepEqual([r.due, r.detail], [false, "limite d'usage atteinte, le service a refusé la demande : aucun nouvel essai aujourd'hui"]);
  assert.equal((await runner({ claim: true, provider: "codex" })).status, "skipped");
  assert.equal((await row("codex")).attempts, 1);

  // 8. Le lendemain, mardi : échecs passagers. Trois essais, comptés en base, pas un de plus
  at("2026-12-29T12:30");
  // Sans nouvelle consultation depuis la veille, le lanceur est donné pour perdu : seule la consultation vaut signe de vie
  assert.equal((await states()).codex.code, "lost");
  for (let attempt = 1; attempt <= 3; attempt++) {
    // Comme le vrai lanceur : il consulte, puis réserve
    r = await runner({ status: true, provider: "codex", runner: declared() });
    assert.equal(r.due, true, `essai ${attempt} dû`);
    // Deux lanceurs reprennent en même temps après un échec : là encore un seul obtient l'essai
    claims = await Promise.all([runner({ claim: true, provider: "codex" }), runner({ claim: true, provider: "codex" })]);
    assert.deepEqual(claims.map((c) => c.status).sort(), ["claimed", "skipped"], `essai ${attempt}`);
    await runner({ failure: { provider: "codex", model: "m", error: "interrompu (SIGKILL)" } });
    assert.equal((await row("codex", "2026-12-29")).attempts, attempt);
  }
  r = await runner({ status: true, provider: "codex", runner: declared() });
  assert.deepEqual([r.due, r.detail], [false, "3 essais déjà faits aujourd'hui"]);
  r = await runner({ claim: true, provider: "codex" });
  assert.deepEqual([r.status, r.detail], ["skipped", "3 essais déjà faits aujourd'hui"]);
  assert.equal((await states()).codex.code, "blocked");

  // 9. Essai réservé puis lanceur disparu : en cours pendant 10 minutes, puis repris
  r = await runner({ claim: true, provider: "claude" });
  assert.equal(r.status, "claimed");
  at("2026-12-29T12:39");
  assert.equal((await runner({ claim: true, provider: "claude" })).detail, "passage en cours");
  at("2026-12-29T12:40");
  r = await runner({ status: true, provider: "claude", runner: declared() });
  assert.deepEqual([r.due, r.detail], [true, "passage resté sans réponse, à relancer"]);
  assert.equal((await runner({ claim: true, provider: "claude" })).status, "claimed");
  assert.equal((await row("claude", "2026-12-29")).attempts, 2);
  // Réponse hors schéma : refusée, et l'essai réservé est clos en échec au lieu de rester en cours
  r = await runner({ answer: { provider: "claude", model: "m", summary: 12, ideas: [] } });
  assert.equal(r.http, 400);
  assert.equal((await row("claude", "2026-12-29")).status, "ERROR");
  assert.match((await states()).claude.result, /réponse illisible ou hors format \(essai 2 sur 3\)/);
  // Un ancien lanceur dépose sans avoir réservé : accepté, et compté comme un essai
  r = await runner({ answer: { provider: "claude", model: "m", ...EMPTY } });
  assert.equal(r.status, "done");
  assert.deepEqual([(await row("claude", "2026-12-29")).attempts, (await states()).claude.result], [3, "Analyse faite : le modèle n'a proposé aucune idée."]);

  // 10. Périmètre du jeton du lanceur : ni passage forcé, ni mode API
  at("2026-12-30T12:30");
  assert.equal((await runner({ provider: "claude" })).http, 403, "le jeton du lanceur ne lance pas le mode API");
  at("2026-12-30T15:00");
  r = await runner({ answer: { provider: "codex", model: "m", ...EMPTY }, force: true });
  assert.deepEqual([r.status, await row("codex", "2026-12-30")], ["skipped", null], "force ignoré pour le jeton du lanceur : hors créneau, rien n'est écrit");
  // Dépôt juste après la fermeture d'un essai réservé dans le créneau : accepté
  at("2026-12-30T14:28");
  assert.equal((await runner({ claim: true, provider: "codex" })).status, "claimed");
  at("2026-12-30T14:32");
  assert.equal((await runner({ answer: { provider: "codex", model: "m", ...EMPTY } })).status, "done");

  // 11. Clé d'API présente : Claude n'a qu'une voie. Le lanceur ne l'appelle ni ne dépose pour lui ;
  //     Codex reste sur abonnement. Aucun passage n'est rejoué d'une voie sur l'autre.
  at("2026-12-31T12:30");
  process.env.ANTHROPIC_API_KEY = "cle-factice-jamais-utilisee";
  r = await runner({ status: true, provider: "claude", runner: declared() });
  assert.deepEqual([r.due, r.detail], [false, "Claude passe par la clé d'API du serveur : le lanceur ne l'appelle pas"]);
  assert.equal((await runner({ claim: true, provider: "claude" })).status, "skipped");
  r = await runner({ answer: { provider: "claude", model: "m", ...EMPTY } });
  assert.deepEqual([r.status, await row("claude", "2026-12-31")], ["skipped", null]);
  assert.equal((await runner({ status: true, provider: "codex", runner: declared() })).due, true);
  s = await states();
  assert.deepEqual([s.claude.route, s.claude.routeLabel, s.codex.route], ["api", "clé d'API, facturée à l'usage", "runner"]);
  delete process.env.ANTHROPIC_API_KEY;

  // 12. Claude retiré de AI_PROVIDERS : désactivé et respecté, pas « en panne » ; ligne de commande déconnectée : dit
  at("2026-12-31T13:00");
  await runner({ status: true, provider: "codex", runner: declared(false, ["codex"]) });
  s = await states();
  assert.deepEqual([s.claude.code, s.claude.solicited, s.codex.code], ["disabled", false, "login"]);
  assert.match(s.codex.action, /codex-login/);

  assert.deepEqual(network, [], "aucun appel réseau");
  console.log("OK · premier démarrage, signe de vie, contact perdu, aucun inscrit, réservation à deux lanceurs, double dépôt, quota isolé, trois essais en base, essai abandonné repris, périmètre du jeton, voie unique par fournisseur");
} finally {
  await db?.$disconnect();
  await test.end();
  await admin.query(`DROP DATABASE "${name}"`);
  await admin.end();
}
