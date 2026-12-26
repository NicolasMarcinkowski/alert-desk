/* Contrôle du brief du matin (pur). */
import { briefMessage, buildBrief, type BriefInput } from "../../src/lib/plans/brief.ts";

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

const nvda = { label: "NVDA 16 JAN 27 150 C", symbol: "NVDA", quantity: 2, entryPremium: 5.3, targetSpot: 160, stopSpot: 144, last: 151.2, dte: 21, exitByDue: false };
const spy = { label: "SPY 31 DÉC 26 595 P", symbol: "SPY", quantity: 1, entryPremium: 4.9, targetSpot: 590, stopSpot: 608, last: 602.14, dte: 5, exitByDue: false };
const input: BriefInput = {
  plans: [nvda, spy],
  // La position importée du même put, et une option à 7 jours pile (hors seuil)
  positions: [{ label: "SPY 31 DÉC 26 595 P", dte: 5 }, { label: "AAPL 2 JAN 27 250 C", dte: 7 }],
  capital: 50_000, fxToBase: 1, maxOpenPlans: 3, macro: [],
};

// Distances : NVDA objectif 5,82 %, stop 4,76 % ; SPY objectif 2,02 %, stop 0,97 % → le plus proche
// Débours : 1 060 + 490 = 1 550 = 3,1 % de 50 000
const lines = buildBrief(input);
check("lignes", lines.map((l) => [l.key, l.text]), [
  ["plans", "2 ouverts · SPY à 1,0 % de son stop"],
  ["expirations", "1 sous 7 jours · SPY 31 DÉC 26 595 P"],
  ["risk", "2 plans sur 3 autorisés · 3,1 % du capital engagé"],
]);
check("message", briefMessage(lines), [
  "ALERT DESK — Brief du matin",
  "Plans : 2 ouverts · SPY à 1,0 % de son stop",
  "Échéances : 1 sous 7 jours · SPY 31 DÉC 26 595 P",
  "Risque : 2 plans sur 3 autorisés · 3,1 % du capital engagé",
].join("\n"));

const text = (i: BriefInput) => buildBrief(i).map((l) => l.text);
check("rien à dire : aucune ligne", buildBrief({ ...input, plans: [], positions: [] }), []);
check("une échéance de portefeuille sans plan", text({ ...input, plans: [], positions: [{ label: "MSFT 30 DÉC 26 480 C", dte: 4 }] }), ["1 sous 7 jours · MSFT 30 DÉC 26 480 C"]);
check("un seul plan, sans cours ni capital", text({ ...input, plans: [{ ...nvda, last: null }], positions: [], capital: null }), ["1 ouvert", "1 plan sur 3 autorisés"]);
check("le plus proche est un objectif", text({ ...input, plans: [{ ...nvda, last: 158.5 }], positions: [] })[0], "1 ouvert · NVDA à 0,9 % de son objectif");
check("plan sans niveaux : pas de distance", text({ ...input, plans: [{ ...nvda, targetSpot: null, stopSpot: null }], positions: [] })[0], "1 ouvert");
// La plus proche d'abord, les autres comptées
check("plusieurs échéances", text({ ...input, plans: [], positions: [{ label: "B", dte: 6 }, { label: "A", dte: 2 }, { label: "C", dte: 3 }] }), ["3 sous 7 jours · A et 2 autres"]);
check("option déjà échue : plus une échéance à venir", buildBrief({ ...input, plans: [], positions: [{ label: "AAPL 8 JUL 26 190 C", dte: -171 }] }), []);
check("échéance du jour : comptée", text({ ...input, plans: [], positions: [{ label: "SPY 26 DÉC 26 600 C", dte: 0 }] }), ["1 sous 7 jours · SPY 26 DÉC 26 600 C"]);
check("date limite atteinte", buildBrief({ ...input, plans: [{ ...nvda, exitByDue: true }], positions: [] }).map((l) => [l.label, l.text])[1], ["Limites", "date limite atteinte · NVDA 16 JAN 27 150 C"]);
// Capital en euros, primes en dollars à 0,95 : 1 550 × 0,95 / 50 000 = 2,945 %
check("conversion du risque engagé", text({ ...input, fxToBase: 0.95 })[2], "2 plans sur 3 autorisés · 2,9 % du capital engagé");

// Annonces macro : en tête, et une annonce seule suffit à faire un brief
const macro = ["inflation US 14:30", "décision de la Fed jeu. 20:00"];
check("annonces en première ligne", buildBrief({ ...input, macro }).map((l) => [l.label, l.text])[0], ["Macro", "inflation US 14:30 · décision de la Fed jeu. 20:00 (heure de Paris)"]);
check("annonce sans plan ni échéance", buildBrief({ ...input, plans: [], positions: [], macro: [macro[0]] }).map((l) => l.text), ["inflation US 14:30 (heure de Paris)"]);

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Brief du matin : tous les contrôles passent.");
