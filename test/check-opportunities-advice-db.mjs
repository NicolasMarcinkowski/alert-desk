// Exécution locale volontaire, hors CI. Crée une base éphémère au nom aléatoire.
// Pilote d'avis IA sur des événements synthétiques : avis rendus, appels évités, délais de l'alerte et de l'avis,
// saturation, indisponibilité, réponse tardive. Modèle et messageries simulés, aucune requête réelle.
// node --conditions=react-server --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/check-opportunities-advice-db.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parse } from "dotenv";
import pg from "pg";

const url = new URL(parse(readFileSync(process.env.TEST_ENV_FILE ?? ".env")).DATABASE_URL);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname) && url.port === "5433");
const name = "opp_advice_" + randomBytes(10).toString("hex");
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
  for (const key of ["RADAR_OPENAI_KEY", "FINNHUB_API_KEY", "OPPORTUNITIES_AI_DAILY_MAX", "OPPORTUNITIES_AI_MONTHLY_MAX"]) delete process.env[key];
  const USERS = ["owner", "sub1", "sub2"];
  Object.assign(process.env, {
    DATABASE_URL: url.toString(), OPPORTUNITIES_ENABLED: "1", TELEGRAM_BOT_TOKEN: "test",
    OPPORTUNITIES_OPENAI_KEY: "cle-factice", OPPORTUNITIES_AI_MODE: "avis",
    OPPORTUNITIES_AI_DAILY_MAX: "4", OPPORTUNITIES_AI_TIMEOUT_MS: "300",
    ALLOWED_EMAILS: USERS.map((id) => id + "@example.invalid").join(","),
    APP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  });

  // ── Modèle simulé, par titre : latence réelle, latence simulée sur l'horloge, ou panne
  let clock = 0;
  Date.now = () => clock;
  const MODEL = {
    NVDA: { real: 20, simulated: 1200, verdict: "WATCH" },
    AAPL: { real: 20, simulated: 800, verdict: "WAIT" },
    // Répond après le délai et ignore l'abandon de la requête : le cas d'une réponse qui arrive quand même
    TSLA: { real: 600, simulated: 900, verdict: "WATCH" },
    AMZN: { status: 500 },
  };
  const modelCalls = [];
  const messages = [];
  globalThis.fetch = async (target, options) => {
    const body = JSON.parse(options.body);
    if (String(target) === "https://api.openai.com/v1/responses") {
      const input = JSON.parse(body.input);
      modelCalls.push({ symbol: input.symbol, raw: options.body });
      const plan = MODEL[input.symbol];
      assert.ok(plan, "modèle appelé pour un titre inattendu : " + input.symbol);
      if (plan.status) return new Response("erreur du fournisseur", { status: plan.status });
      await sleep(plan.real);
      clock += plan.simulated;
      const text = JSON.stringify({ verdict: plan.verdict, reason: `Mouvement net sur ${input.symbol}.`, risk: "Retour sous le niveau.", missing: "Volume de la séance." });
      return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }] });
    }
    const hook = /^https:\/\/discord\.com\/api\/webhooks\/\d+\/(\w+)$/.exec(String(target));
    if (hook) {
      const symbol = /· (\w+) ·/.exec(body.content)?.[1];
      // État de l'avis au moment où l'alerte part : la preuve qu'elle ne l'attend pas
      const fiche = symbol && (await db.opportunity.findFirst({ where: { symbol, userId: null }, select: { analysisState: true } }));
      messages.push({ to: hook[1], text: body.content, adviceState: fiche?.analysisState ?? null });
      return new Response(null, { status: 204 });
    }
    if (String(target) === "https://api.telegram.org/bottest/sendMessage") {
      messages.push({ to: "telegram:" + body.chat_id, text: body.text });
      return Response.json({ ok: true });
    }
    throw new Error("appel réseau inattendu : " + target);
  };

  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("../src/generated/prisma/client.ts");
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  globalThis.prisma = db;
  const { seal } = await import("../src/lib/crypto/index.ts");
  const { observeTrade } = await import("../src/lib/opportunities/worker.ts");
  const { VERSION } = await import("../src/lib/opportunities/detector.ts");
  const { adviceReport } = await import("../src/lib/opportunities/advice.ts");
  const { loadAlertRules, evaluateQuote } = await import("../src/lib/engine/alert-evaluator.ts");

  // owner : analyse de ses alertes (privées) ; sub1 : Discord + second message d'avis ; sub2 : Discord seul
  const hookOf = (id) => `https://discord.com/api/webhooks/${100000 + USERS.indexOf(id)}/${id}`;
  for (const id of USERS) {
    await db.user.create({ data: {
      id, email: id + "@example.invalid",
      opportunityAlerts: id === "owner", opportunityDiscord: id !== "owner", opportunityAdviceDiscord: id === "sub1",
      notificationChannels: { create: id === "owner"
        ? [{ type: "TELEGRAM", configEncrypted: seal(JSON.stringify({ chatId: id })) }]
        : [{ type: "DISCORD", configEncrypted: seal(JSON.stringify({ webhookUrl: hookOf(id) })) }] },
    } });
  }
  const rule = (symbol, threshold, params) => db.alertRule.create({ data: {
    userId: "owner", type: "PRICE_ABOVE", symbol, threshold, rearmMode: "MANUAL", notifyTelegram: true, ...(params ? { params } : {}),
  } });
  await rule("NVDA", "102.426");
  await rule("AAPL", "101.5");
  const managed = await rule("MSFT", "101.5", { managedBy: "ideas", ideaId: "idee-1", note: "Idée IA à l'essai" });
  await loadAlertRules([]);

  const checks = [];
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => {
    // Le contrôle à +1 min est armé à « détection + 60 s − maintenant » : le modèle simulé avance l'horloge
    if (fn.name === "run" && delay > 30_000) return checks.push(fn);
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
  // Mercredi 8 juil. 2026, plage d'ouverture 100 – 102. Chaque cassure suit la dernière transaction de
  // l'ouverture (T − 2 s) de moins de 5 s : au-delà, le détecteur y voit un trou de flux et s'abstient.
  const T = Date.parse("2026-07-08T14:00:01Z");
  const LIVE = ["NVDA", "AMD", "AAPL", "MSFT", "TSLA", "AMZN", "META", "GOOGL", "AVGO"];
  for (let i = 0; i < 30; i++) {
    const time = T - (29 - i) * 60000 - 2000;
    trade(time, "SPY", 500);
    for (const symbol of LIVE) trade(time, symbol, i < 25 ? 100 : 102);
  }
  const pub = (symbol) => db.opportunity.findUnique({ where: { id: `orb:${VERSION}:2026-07-08:${symbol}` } });
  const settledState = (state) => !["PENDING"].includes(state);
  async function breakout(symbol, ts, last = 103) {
    const from = checks.length;
    trade(ts, symbol, last);
    await until(async () => { const row = await pub(symbol); return row && settledState(row.analysisState); }, "avis " + symbol);
    return { from, row: await pub(symbol) };
  }
  // Contrôle à +1 min, niveau tenu : lance les contrôles capturés depuis `from`, puis attend les envois
  async function confirm(symbol, from, expected) {
    const row = await pub(symbol);
    trade(row.detectedAt.getTime() + 60_010, symbol, 103.4);
    for (const run of checks.slice(from)) run();
    await until(async () => (await db.opportunityDelivery.count({ where: { opportunityId: row.id, status: "ACCEPTED" } })) === expected, "envois " + symbol);
  }
  const budget = async () => (await db.opportunityBudget.findMany({ orderBy: { month: "asc" } })).map((b) => `${b.month}=${b.calls}`);

  // ── 1. NVDA : cassure commune ET alerte privée du même titre, même transaction → une seule requête, deux fiches
  let mark = checks.length;
  evaluateQuote(trade(T, "NVDA", 103));
  await until(async () => (await db.opportunity.count({ where: { symbol: "NVDA", analysisState: "DONE" } })) === 2, "NVDA");
  assert.deepEqual(modelCalls.map((c) => c.symbol), ["NVDA"], "deux fiches identiques, un appel");
  assert.deepEqual(await budget(), ["2026-07=1", "2026-07-08=1"]);
  const nvda = await db.opportunity.findMany({ where: { symbol: "NVDA" } });
  assert.deepEqual(nvda.map((r) => [r.analysis.verdict, r.analysis.missing, r.analysis.answerMs]), [["WATCH", "Volume de la séance.", 1200], ["WATCH", "Volume de la séance.", 1200]]);
  await until(() => checks.length >= mark + 2, "contrôles NVDA");
  await confirm("NVDA", mark, 3);
  const sub1 = messages.filter((m) => m.to === "sub1").map((m) => m.text.split("\n")[0]);
  assert.deepEqual(sub1, ["À l’essai · NVDA · cassure haussière", "À l’essai · NVDA · avis IA : à surveiller"], "second message seulement pour qui l'a demandé");
  assert.deepEqual(messages.filter((m) => m.to === "sub2").map((m) => m.text.split("\n")[0]), ["À l’essai · NVDA · cassure haussière"]);

  // ── 2. AMD : cassure baissière, filtre non favorable → appel évité
  ({ from: mark } = await breakout("AMD", T + 300, 99));
  assert.deepEqual([(await pub("AMD")).filterPassed, (await pub("AMD")).analysisState], [false, "SKIPPED"]);

  // ── 3. AAPL : alerte privée seule (pas de cassure commune) → un avis, sur sa fiche privée
  evaluateQuote(trade(T + 600, "AAPL", 101.9));
  await until(async () => (await db.opportunity.findFirst({ where: { symbol: "AAPL", userId: "owner" } }))?.analysisState === "DONE", "AAPL privée");
  assert.equal((await db.opportunity.findFirst({ where: { symbol: "AAPL", userId: "owner" } })).analysis.answerMs, 800);

  // ── 4. MSFT : règle gérée par les idées IA → son alerte part, mais ni fiche ni avis (pas de boucle)
  evaluateQuote(trade(T + 900, "MSFT", 101.9));
  await until(async () => (await db.alertEvent.count({ where: { alertRuleId: managed.id } })) === 1, "alerte gérée");
  await sleep(150);
  assert.equal(await db.opportunity.count({ where: { symbol: "MSFT" } }), 0);

  // ── 5. TSLA : le modèle ne répond pas dans le délai. L'alerte part sans l'attendre ; la réponse tardive ne change rien
  mark = checks.length;
  trade(T + 1200, "TSLA", 103);
  await until(async () => (await pub("TSLA")) !== null && checks.length > mark, "TSLA détectée");
  const outcomesBefore = JSON.stringify(await db.signalOutcome.findMany({ where: { signalId: (await pub("TSLA")).id }, orderBy: { horizon: "asc" } }));
  await confirm("TSLA", mark, 2);
  assert.ok(messages.filter((m) => m.text.includes("TSLA")).every((m) => m.adviceState === "PENDING"), "l'alerte est partie pendant que l'avis était encore attendu");
  await until(async () => (await pub("TSLA")).analysisState === "TIMEOUT", "TSLA hors délai");
  await until(async () => typeof (await pub("TSLA")).analysis.lateMs === "number", "réponse tardive notée");
  const tsla = await pub("TSLA");
  assert.deepEqual([tsla.analysisState, tsla.analyzedAt, "verdict" in tsla.analysis], ["TIMEOUT", null, false], "un avis tardif n'est jamais retenu");
  assert.equal(JSON.stringify(await db.signalOutcome.findMany({ where: { signalId: tsla.id }, orderBy: { horizon: "asc" } })), outcomesBefore, "mesure inchangée");
  assert.equal(await db.opportunityDelivery.count({ where: { opportunityId: tsla.id } }), 2, "aucun second message après coup");

  // ── 6. AMZN : fournisseur en panne → ERROR, tentative comptée ; l'alerte part quand même
  ({ from: mark } = await breakout("AMZN", T + 1500));
  assert.equal((await pub("AMZN")).analysisState, "ERROR");
  await confirm("AMZN", mark, 2);
  assert.deepEqual(await budget(), ["2026-07=4", "2026-07-08=4"], "NVDA, AAPL, TSLA, AMZN : quatre tentatives");

  // ── 7. META : plafond du jour (4) atteint → appel évité, alerte envoyée
  ({ from: mark } = await breakout("META", T + 1800));
  assert.equal((await pub("META")).analysisState, "LIMIT_DAY");
  await confirm("META", mark, 2);
  // ── 8. GOOGL : plafond du mois ramené à 4 → appel évité, et le compteur du jour n'est pas entamé
  process.env.OPPORTUNITIES_AI_DAILY_MAX = "50";
  process.env.OPPORTUNITIES_AI_MONTHLY_MAX = "4";
  ({ from: mark } = await breakout("GOOGL", T + 2100));
  assert.equal((await pub("GOOGL")).analysisState, "LIMIT_MONTH");
  await confirm("GOOGL", mark, 2);
  assert.deepEqual(await budget(), ["2026-07=4", "2026-07-08=4"], "plafonds atomiques : rien de réservé au-delà");
  // ── 9. AVGO : clé présente mais mode non choisi → suivi local, aucun appel
  delete process.env.OPPORTUNITIES_AI_MODE;
  ({ from: mark } = await breakout("AVGO", T + 2400));
  assert.deepEqual([(await pub("AVGO")).analysisState, (await pub("AVGO")).analysis.mode], ["OFF", "local"]);
  await confirm("AVGO", mark, 2);

  // ── Données transmises : marché et actualités seulement
  assert.deepEqual(modelCalls.map((c) => c.symbol), ["NVDA", "AAPL", "TSLA", "AMZN"]);
  for (const c of modelCalls) assert.ok(!/101[.,]5\b|102[.,]426|owner|sub\d|example\.invalid|cle-factice/.test(c.raw), "ni seuil privé, ni identité, ni clé dans la requête");

  // ── Bilan du pilote, calculé comme l'écran le fait
  const rows = await db.opportunity.findMany({ orderBy: { detectedAt: "asc" } });
  const report = adviceReport(rows.map((r) => ({
    state: r.analysisState,
    answerMs: typeof r.analysis?.answerMs === "number" ? r.analysis.answerMs : null,
    lateMs: typeof r.analysis?.lateMs === "number" ? r.analysis.lateMs : null,
  })));
  assert.deepEqual(report, {
    events: 9, given: 3,
    avoided: { local: 1, filter: 1, lateStart: 0, dayLimit: 1, monthLimit: 1 },
    failed: { timeout: 1, error: 1 }, lateAnswers: 1, pending: 0,
    answer: { n: 3, median: 1200, p95: 1200 },
  });
  // Délai de l'alerte (transaction → acceptation par Discord), identique quel que soit le sort de l'avis
  const deliveries = await db.opportunityDelivery.findMany({ where: { channel: "discord", status: "ACCEPTED" }, include: { opportunity: true } });
  const alertMs = new Map(deliveries.map((d) => [d.opportunity.symbol, d.acceptedAt.getTime() - d.opportunity.tickAt.getTime()]));
  assert.deepEqual([...new Set(alertMs.values())], [60_010], "l'alerte part à la confirmation, avis ou pas");
  console.log("Bilan sur 9 événements synthétiques (délais sur l'horloge simulée)");
  for (const r of rows) {
    const who = r.userId ? "privée " : "commune";
    const answer = typeof r.analysis?.answerMs === "number" ? `${r.analysis.answerMs} ms` : "—";
    const alert = r.userId ? "ses propres canaux" : alertMs.has(r.symbol) ? `${alertMs.get(r.symbol)} ms` : "non envoyée";
    console.log(`  ${r.symbol.padEnd(5)} ${who}  avis ${r.analysisState.padEnd(11)} délai de l'avis ${answer.padEnd(8)} alerte ${alert}${r.analysis?.lateMs ? " · réponse tardive non retenue" : ""}`);
  }
  console.log(`  avis rendus ${report.given} · appels évités ${Object.values(report.avoided).reduce((a, b) => a + b, 0)} · tentatives sans avis ${report.failed.timeout + report.failed.error} · appels au modèle ${modelCalls.length}`);
  console.log("OK · requête partagée, filtre défavorable, alerte privée, règle gérée sans boucle, délai dépassé et réponse tardive, panne, plafond du jour, plafond du mois, mode non choisi, second message séparé, alerte jamais retardée, mesure inchangée");
} finally {
  for (const release of hung) release();
  await sleep(700);
  await db?.$disconnect();
  await test.end();
  await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  await admin.end();
}
