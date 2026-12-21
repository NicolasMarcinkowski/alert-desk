/* Résout l'alias "@/..." du projet vers src/ (+ les imports relatifs sans
 * extension) pour exécuter les modules TS PURS sous Node sans build :
 *
 *   node --experimental-transform-types --loader ./test/checks/alias-loader.mjs test/checks/check-replay.ts
 *
 * Ne fonctionne que pour les modules sans I/O (indicators, replay, strategies,
 * parseChartBars, iv-rank) — tout ce qui importe prisma est hors périmètre. */
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve as resolvePath } from "node:path";

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

function tryCandidates(base, context, next) {
  const candidates = [
    base.endsWith(".ts") ? base : `${base}.ts`,
    `${base}/index.ts`,
  ];
  for (const c of candidates) {
    if (existsSync(c)) return next(pathToFileURL(c).href, context);
  }
  return null;
}

export function resolve(specifier, context, next) {
  if (specifier.startsWith("@/")) {
    const hit = tryCandidates(SRC + specifier.slice(2), context, next);
    if (hit) return hit;
  }
  // Imports relatifs sans extension à l'intérieur de src/ (./rate-limiter)
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL?.startsWith("file://") &&
    fileURLToPath(context.parentURL).startsWith(SRC) &&
    !/\.[a-z]+$/.test(specifier)
  ) {
    const parentDir = dirname(fileURLToPath(context.parentURL));
    const hit = tryCandidates(resolvePath(parentDir, specifier), context, next);
    if (hit) return hit;
  }
  return next(specifier, context);
}
