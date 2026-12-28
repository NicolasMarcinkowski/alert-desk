/* Contrôle de l'escalier intraday : formation, franchissement constaté en
 * direct, suivi à échéances fixes. Séances fabriquées à la main. */
import { StairMachine, type StairEvent } from "../../src/lib/stairs/machine.ts";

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

// Horloge d'essai : l'heure « de New York » est lue telle quelle dans l'horodatage
const DAY = "2026-12-29";
const at = (h: number, m: number, s = 0) => Date.parse(`${DAY}T00:00:00Z`) + ((h * 60 + m) * 60 + s) * 1000;
const clock = {
  day: (ms: number) => new Date(ms).toISOString().slice(0, 10),
  minute: (ms: number) => Math.floor((ms % 86_400_000) / 60_000),
  closeMinute: () => 960,
};
const brief = (events: StairEvent[]) =>
  events.map((e) => `${e.stage} ${e.kind} ${e.direction > 0 ? "haut" : "bas"} ${e.level} @${e.price}${e.check ? ` contrôle ${e.check} à +${e.afterMinutes} min${e.final ? " final" : ""}` : ""}`);

/** Ouverture : une transaction par minute de 9:30 à 9:59, par blocs de 5 min à 101 puis 100. Fourchette 100–101. */
function opening(machine: StairMachine, symbol = "TEST", skip = -1): void {
  for (let m = 0; m < 30; m++) {
    if (m === skip) continue;
    machine.observe({ symbol, price: Math.floor(m / 5) % 2 === 0 ? 101 : 100, ts: at(9, 30 + m) });
  }
}
const tick = (machine: StairMachine, price: number, h: number, m: number, s = 0, symbol = "TEST") =>
  brief(machine.observe({ symbol, price, ts: at(h, m, s) }));

// ── Cassure du haut de l'ouverture, annoncée avant ──
{
  const m = new StairMachine(clock);
  opening(m);
  check("10:00, loin du niveau : rien", tick(m, 100.2, 10, 0), []);
  check("10:01, encore à 0,5 % : rien", tick(m, 100.5, 10, 1), []);
  // 100,7 : à 0,30 % de 101, et en hausse sur 5 minutes (100 à 9:57)
  check("10:02, à 0,30 % et en approche : en formation", tick(m, 100.7, 10, 2), ["FORMING OPENING haut 101 @100.7"]);
  check("10:03, toujours proche : pas de second message", tick(m, 100.9, 10, 3), []);
  tick(m, 100.95, 10, 3, 58);
  check("10:04:00, franchissement vu 2 s après le cours précédent : déclenché", tick(m, 101.05, 10, 4), ["TRIGGERED OPENING haut 101 @101.05"]);
  check("10:09, avant le premier contrôle : rien", tick(m, 101.3, 10, 9), []);
  check("10:14, toujours au-dessus : tient", tick(m, 101.4, 10, 14), ["HELD OPENING haut 101 @101.4 contrôle 1 à +10 min"]);
  check("10:24, repassé dessous : échoué, verdict final", tick(m, 100.8, 10, 24, 30), ["FAILED OPENING haut 101 @100.8 contrôle 2 à +20 min final"]);
  check("après le verdict : plus rien sur ce niveau", tick(m, 101.5, 10, 30), []);
}

// ── Échec dès le premier contrôle : le suivi s'arrête ──
{
  const m = new StairMachine(clock);
  opening(m);
  tick(m, 100.95, 10, 3, 58);
  tick(m, 101.05, 10, 4);
  check("revenu sous le niveau à +10 min : échoué et final", tick(m, 100.9, 10, 14), ["FAILED OPENING haut 101 @100.9 contrôle 1 à +10 min final"]);
  check("pas de second contrôle", brief(m.flush(at(10, 30))), []);
}

// ── Titre calme : le contrôle se fait à l'horloge, sur le dernier cours connu ──
{
  const m = new StairMachine(clock);
  opening(m);
  tick(m, 100.95, 10, 3, 58);
  tick(m, 101.05, 10, 4);
  check("horloge à 10:13 : trop tôt", brief(m.flush(at(10, 13))), []);
  check("horloge à 10:15 : tient, sur le dernier cours", brief(m.flush(at(10, 15))), ["HELD OPENING haut 101 @101.05 contrôle 1 à +10 min"]);
  check("horloge à 10:25 : tient, verdict final", brief(m.flush(at(10, 25))), ["HELD OPENING haut 101 @101.05 contrôle 2 à +20 min final"]);
  check("horloge suivante : rien", brief(m.flush(at(10, 40))), []);
}

// ── Cassure par le bas ──
{
  const m = new StairMachine(clock);
  opening(m);
  tick(m, 100.05, 10, 5, 58);
  check("sous le bas de l'ouverture", tick(m, 99.9, 10, 6), ["TRIGGERED OPENING bas 100 @99.9"]);
  check("tient en restant dessous", tick(m, 99.5, 10, 16), ["HELD OPENING bas 100 @99.5 contrôle 1 à +10 min"]);
}

// ── Ce qui ne doit rien déclencher ──
{
  const m = new StairMachine(clock);
  opening(m);
  tick(m, 100.9, 10, 3);
  // Cours suivant une minute plus tard, déjà au-dessus : le franchissement n'a pas été vu
  check("franchissement découvert après un trou de flux : rien", tick(m, 101.2, 10, 4), []);
  check("et ce niveau est abandonné pour la séance", [tick(m, 100.9, 10, 5), tick(m, 100.95, 10, 5, 58), tick(m, 101.3, 10, 6)], [[], [], []]);
}
{
  const m = new StairMachine(clock);
  opening(m, "TEST", 12); // la minute 9:42 manque
  tick(m, 100.95, 10, 3, 58);
  check("ouverture incomplète : pas de fourchette, pas de cassure", tick(m, 101.05, 10, 4), []);
}
{
  const m = new StairMachine(clock);
  opening(m);
  tick(m, 100.95, 15, 0, 58);
  check("dernière heure : aucun départ", tick(m, 101.05, 15, 1), []);
}
{
  const m = new StairMachine(clock);
  opening(m);
  tick(m, 100.95, 10, 3, 58);
  check("transaction antérieure à la précédente : ignorée", tick(m, 101.5, 10, 3, 30), []);
  check("hors séance : ignorée", [tick(m, 105, 9, 0), tick(m, 105, 16, 0)], [[], []]);
}

// ── Extrêmes de la veille ──
{
  const m = new StairMachine(clock);
  m.setPreviousDay("TEST", DAY, 102, 99);
  tick(m, 100.5, 9, 31);
  tick(m, 99.05, 9, 40, 58);
  // Avant 10:00 le mouvement typique n'est pas connu : pas de « formation », mais le franchissement compte
  check("sous le plus bas de la veille, dès 9:41", tick(m, 98.9, 9, 41), ["TRIGGERED PREVIOUS_DAY bas 99 @98.9"]);
  check("suivi à +10 min", tick(m, 98.5, 9, 51), ["HELD PREVIOUS_DAY bas 99 @98.5 contrôle 1 à +10 min"]);
}
{
  const m = new StairMachine(clock);
  m.setPreviousDay("TEST", DAY, 100, 99); // ouverture déjà au-dessus du plus haut de la veille
  tick(m, 100.5, 9, 31);
  tick(m, 100.6, 9, 31, 2);
  check("niveau déjà dépassé à l'ouverture : écarté", tick(m, 100.7, 9, 31, 4), []);
}
{
  const m = new StairMachine(clock);
  m.setPreviousDay("TEST", "2026-12-28", 102, 99); // extrêmes d'un autre jour
  tick(m, 99.05, 9, 40, 58);
  check("extrêmes d'une autre séance : non utilisés", tick(m, 98.9, 9, 41), []);
}

// ── Identité et indépendance des titres ──
{
  const m = new StairMachine(clock);
  opening(m, "AAA");
  opening(m, "BBB");
  m.observe({ symbol: "AAA", price: 100.95, ts: at(10, 3, 58) });
  const [e] = m.observe({ symbol: "AAA", price: 101.05, ts: at(10, 4) });
  check("identité : version, jour, titre, niveau, sens", e.id, "esc:1:2026-12-29:AAA:OPENING:H");
  check("un titre ne déclenche pas l'autre", brief(m.observe({ symbol: "BBB", price: 100.5, ts: at(10, 4) })), []);
}

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nEscalier intraday : tous les contrôles passent.");
