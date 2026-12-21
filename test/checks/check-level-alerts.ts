/* Contrôle numérique du mapping setups → alertes de niveaux (pur). */
import { desiredLevelAlerts } from "../../src/lib/setups/level-alerts.ts";

let failures = 0;
function check(label: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures++;
    console.error(`FAIL ${label}:\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
  } else {
    console.log(`ok   ${label}`);
  }
}

const base = {
  direction: "CALL" as const,
  state: "SIGNALED",
  entryMode: "signal_close",
  entry: 100,
  stop: 95,
  target1: 107.5,
};

// S5/S6 (signal_close, SIGNALED) : stop + target1 dès l'émission
check(
  "signal_close CALL → stop BELOW + T1 ABOVE",
  desiredLevelAlerts(base),
  [
    { role: "stop", type: "PRICE_BELOW", threshold: 95 },
    { role: "target1", type: "PRICE_ABOVE", threshold: 107.5 },
  ]
);

// PUT : miroir (stop AU-DESSUS, target EN DESSOUS)
check(
  "signal_close PUT → stop ABOVE + T1 BELOW",
  desiredLevelAlerts({ ...base, direction: "PUT", entry: 100, stop: 105, target1: 92.5 }),
  [
    { role: "stop", type: "PRICE_ABOVE", threshold: 105 },
    { role: "target1", type: "PRICE_BELOW", threshold: 92.5 },
  ]
);

// S1 (level_cross, SIGNALED) : seulement le niveau d'entrée
check(
  "level_cross SIGNALED → entrée seule",
  desiredLevelAlerts({ ...base, entryMode: "level_cross" }),
  [{ role: "entry", type: "PRICE_ABOVE", threshold: 100 }]
);

// S2/S3 (next_open, SIGNALED) : rien — l'entrée est l'ouverture du lendemain
check("next_open SIGNALED → rien", desiredLevelAlerts({ ...base, entryMode: "next_open" }), []);

// ACTIVE : stop + target1 quel que soit le mode d'entrée
check(
  "ACTIVE next_open → stop + T1",
  desiredLevelAlerts({ ...base, entryMode: "next_open", state: "ACTIVE" }),
  [
    { role: "stop", type: "PRICE_BELOW", threshold: 95 },
    { role: "target1", type: "PRICE_ABOVE", threshold: 107.5 },
  ]
);
check(
  "ACTIVE level_cross → stop + T1 (plus d'alerte d'entrée)",
  desiredLevelAlerts({ ...base, entryMode: "level_cross", state: "ACTIVE" }).map((a) => a.role),
  ["stop", "target1"]
);

// États résolus : aucune alerte ne survit
for (const state of ["CANCELLED", "STOPPED", "TARGET", "TIME_STOP"]) {
  check(`${state} → rien`, desiredLevelAlerts({ ...base, state }), []);
}

if (failures > 0) {
  console.error(`\n${failures} échec(s)`);
  process.exit(1);
}
console.log("\nTous les contrôles level-alerts passent.");
