/* Contrôle du découpage des exécutions en trades (round-trips), dont les
 * positions antérieures à l'historique importé. Valeurs posées à la main. */
import { fromUnits, segmentTrips, toUnits, type SegmentFill } from "../../src/lib/sync/trip-segments.ts";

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
function throws(label: string, fn: () => unknown) {
  try {
    fn();
    failures++;
    console.error(`FAIL ${label}: aucune erreur levée`);
  } catch {
    console.log(`ok   ${label}`);
  }
}

// Fills numérotés f1, f2… à une minute d'intervalle : "B 100" = achat de 100
const day = (n: number) => new Date(Date.UTC(2026, 11, 14, 15, n));
function fills(...orders: string[]): SegmentFill[] {
  return orders.map((o, i) => {
    const [side, quantity] = o.split(" ");
    return {
      id: `f${i + 1}`,
      dedupeKey: `k${i + 1}`,
      side: side === "B" ? "BUY" : "SELL",
      quantity,
      tradeTime: day(i + 1),
    };
  });
}
/** Résumé lisible : clé, sens, état, quantité max, fills, origine. */
function summary(orders: string[], initial?: string) {
  const { trips, placements } = segmentTrips(fills(...orders), initial);
  return {
    trips: trips.map(
      (t) =>
        `${t.openExecutionKey} ${t.direction} ${t.closedAt ? "clos" : "ouvert"} max=${t.maxQuantity}` +
        ` [${t.fillIds.join(",")}]${t.openedBeforeHistory ? " avant-historique" : ""}`
    ),
    after: placements.map((p) => p.after),
  };
}

// ── Conversions exactes ──
check("100.0000 → dix-millièmes", toUnits("100.0000").toString(), "1000000");
check("-0.5 → dix-millièmes", toUnits("-0.5").toString(), "-5000");
check("0.0001", toUnits("0.0001").toString(), "1");
check("retour en texte", [fromUnits(BigInt(1000000)), fromUnits(BigInt(-5000)), fromUnits(BigInt(7501)), fromUnits(BigInt(0))], ["100", "-0.5", "0.7501", "0"]);
throws("notation exponentielle refusée", () => toUnits("1e3"));
throws("cinq décimales refusées", () => toUnits("1.23456"));
throws("texte refusé", () => toUnits("abc"));

// ── Sans position antérieure (compte manuel, ou titre acheté dans l'historique) ──
check("aucun fill", summary([]), { trips: [], after: [] });
check("achat puis vente", summary(["B 100", "S 100"]), {
  trips: ["k1 LONG clos max=100 [f1,f2]"],
  after: ["100", "0"],
});
check("renforts et sorties partielles", summary(["B 100", "B 50", "S 30", "S 120"]), {
  trips: ["k1 LONG clos max=150 [f1,f2,f3,f4]"],
  after: ["100", "150", "120", "0"],
});
check("deux cycles, le second vendeur", summary(["B 10", "S 10", "S 5", "B 5"]), {
  trips: ["k1 LONG clos max=10 [f1,f2]", "k3 SHORT clos max=5 [f3,f4]"],
  after: ["10", "0", "-5", "0"],
});
check("position encore ouverte", summary(["B 3", "S 1"]), {
  trips: ["k1 LONG ouvert max=3 [f1,f2]"],
  after: ["3", "2"],
});
check("vente à découvert sans relevé : reste un SHORT", summary(["S 100"]), {
  trips: ["k1 SHORT ouvert max=100 [f1]"],
  after: ["-100"],
});
check("fractions d'action", summary(["B 0.5", "B 0.25", "S 0.75"]), {
  trips: ["k1 LONG clos max=0.75 [f1,f2,f3]"],
  after: ["0.5", "0.75", "0"],
});
// Limite connue et assumée : la traversée de zéro ne coupe pas le trip
check("traversée de zéro : un seul trip jusqu'au retour à plat", summary(["B 100", "S 150", "B 50"]), {
  trips: ["k1 LONG clos max=100 [f1,f2,f3]"],
  after: ["100", "-50", "0"],
});

// ── Position antérieure à l'historique ──
// Le cas du défaut : 100 titres détenus avant le premier relevé, vendus, puis
// un nouvel aller-retour. Avant : deux SHORT, le second ouvert pour toujours.
check("vente d'un titre déjà détenu, puis nouvel aller-retour", summary(["S 100", "B 100", "S 100"], "100"), {
  trips: ["k1 LONG clos max=100 [f1] avant-historique", "k2 LONG clos max=100 [f2,f3]"],
  after: ["0", "100", "0"],
});
check("sorties partielles d'une position antérieure", summary(["S 100", "S 100"], "300"), {
  trips: ["k1 LONG ouvert max=300 [f1,f2] avant-historique"],
  after: ["200", "100"],
});
check("renfort puis sortie d'une position antérieure", summary(["B 50", "S 150"], "100"), {
  trips: ["k1 LONG clos max=150 [f1,f2] avant-historique"],
  after: ["150", "0"],
});
check("option vendue avant l'historique, rachetée", summary(["B 2"], "-2"), {
  trips: ["k1 SHORT clos max=2 [f1] avant-historique"],
  after: ["0"],
});
check("après la clôture, le trip suivant n'est plus « avant historique »", summary(["S 10", "B 4", "S 4"], "10").trips[1], "k2 LONG clos max=4 [f2,f3]");
check("position antérieure nulle = pas de position antérieure", summary(["B 1", "S 1"], "0.0000"), {
  trips: ["k1 LONG clos max=1 [f1,f2]"],
  after: ["1", "0"],
});

// ── Dates et quantités avant/après ──
{
  const { trips, placements } = segmentTrips(fills("S 40", "S 60"), "100");
  check("ouverture = premier fill connu", trips[0].openedAt.toISOString(), day(1).toISOString());
  check("clôture = fill du retour à plat", trips[0].closedAt?.toISOString(), day(2).toISOString());
  check("quantité avant chaque fill", placements.map((p) => p.before), ["100", "60"]);
  check("tous les fills dans le même trip", placements.map((p) => p.trip), [0, 0]);
}

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nDécoupage des trades : tous les contrôles passent.");
