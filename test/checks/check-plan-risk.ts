/* Contrôle des chiffres « avant d'acheter » et des règles de risque (pur). */
import { checkRules, orderNumbers, type OrderInput, type RiskContext } from "../../src/lib/plans/risk.ts";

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
const r4 = (v: number | null) => (v === null ? null : Math.round(v * 1e4) / 1e4);
const round = (n: ReturnType<typeof orderNumbers>) =>
  Object.fromEntries(Object.entries(n).map(([k, v]) => [k, r4(v)]));

// Call NVDA 150, 2 contrats à 5,30 ; objectif 160 ; cours 151,20 ; capital 50 000
const call: OrderInput = { symbol: "NVDA", putCall: "CALL", strike: 150, expiry: "2027-01-16", quantity: 2, entryPremium: 5.3, targetSpot: 160 };
const ctx: RiskContext = {
  today: "2026-12-26", spot: 151.2, capital: 50_000, fxToBase: 1,
  riskPerTradePct: 2, maxOpenPlans: 3, openSymbols: ["SPY"],
  earnings: { known: true, date: null, horizonDays: 45 },
};

// Débours 5,30 × 100 × 2 = 1 060 ; 1 060 / 50 000 = 2,12 % ; seuil 155,30 = +2,7116 % ;
// gain à 160 : (10 − 5,30) × 200 = 940 ; 940 / 1 060 = 0,8868
check("call : chiffres", round(orderNumbers(call, ctx)), {
  outlay: 1060, outlayPctOfCapital: 2.12, breakeven: 155.3, breakevenMovePct: 2.7116, gainAtTarget: 940, rewardRisk: 0.8868,
});
// Put SPY 595 à 4,90 ; objectif 590 ; cours 602,14 : seuil 590,10 = −1,9995 % ; gain (5 − 4,90) × 100 = 10
const put: OrderInput = { symbol: "SPY", putCall: "PUT", strike: 595, expiry: "2026-12-31", quantity: 1, entryPremium: 4.9, targetSpot: 590 };
check("put : chiffres", round(orderNumbers(put, { ...ctx, spot: 602.14 })), {
  outlay: 490, outlayPctOfCapital: 0.98, breakeven: 590.1, breakevenMovePct: -1.9995, gainAtTarget: 10, rewardRisk: 0.0204,
});
// Objectif qui ne couvre pas la prime : (3 − 5,30) × 200 = −460
check("objectif sous le seuil : gain négatif", r4(orderNumbers({ ...call, targetSpot: 153 }, ctx).gainAtTarget), -460);
check("objectif sous le strike : la prime entière est perdue", r4(orderNumbers({ ...call, targetSpot: 149 }, ctx).gainAtTarget), -1060);
check("sans objectif", [orderNumbers({ ...call, targetSpot: null }, ctx).gainAtTarget, orderNumbers({ ...call, targetSpot: null }, ctx).rewardRisk], [null, null]);
check("sans capital ni cours", [orderNumbers(call, { spot: null, capital: null, fxToBase: 1 }).outlayPctOfCapital, orderNumbers(call, { spot: null, capital: null, fxToBase: 1 }).breakevenMovePct], [null, null]);
// Capital en euros, option en dollars à 0,95 : 1 060 × 0,95 / 50 000 = 2,014 %
check("conversion vers la devise de base", r4(orderNumbers(call, { ...ctx, fxToBase: 0.95 }).outlayPctOfCapital), 2.014);

// --- Règles
const res = checkRules(call, ctx);
check("cinq règles, dans l'ordre", res.rules.map((r) => r.key), ["risk", "open", "symbol", "earnings", "expiry"]);
check("libellés", res.rules.map((r) => r.label), [
  "Risque par trade : 2,0 % au plus", "Plans ouverts : 3 au plus", "Un seul plan par titre",
  "Pas de résultats avant l'échéance", "Échéance d'au moins 7 jours",
]);
check("verdicts", res.rules.map((r) => r.ok), [false, true, true, true, true]);
check("détails", res.rules.map((r) => r.detail), ["2,1 %", "ce serait le 2ᵉ", "aucun autre sur NVDA", "aucune d'ici l'échéance", "21 j"]);
check("une règle non tenue", res.broken, 1);
// Un contrat = 530 / 50 000 = 1,06 % : un seul tient sous 2 %
check("comment revenir sous la limite", res.hint, "Avec 1 contrat, le risque revient à 1,1 %.");

const rule = (key: string, o: OrderInput = call, c: RiskContext = ctx) => {
  const r = checkRules(o, c).rules.find((x) => x.key === key)!;
  return [r.ok, r.detail];
};
check("risque tenu à 1 contrat", rule("risk", { ...call, quantity: 1 }), [true, "1,1 %"]);
check("risque tenu : pas de conseil", checkRules({ ...call, quantity: 1 }, ctx).hint, null);
check("risque pile à la limite : tenu", rule("risk", { ...call, entryPremium: 5, quantity: 2 }), [true, "2,0 %"]);
check("capital non renseigné : invérifiable", rule("risk", call, { ...ctx, capital: null }), [null, "capital à renseigner"]);
check("invérifiable ne compte pas comme non tenue", checkRules(call, { ...ctx, capital: null }).broken, 0);
// Capital 10 000 : un contrat = 5,3 %
check("même un contrat dépasse", checkRules(call, { ...ctx, capital: 10_000 }).hint, "Même un seul contrat dépasse ta limite de risque.");
// Capital 200 000, limite 2 % = 4 000 ; 10 contrats = 5 300 ; 7 contrats = 3 710 = 1,855 %
check("plusieurs contrats possibles", checkRules({ ...call, quantity: 10 }, { ...ctx, capital: 200_000 }).hint, "Avec 7 contrats, le risque revient à 1,9 %.");
check("premier plan", rule("open", call, { ...ctx, openSymbols: [] }), [true, "ce serait le 1ᵉʳ"]);
check("troisième plan sur trois : tenu", rule("open", call, { ...ctx, openSymbols: ["SPY", "QQQ"] }), [true, "ce serait le 3ᵉ"]);
check("déjà trois plans", rule("open", call, { ...ctx, openSymbols: ["SPY", "QQQ", "AAPL"] }), [false, "déjà 3 ouverts"]);
check("déjà un plan sur le titre", rule("symbol", call, { ...ctx, openSymbols: ["NVDA"] }), [false, "déjà un plan sur NVDA"]);
check("ETF : sans résultats", rule("earnings", call, { ...ctx, earnings: null }), [true, "titre sans résultats"]);
check("date inconnue : non tenue (fail-closed)", rule("earnings", call, { ...ctx, earnings: { known: false, date: null, horizonDays: 45 } }), [false, "date de résultats inconnue"]);
check("résultats avant l'échéance", rule("earnings", call, { ...ctx, earnings: { known: true, date: "2027-01-12", horizonDays: 45 } }), [false, "publication le 12/01, avant"]);
check("résultats le jour de l'échéance : non tenue", rule("earnings", call, { ...ctx, earnings: { known: true, date: "2027-01-16", horizonDays: 45 } }), [false, "publication le 16/01, avant"]);
check("résultats après l'échéance", rule("earnings", call, { ...ctx, earnings: { known: true, date: "2027-01-28", horizonDays: 45 } }), [true, "publication le 28/01, après"]);
// 26 déc. → 19 mars = 83 jours : au-delà des 45 jours du calendrier
check("échéance au-delà du calendrier : invérifiable", rule("earnings", { ...call, expiry: "2027-03-19" }), [null, "calendrier connu sur 45 jours"]);
check("échéance à 5 jours", rule("expiry", put), [false, "5 j"]);
check("échéance à 7 jours pile : tenue", rule("expiry", { ...call, expiry: "2027-01-02" }), [true, "7 j"]);

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Avant d'acheter : tous les contrôles passent.");
