/* Contrôle numérique de replaySetup (simulateur d'issue des setups). */
import { replaySetup } from "../../src/lib/setups/replay.ts";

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

const DAY = 24 * 60 * 60 * 1000;
const D0 = Date.UTC(2026, 0, 5); // lundi 5 janv. 2026
function bar(day: number, o: number, h: number, l: number, c: number) {
  return { t: D0 + day * DAY, o, h, l, c, v: 1000 };
}
const base = {
  direction: "CALL" as "CALL" | "PUT",
  entry: 100,
  stop: 95,
  target1: 107.5,
  timeStopDays: 5,
  entryMode: "signal_close",
  entryWindowDays: 0,
  cancelGapAtr: 0.5,
  exitRule: "levels",
  atrAtSignal: 4,
  signalDay: "2026-01-05",
};
type Arg = Parameters<typeof replaySetup>[0];
const s = (over: Partial<typeof base>) => ({ ...base, ...over }) as Arg;

/* ---------- signal_close (S5/S6) ---------- */
// 1. Gap FAVORABLE au-delà de entry + 0,5×ATR (>102) → annulé
{
  const r = replaySetup(s({}), [bar(0, 99, 101, 98, 100), bar(1, 103, 104, 102, 103)]);
  check("gap-cancel CALL", [r.resolution?.state, r.resolution?.resolution], ["CANCELLED", "gap_cancel"]);
}
// 2. Stop touché intraday le lendemain → STOPPED, −1 R
{
  const r = replaySetup(s({}), [bar(0, 99, 101, 98, 100), bar(1, 100, 101, 94, 96)]);
  check("stop CALL", [r.resolution?.state, r.resolution?.outcomeR], ["STOPPED", -1]);
}
// 3. Même bougie touche stop ET target → stop d'abord (conservateur)
{
  const r = replaySetup(s({}), [bar(0, 99, 101, 98, 100), bar(1, 100, 108, 94, 100)]);
  check("stop avant target", r.resolution?.state, "STOPPED");
}
// 4. Gap TRAVERSANT le stop (ouverture 92 < stop 95) → tarifé à l'ouverture (−1,6 R)
{
  const r = replaySetup(s({}), [bar(0, 99, 101, 98, 100), bar(1, 92, 94, 90, 91)]);
  check(
    "gap-through stop = perte réelle",
    [r.resolution?.state, r.resolution?.resolution, r.resolution?.outcomeR],
    ["STOPPED", "stop_gap", (92 - 100) / 5]
  );
}
// 5. Target atteint (high ≥ 107,5) → +1,5 R
{
  const r = replaySetup(s({}), [bar(0, 99, 101, 98, 100), bar(1, 101, 108, 100, 107)]);
  check("target CALL", [r.resolution?.state, r.resolution?.outcomeR], ["TARGET", 1.5]);
}
// 6. Time-stop : 5 séances plates → sortie au close de la 5ᵉ (101 → +0,2 R)
{
  const bars = [bar(0, 99, 101, 98, 100)];
  for (let i = 1; i <= 5; i++) bars.push(bar(i, 100, 102, 99, 101));
  const r = replaySetup(s({}), bars);
  check("time-stop CALL", [r.resolution?.state, r.resolution?.outcomeR], ["TIME_STOP", 0.2]);
}

/* ---------- level_cross (S1) ---------- */
// 7. Niveau jamais franchi sous 3 séances → annulé (fenêtre)
{
  const bars = [bar(0, 99, 101, 98, 100)];
  for (let i = 1; i <= 3; i++) bars.push(bar(i, 98, 99.5, 97, 99));
  const r = replaySetup(s({ entryMode: "level_cross", entryWindowDays: 3, cancelGapAtr: 0 }), bars);
  check("fenêtre expirée", [r.resolution?.state, r.resolution?.resolution], ["CANCELLED", "entry_window"]);
}
// 8. Franchissement au 2ᵉ jour puis target
{
  const bars = [
    bar(0, 99, 101, 98, 100),
    bar(1, 98, 99.5, 97, 99),
    bar(2, 99, 100.5, 98, 100), // high ≥ 100 → entrée au niveau
    bar(3, 100, 108, 99, 107), // target
  ];
  const r = replaySetup(s({ entryMode: "level_cross", entryWindowDays: 3, cancelGapAtr: 0 }), bars);
  check("entrée fenêtre puis target", [r.activation?.fill, r.resolution?.state], [100, "TARGET"]);
}
// 9. Bougie d'activation level_cross qui touche aussi le stop → −1 R (pas de gap-through :
//    l'open précède l'entrée intraday)
{
  const bars = [
    bar(0, 99, 101, 98, 100),
    bar(1, 94, 100.5, 93, 94.5), // ouvre sous le stop, franchit le niveau, retombe
  ];
  const r = replaySetup(s({ entryMode: "level_cross", entryWindowDays: 3, cancelGapAtr: 0 }), bars);
  check("level_cross même bougie stop", [r.resolution?.resolution, r.resolution?.outcomeR], ["stop", -1]);
}

/* ---------- next_open (S2/S3) ---------- */
// 10. Entrée INCONDITIONNELLE à l'ouverture : gap de retour sous le niveau
//     (open 98 < entry 100) → trade pris à 98, stop touché → perte comptée
{
  const r = replaySetup(
    s({ entryMode: "next_open", cancelGapAtr: 1.5 }),
    [bar(0, 99, 101, 98, 100), bar(1, 98, 99, 94, 95)]
  );
  // fill = 98, rEff = 3 ; stop intraday → −1 R
  check(
    "next_open gap de retour = trade perdant compté",
    [r.activation?.fill, r.resolution?.state, r.resolution?.outcomeR],
    [98, "STOPPED", -1]
  );
}
// 11. next_open : gap favorable au-delà de entry + 1,5×ATR(4) = 106 → annulé
{
  const r = replaySetup(
    s({ entryMode: "next_open", cancelGapAtr: 1.5 }),
    [bar(0, 99, 101, 98, 100), bar(1, 107, 109, 106, 108)]
  );
  check("next_open gap favorable annulé", r.resolution?.resolution, "gap_cancel");
}
// 12. next_open : gap ADVERSE sous le stop (open 94 ≤ 95) → annulé, pas de trade fantôme
{
  const r = replaySetup(
    s({ entryMode: "next_open", cancelGapAtr: 1.5 }),
    [bar(0, 99, 101, 98, 100), bar(1, 94, 96, 93, 95)]
  );
  check("next_open gap adverse annulé", r.resolution?.resolution, "gap_cancel_adverse");
}
// 13. next_open : R recalculé sur le fill — target à 107,5 depuis fill 99 → (107,5−99)/(99−95)
{
  const r = replaySetup(
    s({ entryMode: "next_open", cancelGapAtr: 1.5 }),
    [bar(0, 99, 101, 98, 100), bar(1, 99, 108, 98.5, 107)]
  );
  check(
    "next_open R recalculé sur fill",
    [r.activation?.fill, r.resolution?.outcomeR],
    [99, (107.5 - 99) / (99 - 95)]
  );
}
// 14. next_open PUT : miroir — fill à l'ouverture, target sous l'entrée
{
  const put = s({
    direction: "PUT" as const,
    entryMode: "next_open",
    entry: 100,
    stop: 105,
    target1: 92.5,
    cancelGapAtr: 1,
  });
  const r = replaySetup(put, [bar(0, 101, 102, 99, 100), bar(1, 101, 102, 92, 93)]);
  // fill = 101, rEff = 4 ; target1 92,5 touché → (101 − 92,5)/4
  check(
    "next_open PUT target",
    [r.activation?.fill, r.resolution?.outcomeR],
    [101, (101 - 92.5) / 4]
  );
}

/* ---------- sortie Connors ---------- */
// 15. Première clôture > SMA5 — pas avant
{
  const bars = [
    bar(-4, 104, 105, 103, 104),
    bar(-3, 103, 104, 102, 103),
    bar(-2, 102, 103, 101, 102),
    bar(-1, 101, 102, 100, 101),
    bar(0, 100, 101, 99, 100),
    bar(1, 100, 102, 99.5, 101), // SMA5 = 101,4 → 101 < 101,4 : pas de sortie
    bar(2, 101, 104, 100.5, 103.5), // SMA5 = 101,5 → 103,5 > 101,5 : sortie
  ];
  const r = replaySetup(
    s({ exitRule: "close_above_sma5", cancelGapAtr: 0.5, stop: 96, target1: 101.4 }),
    bars
  );
  check("sortie Connors", [r.resolution?.state, r.resolution?.outcomeR], ["TARGET", 0.875]);
}
// 16. Aucune bougie après le signal → rien ne bouge
{
  const r = replaySetup(s({}), [bar(0, 99, 101, 98, 100)]);
  check("même jour", [r.activation, r.resolution], [null, null]);
}

if (failures > 0) {
  console.error(`\n${failures} échec(s)`);
  process.exit(1);
}
console.log("\nTous les contrôles replaySetup passent.");
