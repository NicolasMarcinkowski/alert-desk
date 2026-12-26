// Sonde de santé Docker : même adresse IPv4 dans le Compose, le workflow et le script du NAS,
// et essai hors ligne du script (faux docker, faux dossier du NAS). Aucun conteneur n'est touché.
// usage : node test/check-healthcheck.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");
const OLD = "http://localhost:3000/login";
const NEW = "http://127.0.0.1:3000/login";
const SCRIPT = path.join(root, "scripts/healthcheck-ipv4.sh");

// ── Le dépôt : une seule adresse de sonde, celle du workflow ──
const compose = read("docker-compose.prod.yaml");
const workflow = read(".github/workflows/deploy.yml");
assert.equal(compose.split(NEW).length - 1, 1, "le Compose sonde /login en 127.0.0.1, une fois");
assert.ok(!compose.includes("localhost:3000"), "plus de sonde en localhost dans le Compose");
assert.ok(workflow.includes(`wget -q -O /dev/null ${NEW}`), "le workflow attend la même adresse");
assert.match(compose, /interval: 30s\n\s+timeout: 5s\n\s+retries: 3\n\s+start_period: 40s/, "délais de la sonde inchangés");
assert.match(compose, /wget -q -O \/dev\/null http:\/\/127\.0\.0\.1:3000\/login \|\| exit 1/, "contrôle HTTP conservé");
const script = read("scripts/healthcheck-ipv4.sh");
assert.ok(script.includes(`OLD="${OLD}"`) && script.includes(`NEW="${NEW}"`), "le script corrige vers l'adresse du dépôt");
for (const line of script.split("\n").filter((l) => /docker compose .* config/.test(l))) {
  assert.ok(line.includes("config --quiet"), "Compose n'est jamais validé en imprimant ses variables");
}

// ── Faux docker : note chaque appel, « recrée » app avec la sonde du fichier, répond à inspect ──
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const dir = __dirname, args = process.argv.slice(2);
try { fs.readFileSync(0); } catch {} // avale l'entrée standard, comme le vrai docker peut le faire
const state = (name, value) => value === undefined
  ? (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), "utf8") : "")
  : fs.writeFileSync(path.join(dir, name), String(value));
fs.appendFileSync(path.join(dir, "calls.log"), args.join(" ") + "\\n");
if (args[0] === "compose") {
  const main = fs.readFileSync(args[2], "utf8");
  if (args.includes("config")) {
    if (state("refuse") === "always") { console.error("compose: fichier invalide"); process.exit(15); }
    if (state("refuse") === "new" && main.includes("${NEW}")) { console.error("compose: fichier invalide"); process.exit(15); }
    process.exit(0);
  }
  if (args.includes("up")) { state("probe", main.includes("${NEW}") ? "${NEW}" : "${OLD}"); state("polls", 0); process.exit(0); }
  process.exit(64);
}
if (args[0] === "inspect") {
  const format = args[2], probe = state("probe");
  if (!probe) process.exit(1); // conteneur absent
  const works = probe === "${NEW}" && state("never") !== "1";
  const polls = Number(state("polls") || 0);
  if (format === "{{.State.Health.Status}}") { state("polls", polls + 1); console.log(works ? (polls >= 2 ? "healthy" : "starting") : "unhealthy"); }
  else if (format.includes("Health.Log")) console.log(works ? "0 ".repeat(Math.min(polls, 5)) : "1 1 1 ");
  else if (format.includes("Healthcheck.Test")) console.log(JSON.stringify(["CMD-SHELL", "wget -q -O /dev/null " + probe + " || exit 1"]));
  else console.log("abc1234");
  process.exit(0);
}
process.exit(64);
`;

// Compose du NAS : celui du dépôt d'avant la correction, plus des réglages locaux à préserver.
const nasCompose = compose
  .replace(NEW, OLD)
  .replace('- "3020:3000"', '- "3999:3000" # port local du NAS')
  .replace("- TZ=UTC", "- TZ=UTC\n      - REGLAGE_LOCAL=conservé");
assert.ok(nasCompose.includes(OLD) && nasCompose.includes("3999:3000") && nasCompose.includes("REGLAGE_LOCAL"));

const dirs = [];
function nas({ content = nasCompose, ibkr = true, runner = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "healthcheck-test-"));
  dirs.push(dir);
  mkdirSync(path.join(dir, "bin"));
  writeFileSync(path.join(dir, "bin/docker"), FAKE);
  chmodSync(path.join(dir, "bin/docker"), 0o755);
  writeFileSync(path.join(dir, "docker-compose.prod.yaml"), content);
  chmodSync(path.join(dir, "docker-compose.prod.yaml"), 0o640);
  if (ibkr) writeFileSync(path.join(dir, "ibkr.env"), "");
  if (runner) writeFileSync(path.join(dir, "ai-runner.env"), "");
  const fake = (name, value) => writeFileSync(path.join(dir, "bin", name), String(value));
  const run = (...args) => {
    // run.stdin : le script arrive par l'entrée standard (ssh <nas> 'sh -s apply' < script)
    const r = spawnSync(process.env.TEST_SH || "sh", run.stdin ? ["-s", ...args] : [SCRIPT, ...args], {
      cwd: dir,
      encoding: "utf8",
      input: run.stdin ? script : "",
      env: { PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, POLL_SECONDS: "1", WAIT_SECONDS: "0", ...run.env },
    });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  run.env = {};
  const file = () => readFileSync(path.join(dir, "docker-compose.prod.yaml"), "utf8");
  const backups = () => readdirSync(dir).filter((f) => f.includes(".bak-"));
  const calls = () => (existsSync(path.join(dir, "bin/calls.log")) ? readFileSync(path.join(dir, "bin/calls.log"), "utf8").trim().split("\n") : []);
  return { dir, run, fake, file, backups, calls };
}
const ALL = "-f docker-compose.prod.yaml -f infra/ibkr/compose.yaml -f infra/ai-runner/compose.yaml";

// 1. Correction complète, passerelle et lanceur en service
{
  const n = nas();
  n.fake("probe", OLD); // le conteneur en service sonde encore localhost
  let r = n.run("status");
  assert.equal(r.code, 0);
  assert.match(r.out, /fichier : localhost \(à corriger\)/);
  assert.match(r.out, /conteneur : unhealthy/);
  assert.ok(n.calls().every((c) => c.startsWith("inspect")), "status ne lance que des lectures");
  assert.equal(n.file(), nasCompose, "status ne modifie rien");

  // chaque lecture d'état du faux docker vaut un contrôle de plus : trois lectures suffisent
  n.run.env = { WAIT_SECONDS: "3", POLL_SECONDS: "1" };
  r = n.run("apply");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /OK : healthy sur 3 contrôles d'affilée/);
  assert.equal(n.file(), nasCompose.replace(OLD, NEW), "une seule ligne change, les réglages locaux restent");
  assert.ok(n.file().includes("3999:3000") && n.file().includes("REGLAGE_LOCAL=conservé"));
  assert.equal(n.backups().length, 1);
  assert.equal(readFileSync(path.join(n.dir, n.backups()[0]), "utf8"), nasCompose, "la sauvegarde est le fichier d'origine");
  assert.equal(statSync(path.join(n.dir, "docker-compose.prod.yaml")).mode & 0o777, 0o640, "droits du fichier conservés");
  const composeCalls = n.calls().filter((c) => c.startsWith("compose"));
  assert.deepEqual(composeCalls, [
    `compose ${ALL} config --quiet`,
    `compose ${ALL} config --quiet`,
    `compose ${ALL} up -d --no-deps app`,
  ], "mêmes fichiers Compose que le workflow, seul app est recréé");

  // 2. Relance : rien à corriger, rien de plus à sauvegarder
  r = n.run("apply");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /déjà en 127\.0\.0\.1/);
  assert.equal(n.backups().length, 1, "pas de seconde sauvegarde");
  assert.equal(n.file(), nasCompose.replace(OLD, NEW));

  // 3. Retour arrière : le fichier d'origine revient, app est recréé avec lui
  r = n.run("rollback");
  assert.equal(r.code, 0, r.out);
  assert.equal(n.file(), nasCompose, "retour au fichier d'origine, octet pour octet");
  assert.equal(n.calls().filter((c) => c.startsWith("compose")).at(-1), `compose ${ALL} up -d --no-deps app`);
  assert.match(r.out, /conteneur : unhealthy/, "le retour arrière ramène bien l'ancienne sonde");
}

// 4. Ni passerelle ni lanceur : seul le fichier principal est passé à Compose
{
  const n = nas({ ibkr: false, runner: false });
  n.run.env = { WAIT_SECONDS: "3", POLL_SECONDS: "1" };
  assert.equal(n.run("apply").code, 0);
  assert.ok(n.calls().includes("compose -f docker-compose.prod.yaml up -d --no-deps app"));
}

// 4 bis. Script reçu par l'entrée standard (ssh … 'sh -s apply' < script) : docker ne doit pas l'avaler
{
  const n = nas();
  n.fake("probe", OLD);
  n.run.stdin = true;
  n.run.env = { WAIT_SECONDS: "3", POLL_SECONDS: "1" };
  let r = n.run("apply");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /OK : healthy sur 3 contrôles d'affilée/);
  assert.equal(n.file(), nasCompose.replace(OLD, NEW));
  r = n.run("status");
  assert.match(r.out, /fichier : 127\.0\.0\.1\n.*conteneur : healthy/);
  r = n.run("rollback");
  assert.equal(r.code, 0, r.out);
  assert.equal(n.file(), nasCompose);
}

// 5. Sonde personnalisée sur le NAS : on ne touche à rien
{
  const custom = nasCompose.replace(OLD, "http://app.local/sante");
  const n = nas({ content: custom });
  const r = n.run("apply");
  assert.equal(r.code, 3);
  assert.match(r.out, /introuvable.*rien n'est modifié/);
  assert.equal(n.file(), custom);
  assert.equal(n.backups().length, 0);
  assert.equal(n.calls().length, 0, "aucun appel à docker");
}

// 6. Deux sondes en localhost : cas imprévu, refusé
{
  const twice = nasCompose + `\n# copie : ${OLD}\n`;
  const n = nas({ content: twice });
  assert.equal(n.run("apply").code, 3);
  assert.equal(n.file(), twice);
  assert.equal(n.backups().length, 0);
}

// 7. Compose refuse déjà le fichier du NAS : rien n'est modifié
{
  const n = nas();
  n.fake("refuse", "always");
  const r = n.run("apply");
  assert.equal(r.code, 1);
  assert.match(r.out, /refuse déjà le fichier actuel/);
  assert.equal(n.file(), nasCompose);
  assert.equal(n.backups().length, 0);
  assert.ok(!n.calls().some((c) => c.includes(" up ")), "app n'est pas relancé");
}

// 8. Compose refuse le fichier corrigé : la sauvegarde est remise, app n'est pas relancé
{
  const n = nas();
  n.fake("refuse", "new");
  const r = n.run("apply");
  assert.equal(r.code, 1);
  assert.match(r.out, /sauvegarde remise/);
  assert.equal(n.file(), nasCompose);
  assert.equal(n.backups().length, 1);
  assert.ok(!n.calls().some((c) => c.includes(" up ")));
}

// 9. Le service ne répond pas : le script le dit et indique le retour arrière
{
  const n = nas();
  n.fake("never", "1");
  n.run.env = { WAIT_SECONDS: "1", POLL_SECONDS: "1" };
  const r = n.run("apply");
  assert.equal(r.code, 1);
  assert.match(r.out, /pas 3 contrôles réussis/);
  assert.match(r.out, /rollback/);
  assert.equal(n.file(), nasCompose.replace(OLD, NEW), "le fichier corrigé reste en place, la décision revient à l'exploitant");
}

// 10. Retour arrière sans sauvegarde, dossier sans Compose, mode inconnu
{
  const n = nas();
  assert.equal(n.run("rollback").code, 2);
  assert.equal(n.file(), nasCompose);
  assert.equal(n.run("autre").code, 2);
  rmSync(path.join(n.dir, "docker-compose.prod.yaml"));
  assert.equal(n.run("apply").code, 2);
}

for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
console.log("Sonde de santé : dépôt aligné sur 127.0.0.1, script du NAS vérifié (11 scénarios).");
