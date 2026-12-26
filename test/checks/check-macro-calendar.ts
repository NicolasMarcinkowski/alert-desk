/* Contrôle du calendrier des annonces macro (dates officielles 2027, heures de New York et de Paris). */
import {
  MACRO_EVENTS,
  macroWhen,
  upcomingMacroEvents,
} from "../../src/lib/marketdata/macro-calendar.ts";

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
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16);
const count = (kind: string) => MACRO_EVENTS.filter((e) => e.kind === kind).length;
const at = (kind: string, day: string) => iso(MACRO_EVENTS.find((e) => e.kind === kind && e.day === day)!.at);

check("douze inflations, douze emplois, huit décisions de la Fed", [count("CPI"), count("EMPLOI"), count("FOMC")], [12, 12, 8]);
check("ordre chronologique", MACRO_EVENTS.every((e, i) => i === 0 || MACRO_EVENTS[i - 1].at <= e.at), true);
check("toujours un jour de semaine", MACRO_EVENTS.every((e) => { const d = new Date(`${e.day}T12:00:00Z`).getUTCDay(); return d >= 1 && d <= 5; }), true);
// L'emploi sort toujours un vendredi, la Fed décide toujours un mercredi
check("emploi : des vendredis", MACRO_EVENTS.filter((e) => e.kind === "EMPLOI").every((e) => new Date(`${e.day}T12:00:00Z`).getUTCDay() === 5), true);
check("Fed : des mercredis", MACRO_EVENTS.filter((e) => e.kind === "FOMC").every((e) => new Date(`${e.day}T12:00:00Z`).getUTCDay() === 3), true);

// 8 h 30 à New York : 13 h 30 UTC en hiver, 12 h 30 UTC en été ; 14 h : 19 h puis 18 h UTC
check("inflation de janvier (hiver)", at("CPI", "2027-01-13"), "2027-01-13T13:30");
check("inflation de juillet (été)", at("CPI", "2027-07-14"), "2027-07-14T12:30");
check("Fed de janvier (hiver)", at("FOMC", "2027-01-27"), "2027-01-27T19:00");
// L'heure d'été américaine commence le 14 mars 2027
check("Fed de mars (été)", at("FOMC", "2027-03-17"), "2027-03-17T18:00");
check("emploi de novembre, veille du retour à l'heure d'hiver", at("EMPLOI", "2027-11-05"), "2027-11-05T12:30");

// Heure du lecteur (ici Paris) : 14 h 30 d'ordinaire ; 19 h pour la Fed de mars, quand New York
// est déjà à l'heure d'été et pas Paris
const cpiJan = MACRO_EVENTS.find((e) => e.kind === "CPI" && e.day === "2027-01-13")!;
const fedMar = MACRO_EVENTS.find((e) => e.kind === "FOMC" && e.day === "2027-03-17")!;
const paris = (e: { at: number }, nowIso: string) => macroWhen(e.at, Date.parse(nowIso), "Europe/Paris");
check("le jour même : l'heure seule", paris(cpiJan, "2027-01-13T07:00:00Z"), "14:30");
check("la veille : jour et heure", paris(cpiJan, "2027-01-12T15:00:00Z"), "mer. 14:30");
check("décalage de mars : 19 h à Paris", paris(fedMar, "2027-03-17T09:00:00Z"), "19:00");
// À 4 h UTC le 13, il est encore 23 h le 12 à New York : pour ce lecteur, l'annonce est le lendemain
check("même jour jugé dans le fuseau du lecteur", macroWhen(cpiJan.at, Date.parse("2027-01-13T04:00:00Z"), "America/New_York"), "mer. 08:30");

// Annonces proches : le jour même tant qu'elles ne sont pas passées, et le jour de bourse suivant
const upcoming = (isoTime: string) => upcomingMacroEvents(Date.parse(isoTime)).map((e) => `${e.kind} ${e.day}`);
check("le 26 déc. 2026 : rien de proche", upcoming("2026-12-26T12:00:00Z"), []);
check("jeudi 7 janv. : l'emploi du lendemain", upcoming("2027-01-07T15:00:00Z"), ["EMPLOI 2027-01-08"]);
check("le matin même, avant 8 h 30 à New York", upcoming("2027-01-08T13:00:00Z"), ["EMPLOI 2027-01-08"]);
check("dix minutes après l'annonce : encore affichée", upcoming("2027-01-08T13:40:00Z"), ["EMPLOI 2027-01-08"]);
check("vingt minutes après : plus rien (l'inflation est dans cinq jours)", upcoming("2027-01-08T13:50:00Z"), []);
check("vendredi 10 sept. : l'inflation du mardi est trop loin", upcoming("2027-09-10T15:00:00Z"), []);
check("lundi 13 sept. : l'inflation du mardi", upcoming("2027-09-13T15:00:00Z"), ["CPI 2027-09-14"]);
// Mardi 14 sept. 2027 : inflation le matin, la Fed décide le lendemain
check("mardi 14 sept. à 7 h NY : inflation puis Fed", upcoming("2027-09-14T11:00:00Z"), ["CPI 2027-09-14", "FOMC 2027-09-15"]);
check("après la dernière date connue : rien", upcoming("2027-12-11T00:00:00Z"), []);

if (failures) {
  console.error(`${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("Calendrier macro : tous les contrôles passent.");
