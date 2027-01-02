#!/usr/bin/env node
/**
 * Lanceur des idées IA sur abonnement (sans clé d'API).
 *
 * L'app prépare la consigne du matin et contrôle les réponses ; ce lanceur ne
 * fait que le trajet entre les deux : il prend la consigne par la route
 * `/api/admin/ideas`, la donne à Claude Code (`claude -p`) et à Codex
 * (`codex exec`) connectés chacun à l'abonnement de leur titulaire, puis
 * rapporte la réponse. Les deux lignes de commande tournent sans outil, dans
 * un dossier vide, avec un environnement réduit : elles ne voient ni le jeton
 * de l'app, ni une clé d'API (qui facturerait l'appel au lieu de l'abonnement).
 *
 * Chaque consultation de l'app vaut signe de vie pour le fournisseur concerné ;
 * le lanceur y joint ce qu'il sait de lui-même (fournisseurs servis, ligne de
 * commande connectée ou non — un oui/non, jamais la sortie de la commande, qui
 * nomme le compte). Avant d'appeler un modèle il RÉSERVE l'essai auprès de
 * l'app : deux lanceurs ne font pas deux appels pour le même jour, et le
 * compte des essais du jour est tenu par l'app, pas par ce processus.
 *
 * Usage :
 *   node run.mjs loop                       passe toutes les 5 minutes, n'appelle un modèle
 *                                           que si l'app dit qu'un passage est à faire
 *   node run.mjs once <claude|codex|all>    un passage tout de suite (--force : hors créneau,
 *                                           demande le jeton d'administration)
 *   node run.mjs check                      versions, connexions et accès à l'app
 *   node run.mjs specialists [--for <ms>]   pilote des spécialistes par titre : une file par auteur,
 *                                           servies en même temps et indépendamment (jeton
 *                                           SPECIALISTS_RUNNER_TOKEN, route /api/admin/specialists)
 *   node run.mjs codex-login                connexion de Codex par code (machine sans navigateur)
 */

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const APP_URL = (process.env.APP_URL ?? "http://app:3000").replace(/\/$/, "");
const RUNNER_TOKEN = process.env.IDEAS_RUNNER_TOKEN || "";
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";
/** Jeton propre au pilote des spécialistes : il n'ouvre que sa file, jamais la route du matin. */
const SPECIALISTS_TOKEN = process.env.SPECIALISTS_RUNNER_TOKEN || "";
const SPECIALISTS_POLL_MS = Number(process.env.SPECIALISTS_POLL_MS) || 5_000;
const SPECIALISTS_IDLE_MS = Number(process.env.SPECIALISTS_IDLE_MS) || 60_000;
const PROVIDERS = (process.env.AI_PROVIDERS ?? "claude,codex")
  .split(",")
  .map((s) => s.trim())
  .filter((s) => s === "claude" || s === "codex");
const LOOP_MS = 5 * 60_000;
const CLI_TIMEOUT_MS = 5 * 60_000;
const STATUS_TIMEOUT_MS = 30_000;
const MAX_TRIES_PER_DAY = 3;
/** Quota de l'abonnement épuisé : inutile de réessayer le même jour. */
const QUOTA = /usage limit|out of credits|session limit|weekly limit|rate limit/i;
/** La connexion des lignes de commande est revérifiée toutes les heures, et juste avant un essai. */
const LOGIN_TTL_MS = 60 * 60_000;
const LOGIN_FRESH_MS = 5 * 60_000;

const log = (...parts) => console.log(new Date().toISOString(), ...parts);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(body) {
  // Le jeton du lanceur ne peut pas forcer un passage : il faut alors celui de l'administration
  const token = (body.force && ADMIN_TOKEN) || RUNNER_TOKEN || ADMIN_TOKEN;
  const res = await fetch(`${APP_URL}/api/admin/ideas`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5 * 60_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`app : HTTP ${res.status}${data?.error ? ` (${data.error})` : ""}`);
  return data;
}

/** Environnement de la ligne de commande : le strict nécessaire, jamais un jeton de l'app ni une clé d'API. */
function cliEnv(keep, extra = {}) {
  const env = {};
  for (const key of ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TZ", "TMPDIR", ...keep]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return { ...env, ...extra };
}

function run(command, args, { input = "", env, cwd, inherit = false, timeoutMs = CLI_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env,
      cwd,
      stdio: inherit ? "inherit" : ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${command} introuvable ou non lancé : ${e.message}` });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code: signal ? -1 : code, stdout, stderr: signal ? `interrompu (${signal})` : stderr });
    });
    if (!inherit) child.stdin.end(input);
  });
}

const lastLine = (text) => text.trim().split("\n").filter(Boolean).pop()?.slice(0, 300) ?? "";

async function callClaude(prompt, schema, cwd, timeoutMs = CLI_TIMEOUT_MS) {
  const args = [
    "-p",
    "--output-format", "json",
    "--json-schema", JSON.stringify(schema),
    "--system-prompt", prompt.system,
    "--tools", "",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--setting-sources", "",
  ];
  if (process.env.CLAUDE_MODEL) args.push("--model", process.env.CLAUDE_MODEL);
  const { code, stdout, stderr } = await run("claude", args, {
    input: prompt.user,
    cwd,
    timeoutMs,
    env: cliEnv(["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"], {
      DISABLE_AUTOUPDATER: "1",
      DISABLE_TELEMETRY: "1",
      CLAUDE_CODE_MAX_RETRIES: "2",
    }),
  });
  let result = null;
  try {
    result = JSON.parse(stdout);
  } catch {
    // sortie non JSON : erreur d'option ou de lancement
  }
  // Plusieurs modèles peuvent figurer dans le décompte : celui qui a écrit la réponse est celui qui a le plus produit
  const used = Object.entries(result?.modelUsage ?? {}).sort(
    (a, b) => (b[1]?.outputTokens ?? 0) - (a[1]?.outputTokens ?? 0)
  )[0]?.[0];
  const model = used ?? process.env.CLAUDE_MODEL ?? "modèle par défaut";
  const label = `${model} (Claude Code)`;
  if (!result) throw Object.assign(new Error(lastLine(stderr) || `claude : code ${code}`), { label });
  if (result.is_error) {
    const why = result.result || result.subtype || `code ${code}`;
    throw Object.assign(new Error(String(why).slice(0, 300)), { label });
  }
  // Réponse en prose, sans sortie structurée : un message FIXE. La prose du modèle n'est pas un
  // message d'erreur — l'app y chercherait « limite », « crédit » ou « connexion » et suspendrait l'auteur.
  if (!result.structured_output) {
    throw Object.assign(new Error("réponse hors schéma : aucune sortie structurée"), { label });
  }
  const u = result.usage ?? {};
  return {
    model: label,
    output: result.structured_output,
    inputTokens:
      (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
    outputTokens: u.output_tokens ?? 0,
  };
}

async function callCodex(prompt, schema, cwd, timeoutMs = CLI_TIMEOUT_MS) {
  const schemaFile = path.join(cwd, "schema.json");
  const outFile = path.join(cwd, "answer.json");
  await writeFile(schemaFile, JSON.stringify(schema));
  const args = [
    "exec", "-",
    "--skip-git-repo-check",
    "--ephemeral",
    "--sandbox", process.env.CODEX_SANDBOX ?? "read-only",
    "--web-search", "disabled",
    "--no-read-memories",
    "--no-subagents",
    "-c", 'approval_policy="never"',
    "--json",
    "--output-schema", schemaFile,
    "-o", outFile,
    "-C", cwd,
  ];
  if (process.env.CODEX_MODEL) args.push("-m", process.env.CODEX_MODEL);
  if (process.env.CODEX_EFFORT) args.push("--effort", process.env.CODEX_EFFORT);
  const { code, stdout, stderr } = await run("codex", args, {
    // Codex n'a pas de consigne système séparée : elle précède le tableau
    input: `${prompt.system}\n\n${prompt.user}`,
    cwd,
    timeoutMs,
    env: cliEnv(["CODEX_HOME"]),
  });
  const label = `${process.env.CODEX_MODEL ?? "modèle par défaut"} (Codex)`;
  let error = "";
  let failed = "";
  let usage = {};
  let message = "";
  for (const line of stdout.split("\n")) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    // Un évènement « error » peut être passager (reprise du flux) : seul l'échec du tour fait foi
    if (event.type === "error") error = event.message ?? error;
    if (event.type === "turn.failed") failed = event.error?.message || error || "tour en échec";
    if (event.type === "turn.completed") usage = event.usage ?? {};
    if (event.type === "item.completed" && event.item?.type === "agent_message") {
      message = event.item.text ?? message;
    }
  }
  if (code !== 0 || failed) {
    throw Object.assign(new Error((failed || error || lastLine(stderr) || `codex : code ${code}`).slice(0, 300)), { label });
  }
  const text = (await readFile(outFile, "utf8").catch(() => "")) || message;
  let output;
  try {
    output = JSON.parse(text);
  } catch {
    throw Object.assign(new Error("réponse de Codex illisible"), { label });
  }
  return {
    model: label,
    output,
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
  };
}

const CALLERS = { claude: callClaude, codex: callCodex };
const LOGIN_COMMANDS = {
  claude: ["claude", ["auth", "status"], ["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"]],
  codex: ["codex", ["login", "status"], ["CODEX_HOME"]],
};
const tries = new Map();
const lastDetail = new Map();
const logins = new Map();

/**
 * La ligne de commande est-elle connectée ? `ok` : vrai ou faux d'après le
 * code de sortie de sa commande d'état, null si elle n'a pas pu répondre.
 * Connectée ne veut pas dire que le modèle répondra (quota, jeton révoqué).
 */
async function loginState(provider, maxAgeMs) {
  const cached = logins.get(provider);
  if (cached && Date.now() - cached.at < maxAgeMs) return cached;
  const [command, args, keep] = LOGIN_COMMANDS[provider];
  const r = await run(command, args, { env: cliEnv(keep), timeoutMs: STATUS_TIMEOUT_MS });
  const state = { ok: r.code === 0 ? true : r.code > 0 ? false : null, at: Date.now() };
  logins.set(provider, state);
  return state;
}

/** Ce que le lanceur dit de lui-même à l'app : rien qui nomme un compte. */
const declaration = (login) => ({
  providers: PROVIDERS,
  login: login.ok,
  loginCheckedAt: new Date(login.at).toISOString(),
});

/** Un passage pour un auteur. Rend false s'il n'y avait rien à faire. */
async function pass(provider, { force = false } = {}) {
  let dry;
  if (force) {
    dry = await api({ dryRun: true, provider });
    if (dry.status !== "dry-run") {
      log(provider, "· consigne indisponible :", dry.detail ?? dry.status);
      return false;
    }
  } else {
    const known = await loginState(provider, LOGIN_TTL_MS);
    const status = await api({ status: true, provider, runner: declaration(known) });
    if (!status.due) {
      if (lastDetail.get(provider) !== status.detail) log(provider, "·", status.detail);
      lastDetail.set(provider, status.detail);
      return false;
    }
    lastDetail.delete(provider);
    // Un passage est dû : la connexion est revérifiée avant de réserver un essai
    const login = await loginState(provider, LOGIN_FRESH_MS);
    if (login.ok === false) {
      if (login !== known) await api({ status: true, provider, runner: declaration(login) });
      log(provider, "· ligne de commande non connectée : aucun essai réservé, aucun modèle appelé");
      return false;
    }
    const day = new Date().toISOString().slice(0, 10);
    const t = tries.get(provider);
    const count = t?.day === day ? t.count : 0;
    if (count >= MAX_TRIES_PER_DAY) return false;
    // L'app tranche : un seul lanceur obtient l'essai, et elle compte les essais du jour
    dry = await api({ claim: true, provider });
    if (dry.status !== "claimed") {
      log(provider, "· essai non réservé :", dry.detail ?? dry.status);
      return false;
    }
    tries.set(provider, { day, count: count + 1 });
  }
  const cwd = await mkdtemp(path.join(tmpdir(), `ideas-${provider}-`));
  try {
    let body;
    try {
      const r = await CALLERS[provider](dry.prompt, dry.schema, cwd);
      body = {
        answer: {
          provider,
          model: r.model,
          ...r.output,
          inputTokens: r.inputTokens,
          outputTokens: r.outputTokens,
        },
      };
    } catch (e) {
      log(provider, "· appel en échec :", e.message);
      // La connexion sera revérifiée au prochain tour, quoi qu'en dise la mémoire
      logins.delete(provider);
      if (QUOTA.test(e.message)) {
        tries.set(provider, { day: new Date().toISOString().slice(0, 10), count: MAX_TRIES_PER_DAY });
      }
      body = { failure: { provider, model: e.label ?? provider, error: e.message } };
    }
    const result = await api({ ...body, force });
    log(
      provider,
      "·",
      result.status,
      result.status === "done"
        ? `${result.proposed} proposée(s), ${result.kept} retenue(s)`
        : (result.detail ?? "")
    );
    return true;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

async function specialistsApi(body) {
  const res = await fetch(`${APP_URL}/api/admin/specialists`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SPECIALISTS_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`app : HTTP ${res.status}${data?.error ? ` (${data.error})` : ""}`);
  return data;
}

/**
 * Pilote des spécialistes : une tâche pour un auteur. L'app réserve la tâche
 * (tentative, bail, budget) et dit combien de temps l'appel peut durer ; la
 * réponse n'est acceptée que pour cette tentative. Une ligne de commande non
 * connectée ne réserve rien : un appel perdu resterait compté au budget.
 * Rend l'état de la file (« claimed » si une tâche a été servie).
 */
async function specialistPass(provider) {
  // Une déconnexion n'est pas gardée une heure : elle est revérifiée toutes les cinq minutes
  let login = await loginState(provider, LOGIN_TTL_MS);
  if (login.ok === false) login = await loginState(provider, LOGIN_FRESH_MS);
  if (login.ok === false) return "login";
  const claim = await specialistsApi({ claim: true, provider });
  if (claim.status !== "claimed") return claim.status;
  const ticket = { task: claim.task, attempt: claim.attempt, provider, promptVersion: claim.promptVersion };
  const cwd = await mkdtemp(path.join(tmpdir(), `specialists-${provider}-`));
  try {
    let body;
    try {
      const r = await CALLERS[provider](claim.prompt, claim.schema, cwd, claim.timeoutMs);
      body = {
        answer: { ...ticket, model: r.model, output: r.output, inputTokens: r.inputTokens, outputTokens: r.outputTokens },
      };
    } catch (e) {
      logins.delete(provider);
      body = { failure: { ...ticket, model: e.label ?? provider, error: e.message } };
    }
    const result = await specialistsApi(body);
    log(provider, "·", claim.symbol, "·", result.status, result.detail ?? "");
    return "claimed";
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** La file d'un auteur, servie sans jamais attendre celle de l'autre. */
async function specialistsLoop(provider, until) {
  let last = "";
  for (;;) {
    let state = "erreur";
    try {
      state = await specialistPass(provider);
    } catch (e) {
      log(provider, "·", e.message);
    }
    if (state !== "claimed" && state !== "idle" && state !== last) log(provider, "· file :", state);
    last = state;
    if (until && Date.now() >= until) return;
    // Une tâche vient d'être servie : la suivante est demandée tout de suite
    if (state === "claimed") continue;
    // Une tâche ne vit que 90 secondes : après une erreur passagère (app qui redémarre) on redemande vite.
    // L'attente longue ne vaut que quand l'app dit qu'il n'y aura rien (pilote coupé, auteur suspendu ou déconnecté).
    const wait = state === "off" || state === "suspended" || state === "login" ? SPECIALISTS_IDLE_MS : SPECIALISTS_POLL_MS;
    await sleep(until ? Math.max(0, Math.min(wait, until - Date.now())) : wait);
    if (until && Date.now() >= until) return;
  }
}

async function check() {
  for (const [name, args, env] of [
    ["claude", ["--version"], cliEnv([])],
    ["claude", ["auth", "status"], cliEnv(["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"])],
    ["codex", ["--version"], cliEnv([])],
    ["codex", ["login", "status"], cliEnv(["CODEX_HOME"])],
  ]) {
    const r = await run(name, args, { env });
    const said = (r.stdout || r.stderr).replace(/\s+/g, " ").trim().slice(0, 160);
    log(`${name} ${args.join(" ")} →`, r.code === 0 ? "ok" : `code ${r.code}`, said);
  }
  for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CODEX_API_KEY", "OPENAI_API_KEY"]) {
    if (process.env[key]) log(`${key} est défini ici : il n'est PAS transmis aux lignes de commande`);
  }
  for (const provider of PROVIDERS) {
    try {
      const s = await api({ status: true, provider });
      log(`app · ${provider} →`, s.due ? "passage à faire" : s.detail);
    } catch (e) {
      log(`app · ${provider} →`, e.message);
    }
  }
}

const [mode = "loop", target = "all", ...rest] = process.argv.slice(2);
if (mode === "check") {
  await check();
} else if (mode === "codex-login") {
  const r = await run("codex", ["login", "--device-auth"], { env: cliEnv(["CODEX_HOME"]), inherit: true });
  process.exit(r.code === 0 ? 0 : 1);
} else if (mode === "once") {
  const force = rest.includes("--force") || target === "--force";
  let failed = false;
  for (const provider of PROVIDERS.filter((p) => target === "all" || target === "--force" || p === target)) {
    await pass(provider, { force }).catch((e) => {
      failed = true;
      log(provider, "·", e.message);
    });
  }
  process.exit(failed ? 1 : 0);
} else if (mode === "specialists") {
  if (!SPECIALISTS_TOKEN) {
    log("SPECIALISTS_RUNNER_TOKEN absent : rien à faire");
    process.exit(1);
  }
  const at = process.argv.indexOf("--for");
  const span = at > 1 ? Number(process.argv[at + 1]) : 0;
  log(`pilote des spécialistes démarré · ${PROVIDERS.join(", ")} · app ${APP_URL}`);
  await Promise.all(PROVIDERS.map((provider) => specialistsLoop(provider, span > 0 ? Date.now() + span : 0)));
} else if (mode === "loop") {
  if (!RUNNER_TOKEN && !ADMIN_TOKEN) {
    log("IDEAS_RUNNER_TOKEN absent : rien à faire");
    process.exit(1);
  }
  log(`lanceur démarré · ${PROVIDERS.join(", ")} · app ${APP_URL}`);
  for (;;) {
    for (const provider of PROVIDERS) {
      await pass(provider).catch((e) => log(provider, "·", e.message));
    }
    await sleep(LOOP_MS);
  }
} else {
  console.error("usage : run.mjs loop | once <claude|codex|all> [--force] | check | codex-login | specialists [--for <ms>]");
  process.exit(2);
}
