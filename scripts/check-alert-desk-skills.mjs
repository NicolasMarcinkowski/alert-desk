import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
const [flag, base] = process.argv.slice(2);
if (flag && (flag !== "--base" || !/^[a-f0-9]{7,40}$/i.test(base ?? ""))) {
  throw Error("Usage : node scripts/check-alert-desk-skills.mjs [--base SHA]");
}
const files = base
  ? git("diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--")
  : [
      ...git("diff", "--name-only", "--no-renames", "-z", "HEAD", "--"),
      ...git("ls-files", "--others", "--exclude-standard", "-z"),
    ];

const topics = {
  plateforme: /^(src\/|infra\/|prisma\/|README\.md|\.env\.example)/,
  radar:
    /radar|marketdata|\/indicators\/|instrumentation\.ts|\/notify\/|\/setups\/|schema\.prisma/i,
  options: /option|black-scholes|iv-rank|\/setups\/|\/occ\.ts/i,
  deploiement:
    /^(\.github\/workflows\/|infra\/|prisma\/|Dockerfile|docker-compose|\.dockerignore|\.env\.example|package\.json|yarn\.lock|scripts\/(backup|restore|healthcheck))/,
  amelioration:
    /^(test\/|(?:AGENTS|CLAUDE)\.md|docs\/opportunites|scripts\/check-alert-desk-skills|\.agents\/skills\/|src\/lib\/(radar|setups|options|opportunities|indicators)\/)/,
};
let issues = 0;
for (const [topic, match] of Object.entries(topics)) {
  const name = "alert-desk-" + topic;
  const dir = ".agents/skills/" + name + "/";
  const path = resolve(root, dir, "SKILL.md");
  const source = readFileSync(path, "utf8");
  if (
    !source.startsWith("---\nname: " + name + "\ndescription: ") ||
    !existsSync(resolve(root, dir, "agents/openai.yaml"))
  ) {
    console.error(name, "· métadonnées à vérifier");
    issues++;
  }
  for (const [, link] of source.matchAll(
    /\]\(((?:references|scripts)\/[^)]+)\)/g,
  )) {
    if (!existsSync(resolve(dirname(path), link))) {
      console.error(name, "· référence absente", link);
      issues++;
    }
  }
  const touched = files.filter(
    (f) => !f.startsWith(".agents/") && match.test(f),
  );
  if (touched.length) {
    const changed = files.some((f) => f.startsWith(dir));
    console.log(
      "-",
      name,
      changed
        ? "· modifications à contrôler"
        : "· à relire si le comportement change",
      "·",
      touched.length,
      "fichier(s)",
    );
  }
}
console.log("Contrôle structurel de cinq skills ·", issues, "anomalie(s).");
if (issues) process.exitCode = 1;
