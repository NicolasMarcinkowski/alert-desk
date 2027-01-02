/* Contrôle du transport Yahoo partagé : identité par environnement et
 * portillon à priorités (aucun appel réseau). */
import {
  createPriorityGate,
  yahooOutcome,
  yahooSlot,
  yahooStatus,
  yahooUserAgent,
} from "../../src/lib/marketdata/yahoo-chart.ts";

let failures = 0;
function check(label: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failures++;
    console.error(`FAIL ${label}:\n  got  ${g}\n  want ${w}`);
  } else {
    console.log(`ok   ${label}`);
  }
}

// --- Identité : honnête, distincte par environnement, surchargeable
check("UA prod", yahooUserAgent({ NODE_ENV: "production" }), "Mozilla/5.0 (compatible; alert-desk/1.0)");
check("UA dev", yahooUserAgent({ NODE_ENV: "development" }), "Mozilla/5.0 (compatible; alert-desk-dev/1.0)");
check("UA prod ≠ dev", yahooUserAgent({ NODE_ENV: "production" }) !== yahooUserAgent({}), true);
check("UA surchargée", yahooUserAgent({ NODE_ENV: "production", YAHOO_USER_AGENT: "  x/1 " }), "x/1");
check("surcharge vide ignorée", yahooUserAgent({ NODE_ENV: "production", YAHOO_USER_AGENT: "  " }), "Mozilla/5.0 (compatible; alert-desk/1.0)");

// --- Priorités : budget de 2 par fenêtre de 1 s (marges larges : ce contrôle
// tourne en CI et conditionne le déploiement). On dépose 4 demandes
// « bulk » puis 1 « daily » puis 1 « quote ». Les 2 premiers créneaux partent
// tout de suite (bulk 1 et 2, rien d'autre n'attendait). À la fenêtre suivante,
// la cotation passe AVANT le journalier, lui-même avant les bulk restants.
const gate = createPriorityGate(2, 1000, 10);
const order: string[] = [];
const jobs: Promise<void>[] = [];
for (let i = 1; i <= 4; i++) {
  jobs.push(gate.acquire("bulk").then(() => void order.push(`bulk${i}`)));
}
await new Promise((r) => setTimeout(r, 150));
check("2 créneaux servis immédiatement", order, ["bulk1", "bulk2"]);
check("2 demandes en attente", gate.pending(), 2);
jobs.push(gate.acquire("daily").then(() => void order.push("daily")));
jobs.push(gate.acquire("quote").then(() => void order.push("quote")));
await Promise.all(jobs);
check("ordre de service", order, ["bulk1", "bulk2", "quote", "daily", "bulk3", "bulk4"]);
check("plus rien en attente", gate.pending(), 0);

// --- Espacement : 3 créneaux disponibles d'un coup, 80 ms mini entre deux départs
const spaced = createPriorityGate(3, 1000, 80);
const t0 = Date.now();
const stamps: number[] = [];
await Promise.all(
  [1, 2, 3].map(() => spaced.acquire("quote").then(() => void stamps.push(Date.now() - t0)))
);
check("espacement respecté", stamps[1] - stamps[0] >= 75 && stamps[2] - stamps[1] >= 75, true);

// --- Chaîne d'options : même budget, même disjoncteur que les bougies
check("place accordée, disjoncteur fermé", await yahooSlot("daily"), true);
yahooOutcome("ok");
check("succès compté dans l'état commun", yahooStatus().ok, 1);
yahooOutcome("rate_limited");
const after429 = yahooStatus();
check("un 429 de la chaîne ouvre le disjoncteur commun", [after429.rateLimited, after429.breakerOpen], [1, true]);
check("disjoncteur ouvert : aucune place, pas de tir", await yahooSlot("quote"), false);

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Tous les contrôles yahoo-transport passent.");
