// Essai hors ligne du lanceur en mode « specialists » : fausse application, fausses lignes de commande.
// Aucun modèle n'est appelé. Prouve que chaque auteur sert SA file sans attendre l'autre.
// usage : node infra/ai-runner/test_specialists.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = await mkdtemp(path.join(tmpdir(), "ai-runner-specialists-"));
// Garde-fou : les fausses commandes ne vivent et n'écrivent que dans le dossier temporaire
assert.ok((await realpath(bin)).startsWith(await realpath(tmpdir())), "dossier d'essai hors du dossier temporaire");
const OPINION = { decision: "SUIVRE", reason: "Cassure nette.", risk: "Repli.", facts: ["S"] };
const ACCOUNT = "titulaire@example.invalid";

// Fausse commande : note ce qu'elle reçoit, attend le délai demandé, répond selon son mode.
const record = `
const fs = require("node:fs"), path = require("node:path");
const name = path.basename(process.argv[1]);
const file = (suffix) => path.join(__dirname, name + suffix);
const read = (suffix, fallback) => (fs.existsSync(file(suffix)) ? fs.readFileSync(file(suffix), "utf8").trim() : fallback);
if (process.argv.slice(2, 4).join(" ") === (name === "claude" ? "auth status" : "login status")) {
  console.log("Connecté : ${ACCOUNT}");
  process.exit(read(".login", "ok") === "ok" ? 0 : 1);
}
const input = fs.readFileSync(0, "utf8");
fs.appendFileSync(file(".log"), JSON.stringify({ args: process.argv.slice(2), input, env: Object.keys(process.env), at: Date.now() }) + "\\n");
const mode = read(".mode", "ok");
const wait = Number(read(".delay", "0"));
if (wait) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
`;
await writeFile(path.join(bin, "claude"), `#!/usr/bin/env node
${record}
if (mode === "ok") console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: ${JSON.stringify(OPINION)},
  usage: { input_tokens: 1700, cache_creation_input_tokens: 0, cache_read_input_tokens: 100, output_tokens: 60 },
  modelUsage: { "grand-modele": { outputTokens: 60 } } }));
else if (mode === "prose") console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false,
  result: "Le crédit d'impôt de Tesla prend fin, usage limit des bornes en hausse : je suivrais le signal." }));
else console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" }));
`);
await writeFile(path.join(bin, "codex"), `#!/usr/bin/env node
${record}
// Jamais d'écriture sans -o explicite : indexOf vaudrait -1 et la cible serait argv[0], l'exécutable Node lui-même.
const at = process.argv.indexOf("-o");
const out = at > 1 ? path.resolve(process.argv[at + 1] ?? "") : "";
const tmp = require("node:os").tmpdir();
const inTmp = (dir) => out.startsWith(dir + path.sep);
if (!out || !(inTmp(tmp) || inTmp(fs.realpathSync(tmp)))) {
  console.error("fausse commande codex : -o absent ou hors du dossier temporaire, rien n'est écrit");
  process.exit(64);
}
if (mode === "ok" || mode === "hiccup") {
  // « hiccup » : un évènement d'erreur passager, puis le tour aboutit
  if (mode === "hiccup") console.log(JSON.stringify({ type: "error", message: "stream disconnected, retrying (429)" }));
  console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1900, output_tokens: 55 } }));
  fs.writeFileSync(out, ${JSON.stringify(JSON.stringify(OPINION))});
} else {
  console.log(JSON.stringify({ type: "turn.failed", error: { message: "You’ve hit your usage limit." } }));
  process.exit(1);
}
`);
for (const name of ["claude", "codex"]) await chmod(path.join(bin, name), 0o755);
const set = (name, suffix, value) => writeFile(path.join(bin, `${name}.${suffix}`), String(value));
const seen = async (name) =>
  (await readFile(path.join(bin, `${name}.log`), "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));

// Fausse application : une file par auteur, comme la route /api/admin/specialists.
const PROMPT = { system: "CONSIGNE", user: "DOSSIER TSLA" };
const SCHEMA = { type: "object" };
const calls = [];
let app;
async function reset(queues, overrides = {}) {
  app = { off: false, fail: 0, queues: { claude: [], codex: [], ...queues }, busy: {}, ...overrides };
  calls.length = 0;
  for (const name of ["claude", "codex"]) {
    await set(name, "mode", "ok");
    await set(name, "login", "ok");
    await set(name, "delay", 0);
    await rm(path.join(bin, `${name}.log`), { force: true });
  }
}
function reply(body) {
  const provider = body.provider ?? body.answer?.provider ?? body.failure?.provider;
  if (app.off) return { status: "off", detail: "pilote hors du mode d'appels réels : rien à servir" };
  if (body.claim) {
    if (app.busy[provider]) return { status: "busy", detail: "toutes les places de cet auteur sont prises" };
    const next = app.queues[provider].shift();
    if (!next) return { status: "idle", detail: "aucune tâche en file" };
    app.busy[provider] = next.task;
    return { status: "claimed", task: next.task, attempt: `essai-${next.task}`, symbol: next.symbol, promptVersion: 1, prompt: PROMPT, schema: SCHEMA, timeoutMs: next.timeoutMs ?? 5_000, deadlineAt: new Date(Date.now() + 5_000).toISOString() };
  }
  delete app.busy[provider];
  return body.answer ? { status: "answered", detail: body.answer.output?.decision } : { status: "failed", detail: "échec tracé" };
}
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const body = JSON.parse(raw);
    calls.push({ url: req.url, token: req.headers.authorization, body, raw, at: Date.now() });
    res.setHeader("Content-Type", "application/json");
    // Application en cours de redémarrage : les premières demandes échouent
    if (app.fail > 0) {
      app.fail--;
      res.statusCode = 503;
      res.end("{}");
      return;
    }
    res.end(JSON.stringify(reply(body)));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

function runner(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(here, "run.mjs"), ...args], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: process.env.HOME,
        APP_URL: `http://127.0.0.1:${server.address().port}`,
        SPECIALISTS_RUNNER_TOKEN: "jeton-pilote",
        SPECIALISTS_POLL_MS: "40",
        SPECIALISTS_IDLE_MS: "40",
        // Ne doivent JAMAIS servir ici, ni atteindre les lignes de commande
        IDEAS_RUNNER_TOKEN: "jeton-du-matin",
        ADMIN_TOKEN: "jeton-admin",
        ANTHROPIC_API_KEY: "cle-api",
        CODEX_API_KEY: "cle-api",
        OPENAI_API_KEY: "cle-api",
        CLAUDE_CODE_OAUTH_TOKEN: "jeton-abonnement",
        ...env,
      },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });
}
const deposits = (provider) => calls.filter((c) => (c.body.answer ?? c.body.failure)?.provider === provider);

try {
  // 1. Une tâche par auteur, Claude lent : Codex rend son avis sans l'attendre
  await reset({ claude: [{ task: "c1", symbol: "TSLA" }], codex: [{ task: "x1", symbol: "TSLA" }] });
  await set("claude", "delay", 900);
  let r = await runner(["specialists", "--for", "1600"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(deposits("codex").length, 1, r.out);
  assert.equal(deposits("claude").length, 1, r.out);
  assert.ok(deposits("codex")[0].at < deposits("claude")[0].at - 500, "l'avis de Codex n'a pas attendu Claude");
  assert.deepEqual(deposits("codex")[0].body.answer, {
    task: "x1", attempt: "essai-x1", provider: "codex", promptVersion: 1,
    model: "modèle par défaut (Codex)", output: OPINION, inputTokens: 1900, outputTokens: 55,
  });
  assert.deepEqual(deposits("claude")[0].body.answer, {
    task: "c1", attempt: "essai-c1", provider: "claude", promptVersion: 1,
    model: "grand-modele (Claude Code)", output: OPINION, inputTokens: 1800, outputTokens: 60,
  });
  assert.ok(calls.every((c) => c.url === "/api/admin/specialists" && c.token === "Bearer jeton-pilote"), "une seule route, un seul jeton : celui du pilote");
  const claude = (await seen("claude"))[0];
  const codex = (await seen("codex"))[0];
  assert.equal(claude.input, "DOSSIER TSLA");
  for (const [flag, value] of [["--system-prompt", "CONSIGNE"], ["--tools", ""], ["--json-schema", JSON.stringify(SCHEMA)]]) {
    assert.equal(claude.args[claude.args.indexOf(flag) + 1], value, flag);
  }
  assert.equal(codex.input, "CONSIGNE\n\nDOSSIER TSLA");
  assert.equal(codex.args[codex.args.indexOf("--sandbox") + 1], "read-only");
  assert.equal(codex.args[codex.args.indexOf("--web-search") + 1], "disabled");
  for (const cli of [claude, codex]) {
    for (const secret of ["SPECIALISTS_RUNNER_TOKEN", "IDEAS_RUNNER_TOKEN", "ADMIN_TOKEN", "ANTHROPIC_API_KEY", "CODEX_API_KEY", "OPENAI_API_KEY", "APP_URL"]) {
      assert.ok(!cli.env.includes(secret), `${secret} transmis à une ligne de commande`);
    }
  }
  assert.ok(calls.every((c) => !c.raw.includes(ACCOUNT)) && !r.out.includes(ACCOUNT), "le compte du titulaire ne quitte jamais le lanceur");

  // 2. Deux titres dans la file de Codex, Claude bloqué au-delà de son délai :
  //    Codex sert ses deux titres l'un après l'autre, Claude est coupé à l'heure dite et l'échec est rapporté
  await reset({
    claude: [{ task: "c2", symbol: "AAPL", timeoutMs: 1_500 }],
    codex: [{ task: "x2", symbol: "AAPL" }, { task: "x3", symbol: "TSLA" }],
  });
  await set("claude", "delay", 5_000);
  r = await runner(["specialists", "--for", "2500"]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(deposits("codex").map((c) => c.body.answer?.task), ["x2", "x3"]);
  assert.equal(deposits("claude").length, 1, r.out);
  assert.deepEqual([deposits("claude")[0].body.failure.task, deposits("claude")[0].body.failure.error], ["c2", "interrompu (SIGKILL)"]);
  assert.ok(deposits("codex")[1].at < deposits("claude")[0].at, "les deux titres de Codex sont servis avant la fin de l'appel de Claude");

  // 3. Quota épuisé chez Codex : l'échec est rapporté avec le message du fournisseur, Claude répond
  await reset({ claude: [{ task: "c3", symbol: "NVDA" }], codex: [{ task: "x4", symbol: "NVDA" }] });
  await set("codex", "mode", "quota");
  r = await runner(["specialists", "--for", "600"]);
  assert.deepEqual(deposits("codex")[0].body.failure, { task: "x4", attempt: "essai-x4", provider: "codex", promptVersion: 1, model: "modèle par défaut (Codex)", error: "You’ve hit your usage limit." });
  assert.equal(deposits("claude")[0].body.answer.task, "c3");

  // 4. Ligne de commande non connectée : aucune tâche réservée pour elle, l'autre auteur tourne
  await reset({ claude: [{ task: "c4", symbol: "MSFT" }], codex: [{ task: "x5", symbol: "MSFT" }] });
  await set("claude", "login", "ko");
  r = await runner(["specialists", "--for", "500"]);
  assert.equal(calls.filter((c) => c.body.provider === "claude").length, 0, "aucune réservation pour une ligne de commande déconnectée");
  assert.deepEqual([app.queues.claude.length, deposits("codex").length, (await seen("claude")).length], [1, 1, 0]);
  assert.match(r.out, /claude · file : login/);

  // 5. Pilote coupé côté app : la file est consultée, aucun modèle n'est appelé
  await reset({ claude: [{ task: "c5", symbol: "TSLA" }], codex: [{ task: "x6", symbol: "TSLA" }] }, { off: true });
  r = await runner(["specialists", "--for", "300"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(calls.length >= 2 && calls.every((c) => c.body.claim === true));
  assert.deepEqual([(await seen("claude")).length, (await seen("codex")).length], [0, 0]);

  // 6. Un seul auteur servi (AI_PROVIDERS) ; sans jeton du pilote, rien ne démarre
  await reset({ claude: [{ task: "c6", symbol: "TSLA" }], codex: [{ task: "x7", symbol: "TSLA" }] });
  r = await runner(["specialists", "--for", "400"], { AI_PROVIDERS: "codex" });
  assert.deepEqual([deposits("codex").length, calls.filter((c) => c.body.provider === "claude").length], [1, 0]);
  await reset({ codex: [{ task: "x8", symbol: "TSLA" }] });
  r = await runner(["specialists", "--for", "300"], { SPECIALISTS_RUNNER_TOKEN: "" });
  assert.deepEqual([r.code, calls.length], [1, 0], "le jeton du matin ou d'administration ne remplace pas celui du pilote");

  // 7. Application injoignable : aucun modèle appelé, le lanceur reste debout
  await reset({ codex: [{ task: "x9", symbol: "TSLA" }] });
  r = await runner(["specialists", "--for", "300"], { APP_URL: "http://127.0.0.1:9" });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([calls.length, (await seen("codex")).length], [0, 0]);

  // 8. Réponse en prose, sans sortie structurée : un message fixe est rapporté, jamais la prose du modèle
  //    (l'app y lirait « crédit » ou « usage limit » et suspendrait l'auteur pour la journée)
  await reset({ claude: [{ task: "c7", symbol: "TSLA" }] });
  await set("claude", "mode", "prose");
  r = await runner(["specialists", "--for", "500"], { AI_PROVIDERS: "claude" });
  assert.deepEqual(deposits("claude")[0].body.failure, { task: "c7", attempt: "essai-c7", provider: "claude", promptVersion: 1, model: "modèle par défaut (Claude Code)", error: "réponse hors schéma : aucune sortie structurée" });
  assert.ok(calls.every((c) => !c.raw.includes("usage limit") && !c.raw.includes("crédit")), "la prose du modèle ne quitte pas le lanceur");

  // 9. Application qui redémarre : après une erreur passagère la file est redemandée vite — une tâche ne vit que 90 s.
  //    L'attente longue (5 s ici) ne vaut que quand l'app dit qu'il n'y aura rien.
  await reset({ codex: [{ task: "x10", symbol: "TSLA" }] }, { fail: 1 });
  r = await runner(["specialists", "--for", "1500"], { AI_PROVIDERS: "codex", SPECIALISTS_IDLE_MS: "5000" });
  assert.equal(r.code, 0, r.out);
  assert.equal(deposits("codex").length, 1, "tâche servie juste après l'erreur : " + r.out);
  assert.match(r.out, /codex · app : HTTP 503/);

  // 10. Codex signale une erreur passagère puis termine son tour : la réponse est déposée, pas un échec
  await reset({ codex: [{ task: "x11", symbol: "TSLA" }] });
  await set("codex", "mode", "hiccup");
  r = await runner(["specialists", "--for", "500"], { AI_PROVIDERS: "codex" });
  assert.equal(deposits("codex")[0].body.answer?.task, "x11", r.out);

  console.log("lanceur des spécialistes ok");
} finally {
  server.close();
  await rm(bin, { recursive: true, force: true });
}
