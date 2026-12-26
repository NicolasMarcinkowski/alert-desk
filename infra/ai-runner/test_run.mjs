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

// Chaque fausse commande note ce qu'elle reçoit (options, entrée, noms des variables d'environnement)
const record = `
const fs = require("node:fs"), path = require("node:path");
const name = path.basename(process.argv[1]);
const input = fs.readFileSync(0, "utf8");
fs.writeFileSync(path.join(__dirname, name + ".log"), JSON.stringify({ args: process.argv.slice(2), input, env: Object.keys(process.env) }));
const mode = fs.readFileSync(path.join(__dirname, name + ".mode"), "utf8").trim();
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
const out = process.argv[process.argv.indexOf("-o") + 1];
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
const setMode = (name, mode) => writeFile(path.join(bin, `${name}.mode`), mode);
const seen = async (name) => JSON.parse(await readFile(path.join(bin, `${name}.log`), "utf8"));

// Fausse application : note chaque appel (jeton, corps) et répond comme la route admin
const calls = [];
let due = true;
const PROMPT = { system: "CONSIGNE", user: "TABLEAU" };
const SCHEMA = { type: "object" };
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const body = JSON.parse(raw);
    calls.push({ token: req.headers.authorization, body });
    const reply = body.status
      ? { due, detail: due ? "passage à faire" : "passage déjà fait aujourd'hui" }
      : body.dryRun
        ? { status: "dry-run", prompt: PROMPT, schema: SCHEMA }
        : body.answer
          ? { status: "done", proposed: 0, kept: 0 }
          : { status: "error", detail: body.failure.error };
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(reply));
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

function runner(args) {
  calls.length = 0;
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
      },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });
}
const kinds = () => calls.map((c) => Object.keys(c.body).find((k) => ["status", "dryRun", "answer", "failure"].includes(k)));

try {
  // 1. Passage normal des deux auteurs
  await setMode("claude", "ok");
  await setMode("codex", "ok");
  let r = await runner(["once", "all"]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(kinds(), ["status", "dryRun", "answer", "status", "dryRun", "answer"]);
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

  // 2. Rien à faire : aucun modèle appelé
  due = false;
  await rm(path.join(bin, "claude.log"));
  r = await runner(["once", "claude"]);
  assert.deepEqual(kinds(), ["status"]);
  await assert.rejects(seen("claude"), "claude appelé alors qu'aucun passage n'était dû");

  // 3. Passage forcé : pas de question préalable, dépôt avec le jeton d'administration
  r = await runner(["once", "claude", "--force"]);
  assert.deepEqual(kinds(), ["dryRun", "answer"]);
  assert.equal(calls[1].token, "Bearer jeton-admin");
  assert.equal(calls[1].body.force, true);
  due = true;

  // 4. Échecs : rapportés à l'application avec le message du fournisseur
  await setMode("claude", "erreur");
  await setMode("codex", "quota");
  r = await runner(["once", "all"]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(kinds(), ["status", "dryRun", "failure", "status", "dryRun", "failure"]);
  assert.deepEqual(calls[2].body.failure, { provider: "claude", model: "modèle par défaut (Claude Code)", error: "Not logged in · Please run /login" });
  assert.deepEqual(calls[5].body.failure, { provider: "codex", model: "modèle par défaut (Codex)", error: "You’ve hit your usage limit." });

  // 5. Auteur limité par AI_PROVIDERS : seul celui-là passe (ici, l'argument « codex »)
  await setMode("codex", "ok");
  r = await runner(["once", "codex"]);
  assert.deepEqual(calls.map((c) => c.body.provider ?? c.body.answer?.provider), ["codex", "codex", "codex"]);

  console.log("lanceur ok");
} finally {
  server.close();
  await rm(bin, { recursive: true, force: true });
}
