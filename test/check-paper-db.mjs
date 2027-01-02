// Portefeuille simulé des idées IA, de bout en bout sur une base éphémère :
// décision, délai des cotations, achat au prix vendeur, sorties automatiques,
// revente au prix acheteur, relevé du soir, faillite, journal non modifiable.
// Exécution locale volontaire, hors CI (il faut PostgreSQL et les dépendances) :
// TEST_ENV_FILE=<fichier avec DATABASE_URL locale> node --conditions=react-server \
//   --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/check-paper-db.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { parse } from "dotenv";
import pg from "pg";

const url = new URL(parse(readFileSync(process.env.TEST_ENV_FILE ?? ".env")).DATABASE_URL);
assert.ok(["localhost", "127.0.0.1"].includes(url.hostname), "base locale seulement");
const name = "paper_test_" + randomBytes(10).toString("hex");
const admin = new pg.Client({ connectionString: url.toString() });
await admin.connect();
await admin.query(`CREATE DATABASE "${name}"`);
url.pathname = "/" + name;
const test = new pg.Client({ connectionString: url.toString() });
let db;

// ── Marché factice : ce que « Yahoo » répondrait à l'instant voulu ──
const epoch = (day) => Date.parse(`${day}T00:00:00Z`) / 1000;
const EXPIRATIONS = ["2027-01-01", "2027-01-08", "2027-01-15"].map(epoch);
const market = { timeMs: 0, spot: {}, quotes: {} }; // quotes["NVDA|C|155"] = [bid, ask]
const occ = (sym, exp, right, strike) =>
  `${sym}${new Date(exp * 1000).toISOString().slice(2, 10).replace(/-/g, "")}${right}${String(strike * 1000).padStart(8, "0")}`;
const chainCalls = [];
let missingCandle;
let repairs = 0;
globalThis.fetch = async (target) => {
  const u = new URL(String(target));
  if (missingCandle && u.pathname.endsWith("/chart/SPY")) {
    repairs++;
    const b = missingCandle;
    return Response.json({chart:{result:[{timestamp:[b.t/1000],indicators:{quote:[
      {open:[b.o],high:[b.h],low:[b.l],close:[b.c],volume:[b.v]}
    ]}}]}});
  }
  if (u.hostname === "fc.yahoo.com") return new Response("", { headers: { "set-cookie": "A1=essai; Path=/" } });
  if (u.pathname.endsWith("/getcrumb")) return new Response("crumbessai");
  if (u.pathname.startsWith("/v7/finance/options/")) {
    const sym = u.pathname.split("/").pop();
    const exp = Number(u.searchParams.get("date")) || EXPIRATIONS[0];
    chainCalls.push(`${sym}|${exp}`);
    // Cinq prix d'exercice de 5 en 5 autour du cours
    const center = Math.round(market.spot[sym] / 5) * 5;
    const legs = (right) =>
      [-10, -5, 0, 5, 10].map((step) => {
        const strike = center + step;
        const [bid, ask] = market.quotes[`${sym}|${right}|${strike}`] ?? [1, 1.1];
        return { contractSymbol: occ(sym, exp, right, strike), strike, bid, ask, contractSize: "REGULAR", currency: "USD", impliedVolatility: 0.4, openInterest: 100, volume: 10 };
      });
    return Response.json({
      optionChain: { result: [{ expirationDates: EXPIRATIONS, quote: { regularMarketPrice: market.spot[sym], regularMarketTime: market.timeMs / 1000 }, options: [{ expirationDate: exp, calls: legs("C"), puts: legs("P") }] }] },
    });
  }
  return new Response("", { status: 500 }); // change, cotations : indisponibles dans l'essai
};

try {
  await test.connect();
  for (const dir of readdirSync("prisma/migrations").filter((d) => /^\d/.test(d)).sort()) {
    if (dir === "20261230150000_idea_tracking") {
      await test.query(`INSERT INTO app.idea_runs(day,provider,model,prompt_version,status)
        VALUES ('2026-12-29','claude','test',4,'DONE');
        INSERT INTO app.ideas(id,provider,run_day,symbol,direction,entry_level,target_spot,stop_spot,valid_until,thesis,spot_at_creation,created_at)
        VALUES ('old','claude','2026-12-29','SPY','CALL',740,745,735,'2026-12-29','test',739,'2026-12-29 12:30:00')`);
    }
    await test.query(readFileSync(`prisma/migrations/${dir}/migration.sql`, "utf8"));
  }
  Object.assign(process.env, { DATABASE_URL: url.toString(), APP_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("../src/generated/prisma/client.ts");
  db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  globalThis.prisma = db;
  const { recordDecision, promptBlock, paperSymbols } = await import("../src/lib/paper/store.ts");
  const { runPaperTick } = await import("../src/lib/paper/job.ts");
  const { quoteCache } = await import("../src/lib/marketdata/quote-cache.ts");

  // Mardi 29 déc. 2026, heure de New York (UTC−5)
  const at = (hhmm) => Date.parse(`2026-12-29T${hhmm}:00-05:00`);
  const spot = (symbol, last, ts) => quoteCache.set({ symbol, last, ts, delayed: false, source: "essai" });
  const tick = async (hhmm, { chainTime = hhmm, nvda } = {}) => {
    market.timeMs = at(chainTime);
    if (nvda !== undefined) {
      market.spot.NVDA = nvda;
      spot("NVDA", nvda, at(hhmm));
    }
    spot("SPY", market.spot.SPY, at(hhmm));
    await runPaperTick(at(hhmm));
  };
  const money = async (provider) => {
    const p = await db.paperPortfolio.findFirst({ where: { provider, endedAt: null } });
    const fills = await db.paperFill.findMany({ where: { portfolioId: p.id, outcome: "EXECUTED" } });
    return Number(p.startCash) + fills.reduce((s, f) => s + Number(f.cashDelta), 0);
  };
  const fillsOf = (provider) => db.paperFill.findMany({ where: { portfolio: { provider } }, orderBy: { filledAt: "asc" }, include: { order: true } });
  const lastClose = new Map([["NVDA", 150], ["AMD", 120], ["SPY", 740]]);
  Object.assign(market.spot, { NVDA: 151, AMD: 120, SPY: 740 });
  const buy = (patch) => ({ symbol: "NVDA", right: "CALL", expiryDays: 5, moneyness: "OTM1", contracts: 2, stopSpot: 144, targetSpot: 160, exitDays: 5, reason: "essai", ...patch });

  await db.user.create({data:{id:"notices",email:"notices@example.invalid",aiIdeas:true}});
  await runPaperTick(at("08:10"));
  await runPaperTick(at("08:11"));
  assert.equal(await db.paperPortfolio.count(),2);
  assert.equal(await db.paperOrder.count(),0);
  // ── 08:30 : décisions du matin ──
  const claude = await recordDecision({
    provider: "claude", day: "2026-12-29", decidedAt: at("08:30"), lastClose, closes: [],
    opens: [buy({}), buy({ symbol: "AMD", moneyness: "ATM", contracts: 1, stopSpot: 115, targetSpot: 130 }), buy({ symbol: "GME" })],
  });
  assert.deepEqual(claude, { kept: 2, rejected: 1 });
  await recordDecision({ provider: "codex", day: "2026-12-29", decidedAt: at("08:31"), lastClose, closes: [], opens: [buy({ moneyness: "ATM", contracts: 3, stopSpot: 149, targetSpot: 170, exitDays: 2 })] });
  assert.deepEqual(await recordDecision({ provider: "claude", day: "2026-12-29", decidedAt: at("08:40"), lastClose, closes: [], opens: [buy({ symbol: "SPY", stopSpot: 730, targetSpot: 760 })] }), { kept: 0, rejected: 0 }, "un seul dépôt par jour");
  const life = await db.paperPortfolio.findFirst({ where: { provider: "claude" } });
  assert.equal(Number(life.startCash), 1000, "change indisponible : conversion à parité, écrite");
  assert.equal(Number(life.startFx), 1);
  assert.equal(await db.paperOrder.count({ where: { rejected: "titre hors de la liste suivie" } }), 1);
  assert.deepEqual((await paperSymbols()).sort(), ["AMD", "NVDA"]);

  // Cotations de la journée : AMD n'a jamais de prix acheteur
  market.quotes["AMD|C|120"] = [null, 2];
  market.quotes["NVDA|C|155"] = [3.0, 3.2];
  market.quotes["NVDA|C|150"] = [3.1, 3.3];

  // ── 09:40 : séance ouverte depuis 10 minutes, trop tôt ──
  await tick("09:40", { nvda: 151 });
  assert.equal(await db.paperFill.count(), 0, "pas d'exécution avant 9 h 50");
  // ── 09:55 : assez tard, mais la cotation servie date de la veille ──
  market.timeMs = Date.parse("2026-12-28T16:00:00-05:00");
  spot("SPY", 740, at("09:55"));
  await runPaperTick(at("09:55"));
  assert.equal(await db.paperFill.count(), 0, "une cotation antérieure à la séance n'exécute rien");

  // ── 10:05 : cotation de 10:04, postérieure aux décisions ──
  await tick("10:05", { chainTime: "10:04", nvda: 151.9 });
  await tick("10:05", { chainTime: "10:04", nvda: 151.9 }); // rejoué : rien de plus
  let c = await fillsOf("claude");
  assert.equal(c.length, 1);
  assert.equal(c[0].contract, "NVDA270108C00155000", "échéance à 5 jours au moins, un rang hors de la monnaie");
  assert.deepEqual([c[0].contracts, Number(c[0].price), Number(c[0].fees), Number(c[0].cashDelta)], [2, 3.2, 1.3, -641.3]);
  assert.equal(c[0].quoteAt.getTime(), at("10:04"));
  assert.ok(c[0].quoteAt > c[0].order.decidedAt, "le prix retenu est postérieur à la décision");
  let x = await fillsOf("codex");
  // 3 contrats à 3,30 : 990 $ + 1,95 $ de frais = 991,95 $ ; il reste 8,05 $
  assert.deepEqual([x[0].contract, x[0].contracts, Number(x[0].cashDelta)], ["NVDA270108C00150000", 3, -991.95]);
  assert.equal(Number((await db.paperPortfolio.findFirst({ where: { provider: "claude" } })).spyShares), 1.351351, "référence : 1 000 $ de SPY à 740");
  // Repère stable montré au modèle : le code de la position, pas un numéro d'ordre
  const { signalCode } = await import("../src/lib/notify/reference.ts");
  const nvdaRef = signalCode("paper:" + c[0].id);
  assert.match(await promptBlock("claude"), new RegExp(`- ${nvdaRef} : 2 CALL NVDA 155 `));

  // Un cours antérieur à l’achat ne peut pas déclencher une sortie.
  quoteCache.set({symbol:"NVDA", last:161, ts:at("10:03"), delayed:true,source:"essai"});
  await runPaperTick(at("10:12"));
  assert.equal(await db.paperOrder.count({where:{action:"CLOSE"}}),0);
  // ── 11:00 : NVDA atteint l'objectif de Claude ; la revente attend sa cotation ──
  quoteCache.set({symbol:"NVDA",last:160.2,ts:at("10:45"),delayed:true,source:"essai"});
  await runPaperTick(at("11:00"));
  const exit = await db.paperOrder.findFirst({ where: { origin: "TARGET" } });
  assert.equal(exit.decidedAt.getTime(), at("11:00"));
  await tick("11:10", { chainTime: "11:09", nvda: 160.4 });
  assert.equal((await fillsOf("claude")).length, 1, "pas de revente avant 11 h 20");
  market.quotes["NVDA|C|155"] = [6.1, 6.4];
  await tick("11:21", { chainTime: "11:20", nvda: 160.4 });
  c = await fillsOf("claude");
  // 2 contrats revendus 6,10 : 1 220 $ − 1,30 $ = 1 218,70 $
  assert.deepEqual([Number(c[1].price), Number(c[1].cashDelta), c[1].closesFillId], [6.1, 1218.7, c[0].id]);
  assert.equal((await money("claude")).toFixed(2), "1577.40");

  // ── 12:00 : NVDA casse le stop de Codex ; revendu à 12:21 presque sans valeur ──
  await tick("12:00", { nvda: 148.5 });
  assert.equal((await db.paperOrder.findFirst({ where: { origin: "STOP" } })).decidedAt.getTime(), at("12:00"));
  market.quotes["NVDA|C|150"] = [0.02, 0.05];
  await tick("12:21", { chainTime: "12:20", nvda: 148.4 });
  x = await fillsOf("codex");
  // 3 × 0,02 × 100 = 6 $ − 1,95 $ = 4,05 $ ; trésorerie 8,05 + 4,05 = 12,10 $
  assert.equal(Number(x[1].cashDelta), 4.05);
  assert.equal((await money("codex")).toFixed(2), "12.10");

  // ── 16:25 : après la clôture, l'achat AMD jamais coté est clos, puis le relevé ──
  market.spot.SPY = 745;
  await tick("16:25", { chainTime: "16:00", nvda: 149 });
  const amd = (await fillsOf("claude")).find((f) => f.order.symbol === "AMD");
  assert.deepEqual([amd.outcome, amd.note], ["UNFILLED", "séance terminée sans cotation exploitable"]);
  const marks = await db.paperMark.findMany({ orderBy: { equity: "desc" } });
  // SPY : 1,351351 part × 745 = 1 006,76 $
  assert.deepEqual(marks.map((m) => [Number(m.equity), Number(m.spyEquity)]), [[1577.4, 1006.76], [12.1, 1006.76]]);
  // Au passage suivant, la nouvelle vie de Codex reçoit son relevé de départ ; rien d'autre ne s'ajoute
  await tick("16:30", { chainTime: "16:00", nvda: 149 });
  await tick("16:36", { chainTime: "16:00", nvda: 149 });
  const perLife = await db.paperMark.groupBy({ by: ["portfolioId"], _count: true });
  assert.deepEqual(perLife.map((g) => g._count), [1, 1, 1], "un seul relevé par jour et par vie");

  // ── Faillite de Codex : la vie 1 reste, la vie 2 repart du capital ──
  const lives = await db.paperPortfolio.findMany({ where: { provider: "codex" }, orderBy: { life: "asc" } });
  assert.deepEqual(lives.map((l) => [l.life, l.endReason, Number(l.startCash)]), [[1, "faillite", 1000], [2, null, 1000]]);
  assert.match(await promptBlock("codex"), /vie n° 2 \(1 faillite avant celle-ci\)/);
  assert.match(await promptBlock("claude"), /trésorerie 1577\.40 \$/);

  const { getPaperViews, paperHealth } = await import("../src/lib/paper/queries.ts");
  const [first, second] = await paperHealth();
  assert.deepEqual([first.closed, first.unfilled, first.rejected, second.life], [1, 1, 1, 2]);
  const [claudeView, codex] = await getPaperViews();
  assert.deepEqual(claudeView.realized, { closed: 1, wins: 1, losses: 0, netCents: 57740 });
  assert.equal(claudeView.drawdown, 0);
  assert.equal(codex.realized.closed, 0);
  assert.deepEqual(codex.management[0].stats, { closed: 1, wins: 0, losses: 1, netCents: -98790 });
  assert.equal(codex.management[0].lives, 2);
  assert.equal(codex.pastLives[0].lastEquity, 12.1);
  assert.equal(codex.bankruptcies, 1);

  // Clôture IA d'une position soldée entre la consigne et la réponse : écartée, jamais reportée ailleurs
  assert.deepEqual(await recordDecision({ provider: "claude", day: "2026-12-30", decidedAt: at("08:30") + 86400000, lastClose, opens: [], closes: [{ position: nvdaRef, reason: "prendre le gain" }] }), { kept: 0, rejected: 1 });
  assert.equal((await db.paperOrder.findFirst({ where: { runDay: "2026-12-30", action: "CLOSE" } })).rejected, "repère de position inconnu ou position déjà soldée");

  // Idée précédente rejouée et nouvelle idée suivie, sans ordre libre associé.
  const { trackIdeas } = await import("../src/lib/ideas/tracking.ts");
  const { ideaScores } = await import("../src/lib/ideas/score-query.ts");
  const { saveIntradayBars } = await import("../src/lib/marketdata/intraday-store.ts");
  const old = await db.idea.findUniqueOrThrow({ where: { id: "old" } });
  await db.idea.create({ data: { ...old, id: "new" } });
  await db.ideaTracking.create({ data: { ideaId: "new", version: 2, origin: "LIVE" } });
  const candles = Array.from({length: 6}, (_, i) => ({
    t: at("09:30") + i * 300000, o: 739, h: i === 5 ? 746 : 741, l: 738, c: 740, v: 300,
  }));
  await db.idea.create({ data: { ...old, id: "today" } });
  await db.ideaTracking.create({ data: { ideaId: "today", origin: "LIVE", version: 1 } });
  missingCandle = candles[1];
  await saveIntradayBars("SPY", "5m", candles.filter(b=>b!==missingCandle));
  EXPIRATIONS.push(epoch("2027-01-29"));
  market.spot.SPY = 740;
  market.quotes["SPY|C|740"] = [1.95, 2];
  market.timeMs = at("09:40");
  const read = () => db.ideaTracking.findUniqueOrThrow({ where: { ideaId: "new" } });
  const clock = Date.now;
  try {
    // Le transport Yahoo partagé conserve son horloge réelle pour la récupération.
    await trackIdeas(at("09:54"));
    assert.equal((await read()).optionState, "WAITING");
    Date.now = () => at("09:55");
    await Promise.all([trackIdeas(),trackIdeas()]);
    const opened = await read();
    assert.deepEqual([opened.state, opened.optionState, Number(opened.buyAsk), opened.expiry], ["OPEN","OPEN",2,"2027-01-29"]);
    Date.now = () => at("10:20");
    market.timeMs = at("10:05");
    market.spot.SPY = 746;
    market.quotes["SPY|C|740"] = [3,3.05];
    await trackIdeas();
    await trackIdeas();
    const closed = await read();
    assert.deepEqual([closed.state,closed.optionState,Number(closed.sellBid),Number(closed.optionNet)],["TARGET","CLOSED",3,98]);
    const scores = await ideaScores();
    const { sendIdeaDigests } = await import("../src/lib/ideas/digest-job.ts");
    await db.user.create({data:{id:"digest",email:"digest@example.invalid",aiIdeas:true}});
    // Discord seul, comme l'utilisateur réel : le bilan doit lui parvenir
    await db.notificationChannel.create({data:{userId:"digest",type:"DISCORD",configEncrypted:"mock"}});
    const messages = [];
    const collect = async (...args) => {messages.push(args);return {discord:{ok:true}};};
    const digest = () => sendIdeaDigests(at("17:05"), collect);
    await digest();
    assert.equal(messages.length,0);
    await db.user.update({where:{id:"digest"},data:{ideaDigest:true}});
    await sendIdeaDigests(at("16:59"),collect);
    assert.equal(messages.length,0);
    await Promise.all([digest(),digest()]);
    await digest();
    // Un envoi par canal, chacun avec son texte borné (Discord : 2 000 caractères au plus)
    assert.equal(messages.length,2);
    assert.deepEqual(messages.map(m=>[m[1],m[3]]),[[{telegram:true,discord:false},"ideas"],[{telegram:false,discord:true},"ideas"]]);
    assert.ok(messages[1][2].length <= 2000);
    assert.equal(messages[1][2].match(/SPY/g).length,2,"aucun rejeu dans le bilan");
    assert.equal(repairs,1);
    assert.equal(scores.summary.length,3);
    const today = await db.ideaTracking.findUniqueOrThrow({where:{ideaId:"today"}});
    assert.deepEqual([today.version,today.state,today.optionState,Number(today.optionNet)],[1,"TARGET","CLOSED",98]);
    assert.deepEqual(await db.idea.findUniqueOrThrow({where:{id:"today"}}),{...old,id:"today"});
    assert.equal(scores.summary.find(r=>r.origin==="LIVE").options.mean,98);
    assert.equal(scores.summary.find(r=>r.origin==="BACKFILL").options,null);
  } finally { Date.now = clock; }

  // Le webhook est factice. Aucun trafic extérieur.
  process.env.ALLOWED_EMAILS = "notices@example.invalid";
  process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  const {seal} = await import("../src/lib/crypto/index.ts");
  const {notice,drainNotices} = await import("../src/lib/notify/follow.ts");
  const {positionNotices} = await import("../src/lib/notify/position-job.ts");
  const hook = "https://discord.invalid/api/webhooks/1/test";
  await db.notificationChannel.create({data:{userId:"notices",type:"DISCORD",configEncrypted:seal(JSON.stringify({webhookUrl:hook}))}});
  const marketFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (target,init) => {
    if (!String(target).startsWith(hook)) return marketFetch(target);
    assert.ok(String(target).startsWith(hook));
    if (!init.method) return Response.json({guild_id:"42"});
    const body = JSON.parse(init.body);
    assert.deepEqual(body.allowed_mentions,{parse:[]});
    calls.push({method:init.method,card:body.embeds[0]});
    return Response.json({id:String(calls.length),channel_id:"12"});
  };
  const sampleCard = {title:"TSLA",description:"Contrat 1",color:1,footer:{text:"test"},timestamp:new Date().toISOString()};
  await db.radarSubscription.create({data:{userId:"notices",discord:true,telegram:false}});
  const send = stage => notice("notices","radar:abc",stage,{...sampleCard,title:stage});
  await Promise.all([send("OPEN"),send("OPEN")]);
  await send("UP20");
  await send("CLOSE");
  await send("CLOSE");
  assert.deepEqual(calls.map(c=>c.method),["POST","POST","PATCH","POST","PATCH"]);
  assert.ok(calls[3].card.description.includes("https://discord.com/channels/42/12/1"));
  assert.match(calls[4].card.description,/CLOSE/);
  await db.notificationRoute.create({data:{userId:"notices",category:"radar",mode:"OFF"}});
  await send("UP50");
  assert.equal(calls.length,5);
  await positionNotices(at("10:10"));
  await positionNotices(at("11:30"));
  assert.ok(calls.some(c=>c.card.title.startsWith("CLOSE") && c.card.description.includes("net")));
  const before = calls.length;
  await positionNotices(at("11:30"));
  assert.equal(calls.length,before);
  await db.notificationRoute.deleteMany({where:{userId:"notices"}});
  const {watchRadar} = await import("../src/lib/radar/watch-job.ts");
  const expiry = "2027-01-08", contract = occ("NVDA",epoch(expiry),"C",150);
  await db.radarWatch.create({data:{signalId:"follow",symbol:"NVDA",contract,expiry,right:"CALL",
    strike:"150",ask:"2",invalid:"145",started:new Date(at("10:00"))}});
  await notice("notices","radar:follow","OPEN",sampleCard);
  try {
    market.spot.NVDA = 150;
    // Chaîne encore datée d'avant le signal (retard Yahoo) : ni entrée ni carte
    market.quotes["NVDA|C|150"] = [1.40,1.45];
    market.timeMs = at("09:58");
    Date.now = () => at("10:13");
    const quiet = calls.length;
    await watchRadar(Date.now());
    assert.equal(calls.length,quiet);
    assert.equal((await db.radarWatch.findUniqueOrThrow({where:{signalId:"follow"}})).entryAsk,null);
    // Première chaîne datée après le signal : entrée au vendeur, 2 $
    market.quotes["NVDA|C|150"] = [1.95,2];
    market.timeMs = at("10:01");
    Date.now = () => at("10:16");
    await watchRadar(Date.now());
    const entered = await db.radarWatch.findUniqueOrThrow({where:{signalId:"follow"}});
    assert.deepEqual([Number(entered.entryAsk),entered.entryAt.getTime()],[2,at("10:01")]);
    assert.equal(calls.length,quiet,"pas de palier à l'entrée");
    market.quotes["NVDA|C|150"] = [2.50,2.55];
    market.timeMs = at("10:05");
    Date.now = () => at("10:20");
    await watchRadar(Date.now());
    assert.match(calls.at(-2).card.title,/UPDATE 🟢 \+25 %/);
    const refCode = calls.at(-2).card.footer.text.split(" ")[0];
    assert.match(refCode,/^#R-/);
    assert.ok(calls.at(-1).card.footer.text.startsWith(refCode));
    const total = calls.length;
    await watchRadar(Date.now());
    assert.equal(calls.length,total);
    assert.equal(Number((await db.radarWatch.findUniqueOrThrow({where:{signalId:"follow"}})).entryBid),1.95);
    market.timeMs = at("10:10");
    // 0,95 = −51 % depuis l'acheteur d'entrée (1,95) ; 1,00 n'en serait que −49 %
    market.quotes["NVDA|C|150"] = [0.95,1];
    Date.now = () => at("10:25");
    await watchRadar(Date.now());
    assert.match(calls.at(-2).card.title,/UPDATE 🔴 -50 %/);
    assert.match(calls.at(-2).card.description,/Palier mesuré depuis l’acheteur à l’entrée \(1,95 \$\)/);
    market.timeMs = at("10:15");
    market.quotes["NVDA|C|150"] = [1.50,1.55];
    Date.now = () => at("10:30");
    await watchRadar(Date.now());
    assert.equal(calls.length,total+2,"aucun palier inférieur au rebond");
    market.timeMs = at("11:00");
    market.quotes["NVDA|C|150"] = [1.50,1.55];
    Date.now = () => at("11:15");
    await watchRadar(Date.now());
    assert.match(calls.at(-2).card.title,/CLOSE/);
    assert.match(calls.at(-2).card.description,/-25 %/);
    assert.equal((await db.radarWatch.findUniqueOrThrow({where:{signalId:"follow"}})).outcome,"TIME");
    // Stop observé sans acheteur, puis rebond du sous-jacent. Le stop reste acquis.
    await db.radarWatch.create({data:{signalId:"stop",symbol:"NVDA",contract,expiry,right:"CALL",
      strike:"150",ask:"2",invalid:"149",started:new Date(at("11:10"))}});
    await notice("notices","radar:stop","OPEN",sampleCard);
    market.spot.NVDA = 148;
    market.quotes["NVDA|C|150"] = [null,1.3];
    market.timeMs = at("11:12");
    Date.now = () => at("11:27");
    await watchRadar(Date.now());
    const held = await db.radarWatch.findUniqueOrThrow({where:{signalId:"stop"}});
    assert.equal(held.stopAt.getTime(),at("11:12"));
    assert.equal(held.outcome,null);
    market.spot.NVDA = 151;
    market.quotes["NVDA|C|150"] = [1.50,1.55];
    market.timeMs = at("11:14");
    Date.now = () => at("11:29");
    await watchRadar(Date.now());
    assert.match(calls.at(-2).card.description,/Invalidation observée/);
    assert.equal((await db.radarWatch.findUniqueOrThrow({where:{signalId:"stop"}})).outcome,"STOP");
  } finally { Date.now=clock; }
  // Reprise après coupure entre mesure et publication. Un POST incertain reste sans doublon.
  const sourceNotice = await db.discordNotice.findFirstOrThrow({where:{ref:"radar:follow",stage:"OPEN"}});
  const ready = {userId:"notices",ref:"radar:recovery",stage:"OPEN",route:sourceNotice.route,card:sampleCard};
  await db.discordNotice.create({data:{...ready,status:"READY"}});
  await db.discordNotice.create({data:{...ready,ref:"radar:uncertain",status:"PENDING",retryAt:new Date(0)}});
  const totalPosts = calls.length;
  await Promise.all([drainNotices(),drainNotices()]);
  assert.equal(calls.length,totalPosts+1);
  assert.equal((await db.discordNotice.findFirstOrThrow({where:{ref:"radar:uncertain"}})).status,"UNKNOWN");
  const discordFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("",{status:429,headers:{"retry-after":"70"}});
  await notice("notices","radar:quota","OPEN",sampleCard);
  const quota = await db.discordNotice.findFirstOrThrow({where:{ref:"radar:quota"}});
  assert.equal(quota.status,"READY");
  assert.ok(quota.retryAt.getTime()>Date.now()+60000);
  globalThis.fetch = discordFetch;
  await db.discordNotice.updateMany({where:{ref:"radar:quota"},data:{retryAt:new Date(0)}});
  await drainNotices();
  assert.equal(calls.length,totalPosts+2);
  // Échéance manquée. Seule la clôture du jour exact est admissible.
  const expOrder = await db.paperOrder.create({data:{portfolioId:life.id,decidedAt:new Date(at("09:00")),
    action:"OPEN",origin:"AI",runDay:"2026-12-29",symbol:"NVDA",right:"CALL",
    stopSpot:"140",targetSpot:"200",exitBy:"2026-12-29",contracts:1}});
  const expired = await db.paperFill.create({data:{portfolioId:life.id,orderId:expOrder.id,outcome:"EXECUTED",
    filledAt:new Date(at("11:00")),contract:"NVDA261229C00150000",expiry:"2026-12-29",strike:"150",
    right:"CALL",contracts:1,price:"2",cashDelta:"-201"}});
  globalThis.fetch = async target => {
    assert.match(String(target),/chart\/NVDA/);
    return Response.json({chart:{result:[{timestamp:[at("09:30")/1000,(at("09:30")+86400000)/1000],
      indicators:{quote:[{close:[153,180]}]}}]}});
  };
  spot("NVDA",180,at("10:00")+86400000);
  await runPaperTick(at("10:00")+86400000);
  const settled = await db.paperFill.findUniqueOrThrow({where:{closesFillId:expired.id}});
  assert.equal(Number(settled.price),3);
  assert.equal(settled.quoteAt.getTime(),at("16:00"));

  // ── v2 : achat non passé quand le titre a déjà atteint l'objectif à l'heure de la cotation ──
  globalThis.fetch = marketFetch;
  const day2 = (hhmm) => at(hhmm) + 86400000;
  const late = await db.paperOrder.create({data:{portfolioId:life.id,decidedAt:new Date(day2("08:30")),
    action:"OPEN",origin:"AI",runDay:"2026-12-30",symbol:"AMD",right:"CALL",expiryDays:5,moneyness:"ATM",
    contracts:1,stopSpot:"115",targetSpot:"121.2",exitBy:"2026-12-30"}});
  market.spot.AMD = 121.8; // ouverture au-dessus de l'objectif (+1 % sur 120)
  market.quotes["AMD|C|120"] = [2.4, 2.5];
  market.timeMs = day2("10:04");
  spot("SPY", 740, day2("10:05"));
  spot("AMD", 121.8, day2("10:05"));
  await runPaperTick(day2("10:05"));
  const skipped = await db.paperFill.findUniqueOrThrow({where:{orderId:late.id}});
  assert.equal(skipped.outcome,"UNFILLED");
  assert.match(skipped.note,/objectif déjà atteint par le titre à l'heure de la cotation \(121\.80 \$\)/);
  assert.equal(await db.paperOrder.count({where:{origin:"TARGET",symbol:"AMD"}}),0,"aucune revente « objectif atteint » à perte");

  // ── Vie d'une version antérieure : plus d'achat, fermée une fois soldée et relevée ──
  const v1Life = await db.paperPortfolio.create({data:{provider:"codex",life:3,version:1,startCash:"1000",startFx:"1"}});
  const oldOrder = await db.paperOrder.create({data:{portfolioId:v1Life.id,decidedAt:new Date(day2("08:31")),
    action:"OPEN",origin:"AI",runDay:"2026-12-30",symbol:"NVDA",right:"CALL",expiryDays:5,moneyness:"ATM",
    contracts:1,stopSpot:"100",targetSpot:"300",exitBy:"2026-12-30"}});
  assert.equal((await db.paperPortfolio.findFirst({where:{provider:"codex",endedAt:null,version:2}})).life,2);
  assert.match(await promptBlock("codex"), /version antérieure des règles se solde de lui-même/);
  market.timeMs = day2("10:09");
  spot("SPY", 740, day2("10:10"));
  await runPaperTick(day2("10:10"));
  const refused = await db.paperFill.findUniqueOrThrow({where:{orderId:oldOrder.id}});
  assert.deepEqual([refused.outcome, refused.note],["UNFILLED","règles d'exécution remplacées (v2) : cette vie ne prend plus d'achat"]);
  assert.equal((await db.paperPortfolio.findUniqueOrThrow({where:{id:v1Life.id}})).endedAt,null,"pas fermée avant le relevé du soir");
  market.spot.SPY = 741;
  market.timeMs = day2("16:00");
  spot("SPY", 741, day2("16:20"));
  await runPaperTick(day2("16:25"));
  const retired = await db.paperPortfolio.findUniqueOrThrow({where:{id:v1Life.id}});
  assert.equal(retired.endReason,"règles remplacées");
  assert.equal(Number((await db.paperMark.findFirst({where:{portfolioId:v1Life.id}})).equity),1000);
  const [, codexAfter] = await getPaperViews();
  assert.equal(codexAfter.bankruptcies,1,"une vie fermée par changement de règles n'est pas une faillite");
  assert.deepEqual(codexAfter.management.map(m=>[m.version,m.lives]),[[2,2],[1,1]],"résultats v1 et v2 séparés");
  assert.equal(codexAfter.pastLives.at(-1).endReason,"règles remplacées");
  // ── Le journal ne se réécrit pas ──
  await assert.rejects(db.paperFill.update({ where: { id: c[0].id }, data: { price: "0.01" } }), /ajout seul/);
  await assert.rejects(db.paperOrder.delete({ where: { id: exit.id } }), /ajout seul/);
  await assert.rejects(db.paperMark.deleteMany({}), /ajout seul/);
  await assert.rejects(db.paperPortfolio.update({ where: { id: life.id }, data: { startCash: "5000" } }), /ne se réécrit pas/);

  console.log(`OK · ${chainCalls.length} lectures de chaîne simulées · délai des cotations, achat, objectif, stop, ordre non exécuté, relevé, faillite, journal en ajout seul`);
} finally {
  await db?.$disconnect();
  await test.end();
  // PAPER_TEST_KEEP=1 : garder la base pour regarder les écrans sur ces données
  if (process.env.PAPER_TEST_KEEP === "1") console.log(`base conservée : ${name}`);
  else await admin.query(`DROP DATABASE "${name}"`);
  await admin.end();
}
