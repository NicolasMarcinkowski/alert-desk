/* Contrôle numérique des helpers purs de l'historique options. */
import {
  percentileRank,
  lastUsTradingDay,
} from "../../src/lib/options/iv-rank.ts";

let failures = 0;
function check(label: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else {
    console.log(`ok   ${label}`);
  }
}

// percentileRank
check("rang médian", percentileRank([1, 2, 3, 4, 5], 3), 60); // 3/5 ≤ 3
check("rang max", percentileRank([1, 2, 3], 3), 100);
check("rang min", percentileRank([1, 2, 3], 0.5), 0);
check("échantillon vide", percentileRank([], 1), null);
check("doublons", percentileRank([2, 2, 2, 5], 2), 75);

// lastUsTradingDay (UTC) — jour courant en semaine, vendredi le week-end
check("lundi → lundi", lastUsTradingDay(Date.UTC(2026, 6, 27, 6)), "2026-07-27");
check("vendredi → vendredi", lastUsTradingDay(Date.UTC(2026, 6, 24, 6)), "2026-07-24");
check("samedi → vendredi", lastUsTradingDay(Date.UTC(2026, 6, 25, 6)), "2026-07-24");
check("dimanche → vendredi", lastUsTradingDay(Date.UTC(2026, 6, 26, 6)), "2026-07-24");
check("dimanche passage de mois", lastUsTradingDay(Date.UTC(2026, 7, 2, 6)), "2026-07-31"); // dim 2 août → ven 31 juil

if (failures > 0) {
  console.error(`\n${failures} échec(s)`);
  process.exit(1);
}
console.log("\nTous les contrôles iv-rank passent.");
