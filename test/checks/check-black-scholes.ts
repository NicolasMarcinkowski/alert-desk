/* Contrôle du prix Black-Scholes et de la volatilité implicite (valeurs de référence calculées à part avec math.erf). */
import { impliedVol, price } from "../../src/lib/options/black-scholes.ts";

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
// L'approximation de la loi normale du module est exacte à 1e-7 près : on compare à 3 décimales
const r3 = (v: number | null) => (v === null ? null : Math.round(v * 1e3) / 1e3);

check("call à la monnaie, 1 an, 20 %", r3(price(100, 100, 1, 0, 0.2, true)), 7.966);
check("put à la monnaie, 1 an, 20 % (taux nul : même prix)", r3(price(100, 100, 1, 0, 0.2, false)), 7.966);
check("call dans la monnaie, 6 mois, 30 %", r3(price(110, 100, 0.5, 0, 0.3, true)), 14.746);
check("put hors de la monnaie, 6 mois, 30 %", r3(price(110, 100, 0.5, 0, 0.3, false)), 4.746);
// Parité call − put = S − K à taux nul
check("parité call-put", r3(price(110, 100, 0.5, 0, 0.3, true) - price(110, 100, 0.5, 0, 0.3, false)), 10);
check("call 150 à 21 jours, 40 %", r3(price(151.2, 150, 21 / 365, 0, 0.4, true)), 6.382);
check("put 595 à 30 jours, 18 %", r3(price(602.14, 595, 30 / 365, 0, 0.18, false)), 9.079);
check("à l'échéance : valeur intrinsèque du call", price(155, 150, 0, 0, 0.4, true), 5);
check("à l'échéance : put hors de la monnaie", price(155, 150, 0, 0, 0.4, false), 0);
check("volatilité nulle : valeur intrinsèque", price(140, 150, 0.1, 0, 0, false), 10);
check("cours invalide", price(0, 150, 0.1, 0, 0.4, true), 0);

// Volatilité implicite : on retrouve celle qui a servi à calculer la prime
check("implicite du call 150", r3(impliedVol(price(151.2, 150, 21 / 365, 0, 0.4, true), 151.2, 150, 21 / 365, 0, true)), 0.4);
check("implicite du put 595", r3(impliedVol(price(602.14, 595, 30 / 365, 0, 0.18, false), 602.14, 595, 30 / 365, 0, false)), 0.18);
check("implicite forte (120 %)", r3(impliedVol(price(50, 55, 14 / 365, 0, 1.2, true), 50, 55, 14 / 365, 0, true)), 1.2);
// Un call 150 vaut au moins 10 quand le cours est à 160 : une prime de 9 n'a pas de volatilité
check("prime sous la valeur intrinsèque", impliedVol(9, 160, 150, 21 / 365, 0, true), null);
check("prime au-delà de 500 % de volatilité", impliedVol(140, 151.2, 150, 21 / 365, 0, true), null);
check("prime nulle", impliedVol(0, 151.2, 150, 21 / 365, 0, true), null);
check("contrat échu", impliedVol(5, 151.2, 150, 0, 0, true), null);

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Black-Scholes : tous les contrôles passent.");
