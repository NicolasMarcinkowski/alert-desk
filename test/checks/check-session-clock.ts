/* Horloge de séance des alertes et du moteur (revue du 2 janv. 2027) : séries
 * de cours datées par l'heure du cours, séance régulière (fériés, demi-séances),
 * relecture de la clôture de la veille après l'ouverture, rappels jamais
 * renvoyés sur une issue inconnue. Valeurs calculées à la main. */
import { liveSeries } from "../../src/lib/marketdata/bar-series.ts";
import { inRegularSession, primingSessionDay } from "../../src/lib/ideas/calendar.ts";
import { sma } from "../../src/lib/indicators/index.ts";
import { sendReminder } from "../../src/lib/plans/reminder.ts";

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

// Heure de New York (hiver, UTC−5) → epoch ms
const ny = (day: string, clock: string) => Date.parse(`${day}T${clock}:00-05:00`);
// Bougies journalières datées de l'ouverture de la séance (14:30 UTC), clôtures 1, 2, 3, 4, 5
const bar = (day: string, c: number) => ({ t: ny(day, "09:30"), o: c, h: c, l: c, c, v: 1 });
const bars = [bar("2026-12-28", 1), bar("2026-12-29", 2), bar("2026-12-30", 3), bar("2026-12-31", 4), bar("2027-01-04", 5)];

// ── Séries datées par l'heure du cours ───────────────────────
check("en séance : la bougie du jour est remplacée par le cours", liveSeries(bars, 6, ny("2027-01-04", "11:00")), {
  closes: [1, 2, 3, 4, 6], completed: bars.slice(0, 4),
});
// La nuit, le dernier cours est la clôture de 16 h (daté 21:00 UTC) ; l'horloge est déjà au lendemain UTC.
const night = liveSeries(bars, 5, ny("2027-01-04", "16:00"));
check("la nuit : la clôture n'est pas ajoutée comme une bougie de plus", night?.closes, [1, 2, 3, 4, 5]);
check("la nuit : moyenne inchangée sans mouvement de prix", [sma(night!.closes, 3), sma(bars.map((b) => b.c), 3)], [4, 4]);
check("séance suivante pas encore relevée : le cours s'ajoute", liveSeries(bars, 6, ny("2027-01-05", "10:00"))?.closes, [1, 2, 3, 4, 5, 6]);
check("cours plus ancien que la dernière bougie : ignoré", liveSeries(bars, 4, ny("2026-12-31", "15:59")), null);
check("sans bougie : le cours seul", liveSeries([], 7, ny("2027-01-04", "11:00"))?.closes, [7]);

// ── Séance régulière ─────────────────────────────────────────
check("séance : 9:29, 9:30, 15:59, 16:00", ["09:29", "09:30", "15:59", "16:00"].map((c) => inRegularSession(ny("2027-01-04", c))), [false, true, true, false]);
check("demi-séance du 26 nov. 2027 : 12:59, 13:00", ["12:59", "13:00"].map((c) => inRegularSession(ny("2027-11-26", c))), [true, false]);
check("jour férié (18 janv. 2027) et samedi", [inRegularSession(ny("2027-01-18", "11:00")), inRegularSession(ny("2027-01-09", "11:00"))], [false, false]);
check("heure d'été : 13:35 UTC le 15 mars 2027 est 9:35 à New York", inRegularSession(Date.parse("2027-03-15T13:35:00Z")), true);

// ── Relecture de la clôture de la veille ─────────────────────
check("avant l'ouverture et à 9:30 : pas encore", [primingSessionDay(ny("2027-01-05", "04:00")), primingSessionDay(ny("2027-01-05", "09:30"))], [null, null]);
check("9:31 : la séance du jour", primingSessionDay(ny("2027-01-05", "09:31")), "2027-01-05");
check("19:00 à New York (minuit UTC) : toujours la séance du jour, pas de relecture", primingSessionDay(ny("2027-01-05", "19:00")), "2027-01-05");
check("jour férié : pas de séance", primingSessionDay(ny("2027-01-18", "11:00")), null);

// ── Rappels : jamais renvoyés sur une issue inconnue ─────────
async function reminders() {
  const run = async (delivery: Record<string, { ok: boolean; uncertain?: boolean }>) => {
    let marked = 0;
    await sendReminder(`r${Math.random()}`, async () => true, async () => delivery, async () => (marked += 1));
    return marked;
  };
  check("rappel parti : noté", await run({ discord: { ok: true } }), 1);
  check("issue inconnue (délai dépassé) : noté, pas de renvoi chaque minute", await run({ discord: { ok: false, uncertain: true } }), 1);
  check("refusé partout : retenté au passage suivant", await run({ discord: { ok: false }, telegram: { ok: false } }), 0);
}
await reminders();

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nHorloge de séance : tous les contrôles passent.");
