// Essai hors ligne du lanceur : fausse application, fausses lignes de commande. Aucun modèle n'est appelé.
// usage : node infra/ai-runner/test_run.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = await mkdtemp(path.join(tmpdir(), "ai-runner-test-"));
const ANSWER = { summary: "Rien ne se détache.", ideas: [] };
const ACCOUNT = "titulaire@example.invalid";

// Chaque fausse commande note ce qu'elle reçoit (options, entrée, noms des variables d'environnement).
// Sa commande d'état de connexion répond par son code de sortie et nomme le compte, comme les vraies.
const record = `
const fs = require("node:fs"), path = require("node:path");
const name = path.basename(process.argv[1]);
const file = (suffix) => path.join(__dirname, name + suffix);
const read = (suffix, fallback) => (fs.existsSync(file(suffix)) ? fs.readFileSync(file(suffix), "utf8").trim() : fallback);
if (process.argv.slice(2, 4).join(" ") === (name === "claude" ? "auth status" : "login status")) {
  fs.appendFileSync(file(".status"), "x");
  console.log("Connecté : ${ACCOUNT}");
  process.exit(read(".login", "ok") === "ok" ? 0 : 1);
}
const input = fs.readFileSync(0, "utf8");
fs.writeFileSync(file(".log"), JSON.stringify({ args: process.argv.slice(2), input, env: Object.keys(process.env) }));
fs.appendFileSync(file(".calls"), "x");
const mode = read(".mode", "ok");
const wait = Number(read(".delay", "0"));
if (wait) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
`;
await writeFile(path.join(bin, "claude"), `#!/usr/bin/env node
${record}
if (mode === "ok") console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: ${JSON.stringify(ANSWER)},
  usage: { input_tokens: 2, cache_creation_input_tokens: 4000, cache_read_input_tokens: 300, output_tokens: 150 },
  modelUsage: { "petit-modele": { outputTokens: 3 }, "grand-modele": { outputTokens: 147 } } }));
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
if (mode === "ok") {
  console.log(JSON.stringify({ type: "thread.started", thread_id: "t" }));
  console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: ${JSON.stringify(JSON.stringify(ANSWER))} } }));
  console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 4100, output_tokens: 90 } }));
  fs.writeFileSync(out, ${JSON.stringify(JSON.stringify(ANSWER))});
} else {
  console.log(JSON.stringify({ type: "error", message: "You’ve hit your usage limit." }));
  console.log(JSON.stringify({ type: "turn.failed", error: { message: "You’ve hit your usage limit." } }));
  process.exit(1);
}
`);
for (const name of ["claude", "codex"]) await chmod(path.join(bin, name), 0o755);
const set = (name, suffix, value) => writeFile(path.join(bin, `${name}.${suffix}`), String(value));
const setMode = (name, mode) => set(name, "mode", mode);
const seen = async (name) => JSON.parse(await readFile(path.join(bin, `${name}.log`), "utf8"));
/** Appels de modèle reçus par une fausse commande depuis la dernière remise à zéro. */
const modelCalls = async (name) => (await readFile(path.join(bin, `${name}.calls`), "utf8").catch(() => "")).length;

// Fausse application : note chaque appel (jeton, corps) et répond comme la route admin.
// Elle tient les essais du jour comme la vraie (réservation, trois essais, arrêt après un quota).
const calls = [];
const PROMPT = { system: "CONSIGNE", user: "TABLEAU" };
const SCHEMA = { type: "object" };
const QUOTA = /usage limit/i;
let app;
async function reset(overrides = {}) {
  app = { reason: null, runs: {}, ...overrides };
  calls.length = 0;
  for (const name of ["claude", "codex"]) {
    await setMode(name, "ok");
    await set(name, "login", "ok");
    await set(name, "delay", 0);
    for (const suffix of ["calls", "status", "log"]) await rm(path.join(bin, `${name}.${suffix}`), { force: true });
  }
}
function due(provider) {
  if (app.reason) return { due: false, detail: app.reason };
  const run = app.runs[provider];
  if (!run) return { due: true, detail: "passage à faire" };
  if (run.status === "DONE") return { due: false, detail: "passage déjà fait aujourd'hui" };
  if (run.status === "PENDING") return { due: false, detail: "passage en cours" };
  if (QUOTA.test(run.error)) return { due: false, detail: "limite d'usage atteinte : aucun nouvel essai aujourd'hui" };
  if (run.attempts >= 3) return { due: false, detail: "3 essais déjà faits aujourd'hui" };
  return { due: true, detail: "passage en échec, à relancer" };
}
function reply(body) {
  const provider = body.provider ?? body.answer?.provider ?? body.failure?.provider;
  if (body.status) return due(provider);
  if (body.dryRun) return { status: "dry-run", prompt: PROMPT, schema: SCHEMA };
  if (body.claim) {
    const status = due(provider);
    if (!status.due) return { status: "skipped", detail: status.detail };
    app.runs[provider] = { status: "PENDING", attempts: (app.runs[provider]?.attempts ?? 0) + 1 };
    return { status: "claimed", prompt: PROMPT, schema: SCHEMA };
  }
  const run = (app.runs[provider] ??= { status: "PENDING", attempts: 1 });
  if (run.status === "DONE") return { status: "skipped", detail: "passage déjà fait aujourd'hui" };
  if (body.answer) {
    run.status = "DONE";
    return { status: "done", proposed: 0, kept: 0 };
  }
  Object.assign(run, { status: "ERROR", error: body.failure.error });
  return { status: "error", detail: body.failure.error };
}
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const body = JSON.parse(raw);
    calls.push({ token: req.headers.authorization, body, raw });
    res.setHeader("Content-Type", "application/json");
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
        IDEAS_RUNNER_TOKEN: "jeton-lanceur",
        ADMIN_TOKEN: "jeton-admin",
        // Ne doivent JAMAIS atteindre les lignes de commande : elles factureraient l'appel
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
const ACTIONS = ["status", "dryRun", "claim", "answer", "failure"];
const kinds = (provider) =>
  calls
    .filter((c) => !provider || (c.body.provider ?? c.body.answer?.provider ?? c.body.failure?.provider) === provider)
    .map((c) => Object.keys(c.body).find((k) => ACTIONS.includes(k)));

try {
  // 1. Premier démarrage, passage normal des deux auteurs : consultation, réservation, dépôt
  await reset();
  let r = await runner(["once", "all"]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(kinds(), ["status", "claim", "answer", "status", "claim", "answer"]);
  assert.ok(calls.every((c) => c.token === "Bearer jeton-lanceur"), "le jeton limité suffit hors --force");
  assert.deepEqual(calls[2].body.answer, {
    provider: "claude", model: "grand-modele (Claude Code)", ...ANSWER, inputTokens: 4302, outputTokens: 150,
  });
  assert.deepEqual(calls[5].body.answer, {
    provider: "codex", model: "modèle par défaut (Codex)", ...ANSWER, inputTokens: 4100, outputTokens: 90,
  });
  const claude = await seen("claude");
  assert.equal(claude.input, "TABLEAU");
  for (const [flag, value] of [["--system-prompt", "CONSIGNE"], ["--tools", ""], ["--json-schema", JSON.stringify(SCHEMA)], ["--output-format", "json"]]) {
    assert.equal(claude.args[claude.args.indexOf(flag) + 1], value, flag);
  }
  assert.ok(claude.args.includes("-p") && claude.args.includes("--no-session-persistence") && !claude.args.includes("--bare"));
  const codex = await seen("codex");
  assert.equal(codex.input, "CONSIGNE\n\nTABLEAU");
  assert.deepEqual(codex.args.slice(0, 2), ["exec", "-"]);
  assert.equal(codex.args[codex.args.indexOf("--sandbox") + 1], "read-only");
  assert.ok(codex.args.includes("--output-schema") && codex.args.includes("--ephemeral") && codex.args.includes("--skip-git-repo-check"));
  for (const cli of [claude, codex]) {
    for (const secret of ["ADMIN_TOKEN", "IDEAS_RUNNER_TOKEN", "ANTHROPIC_API_KEY", "CODEX_API_KEY", "OPENAI_API_KEY", "APP_URL"]) {
      assert.ok(!cli.env.includes(secret), `${secret} transmis à une ligne de commande`);
    }
  }
  assert.ok(claude.env.includes("CLAUDE_CODE_OAUTH_TOKEN") && !codex.env.includes("CLAUDE_CODE_OAUTH_TOKEN"));
  // Chaque consultation dit ce que le lanceur sait de lui-même : fournisseurs servis, connexion — jamais le compte
  for (const call of calls.filter((c) => c.body.status)) {
    const { providers, login, loginCheckedAt } = call.body.runner;
    assert.deepEqual(providers, ["claude", "codex"]);
    assert.equal(login, true);
    assert.ok(Math.abs(Date.parse(loginCheckedAt) - Date.now()) < 60_000, "date de vérification de la connexion");
    assert.deepEqual(Object.keys(call.body.runner).sort(), ["login", "loginCheckedAt", "providers"]);
  }
  assert.ok(calls.every((c) => !c.raw.includes(ACCOUNT)), "le compte du titulaire ne quitte jamais le lanceur");
  assert.ok(!r.out.includes(ACCOUNT), "ni ses journaux");

  // 2. Rien à faire (hors créneau, aucun inscrit) : signe de vie donné, aucun modèle appelé
  for (const reason of ["hors créneau (jours de semaine, de 7 h 30 à 9 h 30 à New York)", "aucun utilisateur n'a activé les idées IA"]) {
    await reset({ reason });
    r = await runner(["once", "all"]);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(kinds(), ["status", "status"]);
    assert.ok(r.out.includes(reason));
    assert.equal((await modelCalls("claude")) + (await modelCalls("codex")), 0, "modèle appelé alors qu'aucun passage n'était dû");
  }

  // 3. Passage forcé : pas de question préalable, dépôt avec le jeton d'administration
  await reset({ reason: "hors créneau" });
  r = await runner(["once", "claude", "--force"]);
  assert.deepEqual(kinds(), ["dryRun", "answer"]);
  assert.equal(calls[1].token, "Bearer jeton-admin");
  assert.equal(calls[1].body.force, true);

  // 4. Échecs : rapportés à l'application avec le message du fournisseur
  await reset();
  await setMode("claude", "erreur");
  await setMode("codex", "quota");
  r = await runner(["once", "all"]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(kinds(), ["status", "claim", "failure", "status", "claim", "failure"]);
  assert.deepEqual(calls[2].body.failure, { provider: "claude", model: "modèle par défaut (Claude Code)", error: "Not logged in · Please run /login" });
  assert.deepEqual(calls[5].body.failure, { provider: "codex", model: "modèle par défaut (Codex)", error: "You’ve hit your usage limit." });

  // 5. Auteur limité par AI_PROVIDERS : seul celui-là consulte l'app, et il le lui dit
  await reset();
  r = await runner(["once", "all"], { AI_PROVIDERS: "codex" });
  assert.deepEqual(kinds("codex"), ["status", "claim", "answer"]);
  assert.deepEqual(kinds("claude"), [], "un fournisseur désactivé n'est ni consulté ni appelé");
  assert.deepEqual(calls[0].body.runner.providers, ["codex"]);
  assert.equal(await modelCalls("claude"), 0);

  // 6. Ligne de commande non connectée : l'app l'apprend, aucun essai n'est réservé ni consommé ;
  //    l'autre fournisseur fait son passage normalement
  await reset();
  await set("claude", "login", "ko");
  r = await runner(["once", "all"]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(kinds("claude"), ["status"]);
  assert.equal(calls[0].body.runner.login, false);
  assert.equal(await modelCalls("claude"), 0);
  assert.equal(app.runs.claude, undefined, "aucun essai compté pour une ligne de commande déconnectée");
  assert.match(r.out, /claude · ligne de commande non connectée/);
  assert.deepEqual(kinds("codex"), ["status", "claim", "answer"]);
  assert.equal(app.runs.codex.status, "DONE");

  // 7. Quota épuisé chez Codex, Claude opérationnel : l'un n'arrête pas l'autre,
  //    et après un redémarrage du lanceur Codex n'est pas rappelé ce jour-là
  await reset();
  await setMode("codex", "quota");
  r = await runner(["once", "all"]);
  assert.equal(app.runs.claude.status, "DONE");
  assert.equal(app.runs.codex.status, "ERROR");
  for (let restart = 0; restart < 3; restart++) r = await runner(["once", "all"]);
  assert.equal(await modelCalls("codex"), 1, "aucun nouvel essai après un refus pour limite d'usage");
  assert.equal(await modelCalls("claude"), 1);
  assert.match(r.out, /codex · limite d'usage atteinte : aucun nouvel essai aujourd'hui/);

  // 8. Trois essais par jour, comptés par l'app : quatre redémarrages du lanceur n'en donnent pas un de plus
  await reset();
  await setMode("claude", "erreur");
  for (let restart = 0; restart < 5; restart++) r = await runner(["once", "claude"]);
  assert.equal(await modelCalls("claude"), 3);
  assert.equal(app.runs.claude.attempts, 3);
  assert.match(r.out, /3 essais déjà faits aujourd'hui/);

  // 9. Deux lanceurs demandent en même temps le même jour : un seul appel de modèle par fournisseur
  await reset();
  await set("claude", "delay", 400);
  await set("codex", "delay", 400);
  const [a, b] = await Promise.all([runner(["once", "all"]), runner(["once", "all"])]);
  assert.equal(a.code, 0, a.out);
  assert.equal(b.code, 0, b.out);
  assert.equal(await modelCalls("claude"), 1, "double appel de Claude");
  assert.equal(await modelCalls("codex"), 1, "double appel de Codex");
  assert.deepEqual(kinds("claude").filter((k) => k === "answer"), ["answer"]);
  assert.deepEqual(kinds("codex").filter((k) => k === "answer"), ["answer"]);
  assert.match(a.out + b.out, /claude · (essai non réservé : )?passage (en cours|déjà fait aujourd'hui)/);
  assert.equal(app.runs.claude.attempts, 1);
  assert.equal(app.runs.codex.attempts, 1);

  // 10. Application injoignable : aucun modèle appelé, l'échec est visible
  await reset();
  r = await runner(["once", "all"], { APP_URL: "http://127.0.0.1:9" });
  assert.equal(r.code, 1, r.out);
  assert.equal((await modelCalls("claude")) + (await modelCalls("codex")), 0);
  assert.equal(calls.length, 0);

  // 11. Avis immédiat sur abonnement, indépendamment du passage des idées.
  const child = spawn(process.execPath, [path.join(here, "run.mjs"), "loop"], {
    env: {
      PATH: `${bin}:${process.env.PATH}`, HOME: bin, CODEX_HOME: bin,
      OPPORTUNITIES_RUNNER_TOKEN: "interne", AI_PROVIDERS: "codex",
      IDEAS_RUNNER_TOKEN: "test", APP_URL: "http://127.0.0.1:9", OPENAI_API_KEY: "interdit",
    },
  });
  const review = (token) => fetch("http://127.0.0.1:8787/review", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "x-timeout-ms": "3000" },
    body: JSON.stringify({ model: "gpt-5.4-mini", reasoning: { effort: "low" },
      instructions: "Consigne", input: "Cours", text: { format: { schema: {} } } }),
  });
  try {
    await new Promise((resolve, reject) => {
      child.stdout.once("data", resolve);
      child.once("exit", () => reject(new Error("lanceur arrêté")));
    });
    const auth = path.join(bin, "auth.json");
    await writeFile(auth, JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "interdit" }));
    assert.equal((await review("autre")).status, 403);
    assert.equal((await review("interne")).status, 503);
    assert.equal(await modelCalls("codex"), 0);
    await writeFile(auth, JSON.stringify({ auth_mode: "chatgpt" }));
    assert.deepEqual(await (await review("interne")).json(), ANSWER);
    const call = await seen("codex");
    assert.equal(call.input, "Consigne\n\nCours");
    assert.ok(call.args.includes('forced_login_method="chatgpt"'));
    assert.ok(!call.env.includes("OPENAI_API_KEY") && !call.env.includes("OPPORTUNITIES_RUNNER_TOKEN"));
    await setMode("codex", "quota");
    assert.equal((await review("interne")).status, 503);
    assert.equal(await modelCalls("codex"), 2);
  } finally {
    child.kill();
  }

  console.log("lanceur ok");
} finally {
  server.close();
  await rm(bin, { recursive: true, force: true });
}
