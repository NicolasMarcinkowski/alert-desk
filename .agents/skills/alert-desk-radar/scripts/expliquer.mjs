import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [file, duration, cutoff] = process.argv.slice(2);
const minutes = Number(duration);
const now = Date.parse(cutoff);
if (!file || ![5, 15, 60, 390].includes(minutes) || !Number.isFinite(now) ||
    !/(Z|[+-]\d\d:\d\d)$/.test(cutoff)) {
  throw Error("Usage : expliquer.mjs bougies.json 5|15|60|390 date-ISO-avec-fuseau");
}
const { strategyVersion, clean, evaluate, minute, step } = await import(
  pathToFileURL(resolve("src/lib/radar/patterns.ts")).href
);
const raw = JSON.parse(await readFile(file, "utf8"));
if (!Array.isArray(raw)) throw Error("Tableau de bougies requis");
const bars = clean(raw.map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v })), now);
const { last, stats } = evaluate(bars, minutes, new Map(bars.map(b => [b.t, b])));
if (!last) throw Error("Aucune bougie complète à la date choisie");
const exclusions = [];
if (minutes === 390) exclusions.push("quotidien");
if (minute(last.end) >= 900) exclusions.push("15 h ou plus tard à New York");
if (now - last.end >= step) exclusions.push("clôture trop ancienne");
if (last.score < 80) exclusions.push("score inférieur à 80");
console.log(JSON.stringify({
  strategyVersion,
  minutes, coupure: new Date(now).toISOString(), bougiesSource: bars.length,
  fin: new Date(last.end).toISOString(), signal: last,
  exclusionsAvantArbitrage: exclusions, simulationsParFigure: stats
}, null, 2));
