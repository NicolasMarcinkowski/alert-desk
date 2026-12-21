/* Contrôle numérique des indicateurs (valeurs calculées à la main). */
import {
  atr,
  stdev,
  realizedVol,
  streak,
  sma,
} from "../../src/lib/indicators/index.ts";

let failures = 0;
function check(label: string, got: number | null, want: number | null, eps = 1e-9) {
  const ok =
    got === null || want === null
      ? got === want
      : Math.abs(got - want) <= eps;
  if (!ok) {
    failures++;
    console.error(`FAIL ${label}: got ${got}, want ${want}`);
  } else {
    console.log(`ok   ${label} = ${got}`);
  }
}

// sma inchangé (non-régression)
check("sma([1..5],5)", sma([1, 2, 3, 4, 5], 5), 3);

// atr — séries régulières : tous les TR valent 2 → ATR = 2
check(
  "atr régulier",
  atr([11, 12, 13, 14, 15], [9, 10, 11, 12, 13], [10, 11, 12, 13, 14], 2),
  2
);
// atr — gap : TR = |high − close précédent| domine
check("atr gap p=1", atr([10, 15], [9, 14], [9.5, 14.5], 1), 5.5);
check("atr court", atr([1, 2], [0, 1], [1, 2], 2), null);
check("atr désaligné", atr([1, 2, 3], [0, 1], [1, 2, 3], 1), null);

// stdev — population de [2,4,4,4,5,5,7,9] = 2 ; seules les `period` dernières comptent
check("stdev classique", stdev([2, 4, 4, 4, 5, 5, 7, 9], 8), 2);
check("stdev fenêtré", stdev([999, 2, 4, 4, 4, 5, 5, 7, 9], 8), 2);
check("stdev période 1", stdev([1, 2, 3], 1), null);

// realizedVol — rendements constants → 0 ; aller-retour ±ln(1.1) → ln(1.1)×√252
check("rv constant", realizedVol([100, 110, 121], 2), 0);
check(
  "rv aller-retour",
  realizedVol([100, 110, 100], 2),
  Math.log(1.1) * Math.sqrt(252)
);
check("rv close ≤ 0", realizedVol([100, -5, 100], 2), null);
check("rv trop court", realizedVol([100, 110], 2), null);

// streak — signé, l'égalité casse (convention figée des stratégies de fade)
check("streak hausse", streak([1, 2, 3, 4]), 3);
check("streak baisse", streak([4, 3, 2, 1]), -3);
check("streak égalité finale", streak([1, 2, 2]), 0);
check("streak cassé", streak([3, 1, 2, 3]), 2);
check("streak trop court", streak([5]), null);

if (failures > 0) {
  console.error(`\n${failures} échec(s)`);
  process.exit(1);
}
console.log("\nTous les contrôles indicateurs passent.");
