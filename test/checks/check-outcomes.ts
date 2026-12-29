/* Contrôle numérique de measureOutcome (mesure unifiée des issues, lot 1 labo)
 * et de classifyRegime. Valeurs calculées à la main. */
import { measureOutcome, nyDay, sessionRemainder } from "../../src/lib/outcomes/measure.ts";
import { nyMinute } from "../../src/lib/marketdata/ny-time.ts";
import { classifyRegime } from "../../src/lib/marketdata/regime.ts";
import type { SignalInput } from "../../src/lib/outcomes/types.ts";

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
const near = (x: number | null, y: number, eps = 1e-9) =>
  x !== null && Math.abs(x - y) < eps;

const STEP = 5 * 60_000;
const DAY = 86_400_000;
// Lundi 2 mars 2026 : ouverture US 9:30 ET = 14:30 UTC (heure d'hiver)
const OPEN = Date.UTC(2026, 2, 2, 14, 30);
check("nyDay ouverture", nyDay(OPEN), "2026-03-02");
check("nyMinute ouverture / clôture", [nyMinute(OPEN), nyMinute(OPEN + 78 * 5 * 60_000)], [570, 960]);
// Heure d'été : lundi 9 mars 2026, l'ouverture passe à 13:30 UTC
check("nyMinute DST", nyMinute(Date.UTC(2026, 2, 9, 13, 30)), 570);

/** Séance régulière synthétique : 78 bougies, prix = 100 + i/10. */
function session(dayOffset: number, base = 100) {
  const out = [];
  for (let i = 0; i < 78; i++) {
    const p = base + i / 10;
    out.push({
      t: OPEN + dayOffset * DAY + i * STEP,
      o: p,
      h: p + 0.3,
      l: p - 0.2,
      c: p + 0.1,
      v: 1000,
    });
  }
  return out;
}
const day0 = session(0);
const day1 = session(1, 110);
const intraday = [...day0, ...day1];
const daily = [
  { t: OPEN - 3 * DAY, o: 99, h: 100, l: 98, c: 99.5, v: 1 }, // ven. 27 fév.
  { t: OPEN, o: 100, h: 108, l: 99.8, c: 107.8, v: 1 }, // lun. 2 mars
  { t: OPEN + DAY, o: 110, h: 118, l: 109.8, c: 117.8, v: 1 }, // mar. 3 mars
  { t: OPEN + 2 * DAY, o: 120, h: 128, l: 119.8, c: 127.8, v: 1 }, // mer. 4 mars
];
const base: SignalInput = {
  source: "RADAR",
  signalId: "s1",
  symbol: "TEST",
  strategyKey: "test",
  strategyVersion: 1,
  direction: 1,
  // Détection à 14:46:10 UTC : la bougie 14:40 (i=2) vient de clore à 14:45
  detectedAt: OPEN + 3 * STEP + 70_000,
  entry: { kind: "next_open" },
  costBps: 10,
  context: {},
};
const later = OPEN + 10 * DAY;

// --- next_open, 15m : entrée bougie i=4 (14:50) o=100.4 ; sortie = clôture de
// la bougie se terminant à 15:05 → bougie 15:00 (i=6) c=100.7.
// brut = (100.7/100.4 − 1)×100 = 0.29880478… ; net = brut − 0.10
// chemin i=4..6 : hi = 100.6+0.3 = 100.9 → MFE = 0.498007… ; lo = 100.4−0.2 = 100.2 → MAE = 0.199203…
{
  const m = measureOutcome({ signal: base, horizon: "15m", intraday, daily, now: later });
  check("next_open 15m statut", m.status, "RESOLVED");
  check("next_open 15m entrée", [m.entryAt, m.entryPrice], [OPEN + 4 * STEP, 100.4]);
  check("next_open 15m sortie", [m.exitAt, near(m.exitPrice, 100.7)], [OPEN + 7 * STEP, true]);
  check("next_open 15m brut", near(m.grossReturnPct, (100.7 / 100.4 - 1) * 100), true);
  check("next_open 15m net", near(m.netReturnPct, (100.7 / 100.4 - 1) * 100 - 0.1), true);
  check("next_open 15m MFE", near(m.mfePct, (100.9 / 100.4 - 1) * 100), true);
  check("next_open 15m MAE", near(m.maePct, (1 - 100.2 / 100.4) * 100), true);
}

// --- signal_close, 1h : entrée = clôture de la bougie i=2 (c=100.3), à 14:45 ;
// sortie = bougie se terminant à 15:45 → bougie 15:40 (i=14) c=101.5.
{
  const m = measureOutcome({
    signal: { ...base, entry: { kind: "signal_close" } },
    horizon: "1h", intraday, daily, now: later,
  });
  check("signal_close 1h entrée", [m.entryAt, m.entryPrice], [OPEN + 3 * STEP, 100.3]);
  check("signal_close 1h sortie", [m.exitAt, m.exitPrice], [OPEN + 15 * STEP, 101.5]);
  check("signal_close 1h brut", near(m.grossReturnPct, (101.5 / 100.3 - 1) * 100), true);
}

// --- PUT (direction −1) : rendement signé inversé, MFE/MAE échangées
{
  const m = measureOutcome({ signal: { ...base, direction: -1 }, horizon: "15m", intraday, daily, now: later });
  check("baisse 15m brut", near(m.grossReturnPct, -(100.7 / 100.4 - 1) * 100), true);
  check("baisse 15m MFE = ancienne MAE", near(m.mfePct, (1 - 100.2 / 100.4) * 100), true);
}

// --- Trou dans le chemin → INSUFFICIENT_DATA après le délai, PENDING avant
{
  const holed = intraday.filter((b) => b.t !== OPEN + 5 * STEP);
  const after = measureOutcome({ signal: base, horizon: "15m", intraday: holed, daily, now: later });
  check("trou → INSUFFICIENT_DATA", after.status, "INSUFFICIENT_DATA");
  const soon = measureOutcome({ signal: base, horizon: "15m", intraday: holed, daily, now: OPEN + 8 * STEP });
  check("trou récent → PENDING", soon.status, "PENDING");
}

// --- Horizon hors séance : détection à 15:40 ET (i=74), 1h déborde → INSUFFICIENT_DATA
{
  const m = measureOutcome({
    signal: { ...base, detectedAt: OPEN + 74 * STEP + 10 },
    horizon: "1h", intraday, daily, now: later,
  });
  check("1h hors séance", m.status, "INSUFFICIENT_DATA");
}

// --- close : dernière bougie du jour 0 (i=77) c = 100 + 7.7 + 0.1 = 107.8 ;
// PENDING tant que la séance n'est pas passée.
{
  const m = measureOutcome({ signal: base, horizon: "close", intraday, daily, now: later });
  check("close sortie", [m.exitAt, near(m.exitPrice, 107.8)], [OPEN + 78 * STEP, true]);
  const pending = measureOutcome({ signal: base, horizon: "close", intraday, daily, now: OPEN + 70 * STEP });
  check("close séance en cours → PENDING", pending.status, "PENDING");
}

// --- 1d next_open : séance d'entrée = jour 0, sortie = clôture jour 1 (117.8).
// Chemin = bougies 5 min du jour 0 DEPUIS l'entrée (i=4..77) + bougie
// journalière du jour 1. MFE = (118/100.4 − 1)×100 (haut du jour 1).
// MAE = (1 − 100.2/100.4)×100 : bas de la bougie d'entrée (100.4 − 0.2), et NON
// le bas journalier du jour 0 (99.8), antérieur à l'entrée.
{
  const m = measureOutcome({ signal: base, horizon: "1d", intraday, daily, now: later });
  check("1d next_open sortie", [m.exitAt, m.exitPrice], [OPEN + DAY, 117.8]);
  check("1d next_open MFE", near(m.mfePct, (118 / 100.4 - 1) * 100), true);
  check("1d next_open MAE hors extrêmes pré-entrée", near(m.maePct, (1 - 100.2 / 100.4) * 100), true);
}
// --- 1d avec séance d'entrée incomplète en 5 min (flux coupé à i=60) : le
// rendement reste mesuré, les excursions sont inconnues (null), jamais devinées
{
  const cut = intraday.filter((b) => b.t < OPEN + 60 * STEP || b.t >= OPEN + DAY);
  const m = measureOutcome({ signal: base, horizon: "1d", intraday: cut, daily, now: later });
  check("1d séance tronquée : mesuré", [m.status, m.exitPrice], ["RESOLVED", 117.8]);
  check("1d séance tronquée : excursions null", [m.mfePct, m.maePct], [null, null]);
  // … et l'horizon "close" refuse de prendre 15:30 pour une clôture
  const c = measureOutcome({ signal: base, horizon: "close", intraday: cut, daily, now: later });
  check("close sur flux tronqué → INSUFFICIENT_DATA", c.status, "INSUFFICIENT_DATA");
}
// --- sessionRemainder : entrée à la clôture → tableau vide (complet) ; milieu
// de séance sans bougies → null
{
  check("reste de séance à la clôture", sessionRemainder(intraday, OPEN + 78 * STEP, "2026-03-02"), []);
  check("reste de séance absent", sessionRemainder([], OPEN + 10 * STEP, "2026-03-02"), null);
}
// --- 1d signal_close : entrée à 14:45 (clôture de i=2, 100.3), sortie jour 1.
// Chemin = reste du jour 0 (i=3..77) + jour 1 → MAE = bas de i=3 (100.3 − 0.2)
{
  const m = measureOutcome({
    signal: { ...base, entry: { kind: "signal_close" } },
    horizon: "1d", intraday, daily, now: later,
  });
  check("1d signal_close sortie", m.exitPrice, 117.8);
  check("1d signal_close MAE", near(m.maePct, (1 - 100.1 / 100.3) * 100), true);
}
// --- Entrée exactement à la clôture (détection après 16:00, signal_close) :
// rien ne reste de la séance, chemin = jour 1 seul → MAE = (1 − 109.8/107.8) < 0 → 0
{
  const m = measureOutcome({
    signal: { ...base, detectedAt: OPEN + 78 * STEP + 60_000, entry: { kind: "signal_close" } },
    horizon: "1d", intraday, daily, now: later,
  });
  check("1d entrée à la clôture", [near(m.entryPrice, 107.8), m.exitPrice, m.maePct], [true, 117.8, 0]);
  const c = measureOutcome({
    signal: { ...base, detectedAt: OPEN + 78 * STEP + 60_000, entry: { kind: "signal_close" } },
    horizon: "close", intraday, daily, now: later,
  });
  check("close avec entrée à la clôture → horizon nul", c.status, "INSUFFICIENT_DATA");
}

// --- Demi-séance (forme réelle du 27 nov. 2026) : 42 bougies de 9:30 à 12:55,
// puis une bougie de fixing horodatée 13:00. La séance est COMPLÈTE : « close »
// se mesure sur la bougie de 13:00, et le reste de séance est reconnu.
{
  const HALF = Date.UTC(2026, 10, 27, 14, 30); // 9:30 ET (heure d'hiver)
  const half = Array.from({ length: 43 }, (_, i) => ({
    t: HALF + i * STEP, o: 50 + i / 10, h: 50.3 + i / 10, l: 49.8 + i / 10, c: 50.1 + i / 10, v: 10,
  }));
  check("demi-séance : fixing à 13:00", nyMinute(half[42].t), 780);
  const sig = { ...base, detectedAt: HALF + 3 * STEP + 70_000 };
  const c = measureOutcome({ signal: sig, horizon: "close", intraday: half, daily: [], now: HALF + 5 * DAY });
  // entrée à l'ouverture de i=4 (50.4), sortie à la clôture du fixing (50.1 + 4.2 = 54.3)
  check("close en demi-séance", [c.status, c.entryPrice, near(c.exitPrice, 54.3)], ["RESOLVED", 50.4, true]);
  // sans la bougie de fixing (42 bougies, fin 13:00) : complète aussi, sortie sur 12:55
  const c42 = measureOutcome({ signal: sig, horizon: "close", intraday: half.slice(0, 42), daily: [], now: HALF + 5 * DAY });
  check("close en demi-séance sans fixing", [c42.status, near(c42.exitPrice, 54.2)], ["RESOLVED", true]);
  // forme réelle de SPY ce jour-là : 12:50 et 12:55 manquantes → incomplète, jamais devinée
  const holed = half.filter((_, i) => i !== 40 && i !== 41);
  const ch = measureOutcome({ signal: sig, horizon: "close", intraday: holed, daily: [], now: HALF + 5 * DAY });
  check("demi-séance trouée → INSUFFICIENT_DATA", ch.status, "INSUFFICIENT_DATA");
  // flux d'une séance NORMALE coupé à 12:00 : toujours refusé
  const cut = measureOutcome({ signal: sig, horizon: "close", intraday: half.slice(0, 30), daily: [], now: HALF + 5 * DAY });
  check("flux coupé à 12:00 → INSUFFICIENT_DATA", cut.status, "INSUFFICIENT_DATA");
}

// --- Référence de marché : SPY synthétique = mêmes instants, prix 400 + i/5.
// 15m next_open : entrée ouverture de i=4 (400.8), sortie clôture de i=6
// (401.2 + 0.1 = 401.3) → (401.3/400.8 − 1)×100. Non signé : identique pour un PUT.
{
  const spy = intraday.map((b, k) => {
    const i = k % 78;
    const p = 400 + i / 5 + (k >= 78 ? 10 : 0);
    return { t: b.t, o: p, h: p + 0.5, l: p - 0.5, c: p + 0.1, v: 1 };
  });
  const spyDaily = [
    { t: OPEN, o: 400, h: 416, l: 399, c: 415.5, v: 1 },
    { t: OPEN + DAY, o: 410, h: 426, l: 409, c: 425.5, v: 1 },
  ];
  const benchmark = { intraday: spy, daily: spyDaily };
  const m = measureOutcome({ signal: base, horizon: "15m", intraday, daily, now: later, benchmark });
  check("référence 15m", near(m.benchmarkReturnPct, (401.3 / 400.8 - 1) * 100), true);
  const put = measureOutcome({ signal: { ...base, direction: -1 }, horizon: "15m", intraday, daily, now: later, benchmark });
  check("référence non signée", near(put.benchmarkReturnPct, (401.3 / 400.8 - 1) * 100), true);
  // 1d : entrée 400.8, sortie = clôture journalière du jour 1 (425.5)
  const d = measureOutcome({ signal: base, horizon: "1d", intraday, daily, now: later, benchmark });
  check("référence 1d", near(d.benchmarkReturnPct, (425.5 / 400.8 - 1) * 100), true);
  // signal_close : pas d'ouverture à 14:45 ? si (i=3 commence à 14:45) → son ouverture 400.6
  const sc = measureOutcome({ signal: { ...base, entry: { kind: "signal_close" } }, horizon: "15m", intraday, daily, now: later, benchmark });
  check("référence signal_close", near(sc.benchmarkReturnPct, ((400 + 5 / 5 + 0.1) / 400.6 - 1) * 100), true);
  // référence trouée à la sortie → null, l'issue reste mesurée
  const holed = { intraday: spy.filter((b) => b.t !== OPEN + 6 * STEP), daily: spyDaily };
  const h = measureOutcome({ signal: base, horizon: "15m", intraday, daily, now: later, benchmark: holed });
  check("référence trouée → null", [h.status, h.benchmarkReturnPct], ["RESOLVED", null]);
  const none = measureOutcome({ signal: base, horizon: "15m", intraday, daily, now: later });
  check("sans référence → null", none.benchmarkReturnPct, null);
}
// --- 5d : pas assez de séances → PENDING avant délai, INSUFFICIENT après
{
  const soon = measureOutcome({ signal: base, horizon: "5d", intraday, daily, now: OPEN + 3 * DAY });
  check("5d → PENDING", soon.status, "PENDING");
  const late = measureOutcome({ signal: base, horizon: "5d", intraday, daily, now: OPEN + 40 * DAY });
  check("5d tardif → INSUFFICIENT_DATA", late.status, "INSUFFICIENT_DATA");
}

// --- level_cross : niveau 101 franchi par la bougie i=7 (h = 100.7+0.3 = 101.0,
// o = 100.7 < 101) → entrée au niveau 101 ; niveau 200 → NOT_TRIGGERED après 1 séance
{
  const m = measureOutcome({
    signal: { ...base, entry: { kind: "level_cross", level: 101, windowDays: 1 } },
    horizon: "15m", intraday, daily, now: later,
  });
  const expired = measureOutcome({
    signal: { ...base, entry: { kind: "level_cross", level: 101, windowDays: 1, validUntil: "2026-03-02" } },
    horizon: "15m", intraday: intraday.filter(b => b.t >= OPEN + DAY), daily, now: later,
  });
  check("séance absente : aucune entrée après expiration", expired.status, "INSUFFICIENT_DATA");
  check("level_cross entrée", [m.entryAt, m.entryPrice], [OPEN + 7 * STEP, 101]);
  const gap = measureOutcome({
    // Gap traversant : niveau 100.35 sous l'ouverture de la première bougie
    // après détection (i=4, o = 100.4) → tarifé à l'ouverture 100.4, pas au niveau
    signal: { ...base, entry: { kind: "level_cross", level: 100.35, windowDays: 1 } },
    horizon: "15m", intraday, daily, now: later,
  });
  check("level_cross gap traversant → ouverture", gap.entryPrice, 100.4);
  const never = measureOutcome({
    signal: { ...base, entry: { kind: "level_cross", level: 200, windowDays: 1 } },
    horizon: "15m", intraday, daily, now: later,
  });
  check("level_cross jamais → NOT_TRIGGERED", never.status, "NOT_TRIGGERED");
}

// --- Régime : 220 clôtures montantes, faible vol → BULL_LOW_VOL ; 150 → UNKNOWN ;
// clôtures descendantes → BEAR ; forte vol alternée → HIGH_VOL
{
  const asOf = OPEN + 300 * DAY;
  const mk = (n: number, f: (i: number) => number) =>
    Array.from({ length: n }, (_, i) => ({ t: OPEN + i * DAY, o: 0, h: 0, l: 0, c: f(i), v: 0 }));
  check("régime bull low", classifyRegime(mk(220, (i) => 100 + i * 0.1), asOf), "BULL_LOW_VOL");
  check("régime unknown", classifyRegime(mk(150, (i) => 100 + i), asOf), "UNKNOWN");
  check("régime bear low", classifyRegime(mk(220, (i) => 300 - i * 0.1), asOf), "BEAR_LOW_VOL");
  check("régime bull high", classifyRegime(mk(220, (i) => 100 + i + (i % 2 ? 8 : -8)), asOf), "BULL_HIGH_VOL");
  // Les clôtures du jour NY de asOf (et après) sont ignorées : série de 200 dont
  // la dernière est le jour même → 199 utilisables → UNKNOWN
  check("régime ignore le jour courant", classifyRegime(mk(200, (i) => 100 + i), OPEN + 199 * DAY + 3600_000), "UNKNOWN");
}

// --- next_session_open : signal journalier détecté à 15:46 NY (i=75 close à 15:45), jour 0.
// next_open entrerait à 15:50 le jour même (o = 107,6) ; la nouvelle règle entre à
// l'ouverture du jour 1 (o = 110).
{
  const late: SignalInput = { ...base, detectedAt: OPEN + 75 * STEP + 70_000, entry: { kind: "next_session_open" } };
  const sameDay = measureOutcome({ signal: { ...late, entry: { kind: "next_open" } }, horizon: "15m", intraday, daily, now: later });
  check("next_open à 15:46 : entrée le jour même", [sameDay.entryAt, near(sameDay.entryPrice, 107.6)], [OPEN + 76 * STEP, true]);
  // 15m : sortie à la clôture de la bougie i=2 du jour 1 = 110 + 0,2 + 0,1
  const m15 = measureOutcome({ signal: late, horizon: "15m", intraday, daily, now: later });
  check("séance suivante 15m entrée", [m15.status, m15.entryAt, m15.entryPrice], ["RESOLVED", OPEN + DAY, 110]);
  check("séance suivante 15m sortie", [m15.exitAt, near(m15.exitPrice, 110.3)], [OPEN + DAY + 3 * STEP, true]);
  check("séance suivante 15m brut", near(m15.grossReturnPct, (110.3 / 110 - 1) * 100), true);
  // close : dernière bougie du jour 1, c = 110 + 7,7 + 0,1
  const close = measureOutcome({ signal: late, horizon: "close", intraday, daily, now: later });
  check("séance suivante close", [close.exitAt, near(close.exitPrice, 117.8)], [OPEN + DAY + 78 * STEP, true]);
  // 1d : séance d'entrée = jour 1, sortie = clôture du jour 2 (127,8) ; MFE = haut du jour 2 (128)
  const d1 = measureOutcome({ signal: late, horizon: "1d", intraday, daily, now: later });
  check("séance suivante 1d sortie", [d1.exitAt, d1.exitPrice], [OPEN + 2 * DAY, 127.8]);
  check("séance suivante 1d MFE", near(d1.mfePct, (128 / 110 - 1) * 100), true);
  // MAE = bas de la bougie d'ouverture du jour 1 (110 − 0,2)
  check("séance suivante 1d MAE", near(d1.maePct, (1 - 109.8 / 110) * 100), true);
  // Détecté après la clôture (16:10 NY) : même séance suivante
  const after = measureOutcome({ signal: { ...late, detectedAt: OPEN + 80 * STEP }, horizon: "15m", intraday, daily, now: later });
  check("détection après la clôture : même entrée", [after.entryAt, after.entryPrice], [OPEN + DAY, 110]);
  // Détecté à la première seconde du jour 0 : la séance suivante reste le jour 1, pas le jour 0
  const early = measureOutcome({ signal: { ...late, detectedAt: OPEN - 3_600_000 }, horizon: "15m", intraday, daily, now: later });
  check("détection avant l'ouverture : la séance SUIVANTE, pas celle du jour", early.entryAt, OPEN + DAY);
  // Séance suivante pas encore là : en attente, puis donnée manquante au-delà de 6 jours
  const soon = measureOutcome({ signal: late, horizon: "15m", intraday: day0, daily, now: OPEN + DAY - 3_600_000 });
  check("séance suivante à venir → PENDING", [soon.status, soon.detail], ["PENDING", "séance suivante pas encore disponible"]);
  const never = measureOutcome({ signal: late, horizon: "15m", intraday: day0, daily, now: later });
  check("séance suivante jamais reçue → INSUFFICIENT_DATA", [never.status, never.detail], ["INSUFFICIENT_DATA", "aucune bougie 5 min de la séance suivante"]);
  // Flux du jour 1 qui commence à 9:45 : sa première bougie n'est pas une ouverture
  const cut = [...day0, ...day1.slice(3)];
  const truncated = measureOutcome({ signal: late, horizon: "15m", intraday: cut, daily, now: later });
  check("séance suivante sans bougie d'ouverture", [truncated.status, truncated.detail], ["INSUFFICIENT_DATA", "séance suivante sans sa bougie d'ouverture"]);
  // Vendredi → lundi : jour 4 (vendredi 6 mars) puis jour 7 (lundi 9 mars, heure d'été : ouverture à 13:30 UTC)
  const friday = session(4);
  const monday = session(7).map((b) => ({ ...b, t: b.t - 3_600_000 }));
  const weekend = measureOutcome({
    signal: { ...late, detectedAt: OPEN + 4 * DAY + 75 * STEP + 70_000 },
    horizon: "15m", intraday: [...friday, ...monday], daily, now: OPEN + 20 * DAY,
  });
  check("vendredi soir : entrée à l'ouverture du lundi", [weekend.status, weekend.entryAt], ["RESOLVED", OPEN + 7 * DAY - 3_600_000]);
}

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Tous les contrôles outcomes/regime passent.");
