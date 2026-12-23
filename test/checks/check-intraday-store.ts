/* Contrôle de isStorableBar (validation à l'écriture des bougies 5 min). */
import { isStorableBar } from "../../src/lib/marketdata/intraday-bars.ts";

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

const OPEN = Date.UTC(2026, 2, 2, 14, 30); // 9:30 ET, heure d'hiver
const STEP = 5 * 60_000;
const good = { t: OPEN, o: 100, h: 101, l: 99.5, c: 100.5, v: 1000 };

check("bougie saine", isStorableBar(good), true);
check("dernière bougie de séance (15:55)", isStorableBar({ ...good, t: OPEN + 77 * STEP }), true);
check("16:00 = hors séance", isStorableBar({ ...good, t: OPEN + 78 * STEP }), false);
check("pré-marché 9:25", isStorableBar({ ...good, t: OPEN - STEP }), false);
check("non alignée sur 5 min", isStorableBar({ ...good, t: OPEN + 60_000 }), false);
check("haut sous la clôture", isStorableBar({ ...good, h: 100.2 }), false);
check("bas au-dessus de l'ouverture", isStorableBar({ ...good, l: 100.1 }), false);
check("prix nul", isStorableBar({ ...good, l: 0, o: 0 }), false);
check("NaN", isStorableBar({ ...good, c: Number.NaN }), false);
check("volume nul accepté", isStorableBar({ ...good, v: 0 }), true);
check("volume négatif", isStorableBar({ ...good, v: -1 }), false);
// Heure d'été (9 mars 2026) : 13:30 UTC = 9:30 ET → acceptée ; 14:30 UTC en hiver aussi
check("ouverture en heure d'été", isStorableBar({ ...good, t: Date.UTC(2026, 2, 9, 13, 30) }), true);
check("13:30 UTC en hiver = pré-marché", isStorableBar({ ...good, t: Date.UTC(2026, 2, 2, 13, 30) }), false);

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Tous les contrôles intraday-store passent.");
