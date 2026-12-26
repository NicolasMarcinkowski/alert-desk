/* Contrôle des primes réelles de la passerelle IBKR : fichiers échangés, fraîcheur, réservation au titulaire (pur). */
import {
  MAX_WANTED_OPTIONS,
  parseOptionQuotes,
  wantedFile,
  wantedOptions,
} from "../../src/lib/marketdata/ibkr-options.ts";
import {
  quoteMid,
  realPremium,
  realQuote,
  realQuotesOf,
  setRealQuotes,
} from "../../src/lib/plans/real-quotes.ts";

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

// --- Contrats demandés à la passerelle
const nvda = { occSymbol: "NVDA270115C00140000", symbol: "NVDA", expiry: "2027-01-15", strike: 140, putCall: "CALL" as const };
const spy = { occSymbol: "SPY270129P00730000", symbol: "SPY", expiry: "2027-01-29", strike: 730, putCall: "PUT" as const };
check("contrats au format de la passerelle", wantedOptions([nvda, spy]), [
  { key: "NVDA270115C00140000", symbol: "NVDA", expiry: "20270115", strike: 140, right: "C" },
  { key: "SPY270129P00730000", symbol: "SPY", expiry: "20270129", strike: 730, right: "P" },
]);
check("deux plans sur le même contrat : une ligne", wantedOptions([nvda, { ...nvda }]).length, 1);
check("titre qu'IBKR ne résout pas tel quel : ignoré", wantedOptions([{ ...nvda, symbol: "BRK.B" }, spy]).map((o) => o.symbol), ["SPY"]);
check("échéance mal formée ou strike nul : ignorés", wantedOptions([{ ...nvda, expiry: "20270115" }, { ...spy, strike: 0 }]), []);
const many = Array.from({ length: 25 }, (_, i) => ({ ...nvda, occSymbol: `K${i}`, strike: 100 + i }));
check("plafond de contrats", [MAX_WANTED_OPTIONS, wantedOptions(many).length, wantedOptions(many)[19].key], [20, 20, "K19"]);
check("fichier écrit", wantedFile(wantedOptions([nvda])), '{"options":[{"key":"NVDA270115C00140000","symbol":"NVDA","expiry":"20270115","strike":140,"right":"C"}]}');
check("aucun plan : liste vide", wantedFile([]), '{"options":[]}');

// --- Lecture de l'instantané de la passerelle
const NOW = Date.UTC(2027, 0, 4, 15, 0, 0);
const snap = (options: unknown) => JSON.stringify({ SPY: { price: 740, ts: NOW - 5000 }, options });
const read = (options: unknown) => [...parseOptionQuotes(snap(options), NOW)];
check("cotation fraîche", read({ A: { bid: 7.9, ask: 8.1, ts: NOW - 2000 } }), [["A", { bid: 7.9, ask: 8.1, ts: NOW - 2000 }]]);
check("tick d'il y a 60 s : encore lu", read({ A: { bid: 7.9, ask: 8.1, ts: NOW - 60_000 } }).length, 1);
check("tick d'il y a 61 s : périmé", read({ A: { bid: 7.9, ask: 8.1, ts: NOW - 61_000 } }), []);
check("horodatage futur : ignoré", read({ A: { bid: 7.9, ask: 8.1, ts: NOW + 1 } }), []);
check("pas d'acheteur (−1 chez IBKR)", read({ A: { bid: -1, ask: 8.1, ts: NOW } }), []);
check("vendeur sous l'acheteur", read({ A: { bid: 8.2, ask: 8.1, ts: NOW } }), []);
check("valeurs non numériques", read({ A: { bid: "7.9", ask: 8.1, ts: NOW }, B: { bid: 7.9, ask: null, ts: NOW }, C: { bid: 7.9, ask: 8.1, ts: "x" }, D: null }), []);
check("une ligne mauvaise n'empêche pas les autres", read({ A: { bid: 0, ask: 1, ts: NOW }, B: { bid: 1, ask: 1.1, ts: NOW } }).map(([k]) => k), ["B"]);
check("instantané sans options (passerelle au repos)", [...parseOptionQuotes('{"SPY":{"price":740,"ts":1}}', NOW)], []);
check("options en tableau, texte illisible, fichier vide", [read([1, 2]), [...parseOptionQuotes("{", NOW)], [...parseOptionQuotes("", NOW)]], [[], [], []]);

// --- Milieu de fourchette : refusé au-delà de 15 % du milieu
// 7,90 / 8,10 : milieu 8,00, fourchette 2,5 % ; 7,45 / 8,55 : 13,75 % ; 7,00 / 9,00 : 25 %
check("milieu d'une fourchette serrée", quoteMid({ bid: 7.9, ask: 8.1, ts: NOW }), 8);
check("fourchette de 13,75 % : acceptée", quoteMid({ bid: 7.45, ask: 8.55, ts: NOW }), 8);
check("fourchette de 25 % : refusée", quoteMid({ bid: 7, ask: 9, ts: NOW }), null);

// --- Réservé au titulaire de l'abonnement
setRealQuotes("owner", new Map([
  ["A", { bid: 7.9, ask: 8.1, ts: NOW - 2000 }],
  ["WIDE", { bid: 7, ask: 9, ts: NOW - 2000 }],
  ["OLD", { bid: 1, ask: 1.1, ts: NOW - 50_000 }],
]));
check("le titulaire lit sa cotation", realQuote("owner", "A", NOW), { bid: 7.9, ask: 8.1, ts: NOW - 2000 });
check("un autre utilisateur ne lit rien", [realQuote("other", "A", NOW), realPremium("other", "A", NOW), [...realQuotesOf("other", NOW)]], [null, null, []]);
check("contrat sans cotation", realQuote("owner", "ZZZ", NOW), null);
check("prime réelle = milieu", realPremium("owner", "A", NOW), 8);
check("fourchette trop large : pas de prime réelle, mais la cotation reste lisible", [realPremium("owner", "WIDE", NOW), realQuote("owner", "WIDE", NOW)?.bid], [null, 7]);
// La relève a pris du retard : la cotation de 50 s en a 70 à la lecture
check("âge rejugé à la lecture", [realQuote("owner", "OLD", NOW)?.bid, realQuote("owner", "OLD", NOW + 20_000)], [1, null]);
check("toutes les cotations fraîches du titulaire", [...realQuotesOf("owner", NOW + 20_000).keys()], ["A", "WIDE"]);
setRealQuotes(null, new Map([["A", { bid: 7.9, ask: 8.1, ts: NOW }]]));
check("passerelle non configurée : personne ne lit", realQuote("owner", "A", NOW), null);

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Primes réelles : tous les contrôles passent.");
