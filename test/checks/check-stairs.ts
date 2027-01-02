/* Contrôle de l'escalier intraday : formation, franchissement constaté en
 * direct, échec dès qu'une minute finit du mauvais côté, constats à échéances
 * fixes sur un cours récent, arrêt « sans suite ». Séances fabriquées à la main. */
import { previousSession, stairId, StairMachine, type StairEvent } from "../../src/lib/stairs/machine.ts";
import { holdingsLine } from "../../src/lib/stairs/message.ts";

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
  events.map((e) => {
    const check = e.check ? ` contrôle ${e.check} à +${e.afterMinutes} min` : "";
    return `${e.stage} ${e.kind} ${e.direction > 0 ? "haut" : "bas"} ${e.level} @${e.price}${check}${e.early ? " anticipé" : ""}${e.reason ? ` ${e.reason}` : ""}${e.final ? " final" : ""}`;
  });

/** Ouverture : une transaction par minute de 9:30 à 9:59, par blocs de 5 min à 101 puis 100. Fourchette 100–101. */
function opening(machine: StairMachine, symbol = "TEST", skip = -1): void {
  for (let m = 0; m < 30; m++) {
    if (m === skip) continue;
    machine.observe({ symbol, price: Math.floor(m / 5) % 2 === 0 ? 101 : 100, ts: at(9, 30 + m) });
  }
}
const tick = (machine: StairMachine, price: number, h: number, m: number, s = 0, symbol = "TEST") =>
  brief(machine.observe({ symbol, price, ts: at(h, m, s) }));
/** Ouverture puis franchissement du haut à 10:04:00, à 101,05. */
function triggered(): StairMachine {
  const m = new StairMachine(clock);
  opening(m);
  tick(m, 100.95, 10, 3, 58);
  tick(m, 101.05, 10, 4);
  return m;
}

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
  const m = triggered();
  check("revenu sous le niveau à +10 min : échoué et final", tick(m, 100.9, 10, 14), ["FAILED OPENING haut 101 @100.9 contrôle 1 à +10 min final"]);
  check("pas de second contrôle", brief(m.flush(at(10, 30))), []);
}

// ── Échec sans attendre le contrôle : une minute finit du mauvais côté ──
{
  const m = triggered();
  check("10:06:30, sous le niveau en cours de minute : rien encore", tick(m, 100.6, 10, 6, 30), []);
  // La minute 10:06 s'est terminée à 100,60 : échec constaté au premier cours de 10:07, 3 min après le franchissement
  check("10:07:05, la minute a fini sous le niveau : échoué tout de suite", tick(m, 100.7, 10, 7, 5), ["FAILED OPENING haut 101 @100.6 contrôle 1 à +3 min anticipé final"]);
  check("revenu au-dessus ensuite : le verdict ne change pas", [tick(m, 101.5, 10, 14), brief(m.flush(at(10, 25)))], [[], []]);
}
{
  const m = triggered();
  tick(m, 100.9, 10, 5, 10);
  tick(m, 101.2, 10, 5, 50);
  check("creux sous le niveau rattrapé avant la fin de la minute : pas d'échec", tick(m, 101.3, 10, 6, 10), []);
  check("et le contrôle à +10 min se fait normalement", tick(m, 101.4, 10, 14), ["HELD OPENING haut 101 @101.4 contrôle 1 à +10 min"]);
}

// ── Contrôle à l'horloge : seulement sur un cours récent ──
{
  const m = triggered();
  tick(m, 101.2, 10, 13, 30);
  check("horloge à 10:13:50 : trop tôt", brief(m.flush(at(10, 13, 50))), []);
  check("horloge à 10:14:10, cours vieux de 40 s : tient", brief(m.flush(at(10, 14, 10))), ["HELD OPENING haut 101 @101.2 contrôle 1 à +10 min"]);
  tick(m, 101.3, 10, 23, 50);
  check("horloge à 10:24:05 : tient, verdict final", brief(m.flush(at(10, 24, 5))), ["HELD OPENING haut 101 @101.3 contrôle 2 à +20 min final"]);
  check("horloge suivante : rien", brief(m.flush(at(10, 40))), []);
}
{
  const m = triggered(); // dernier cours à 10:04:00, puis plus rien
  check("horloge à 10:15, dernier cours vieux de 11 min : on attend", brief(m.flush(at(10, 15))), []);
  check("horloge à 10:17:15, délai dépassé : sans suite, aucun verdict inventé", brief(m.flush(at(10, 17, 15))), ["CLOSED OPENING haut 101 @101.05 stale final"]);
  check("un cours qui revient ensuite ne rouvre rien", tick(m, 101.5, 10, 18), []);
}
{
  const m = triggered();
  check("premier cours 14 min après, contrôle manqué de plus de 3 min : sans suite", tick(m, 101.5, 10, 18), ["CLOSED OPENING haut 101 @101.5 stale final"]);
}

// ── Cassure par le bas ──
{
  const m = new StairMachine(clock);
  opening(m);
  tick(m, 100.05, 10, 5, 58);
  check("sous le bas de l'ouverture", tick(m, 99.9, 10, 6), ["TRIGGERED OPENING bas 100 @99.9"]);
  check("tient en restant dessous", tick(m, 99.5, 10, 16), ["HELD OPENING bas 100 @99.5 contrôle 1 à +10 min"]);
  tick(m, 100.2, 10, 18, 30);
  check("une minute finit au-dessus : échoué", tick(m, 100.3, 10, 19, 2), ["FAILED OPENING bas 100 @100.2 contrôle 2 à +13 min anticipé final"]);
}

// ── Franchissement non constaté ──
{
  const m = new StairMachine(clock);
  opening(m);
  check("10:03, en approche : en formation", tick(m, 100.9, 10, 3), ["FORMING OPENING haut 101 @100.9"]);
  // Cours suivant une minute plus tard, déjà au-dessus : le franchissement n'a pas été vu
  check("franchissement découvert après un trou de flux : sans suite, dit", tick(m, 101.2, 10, 4), ["CLOSED OPENING haut 101 @101.2 unseen final"]);
  check("et ce niveau est abandonné pour la séance", [tick(m, 100.9, 10, 5), tick(m, 100.95, 10, 5, 58), tick(m, 101.3, 10, 6)], [[], [], []]);
}
{
  const m = new StairMachine(clock);
  opening(m);
  tick(m, 100.4, 10, 3);
  check("même trou de flux sans annonce préalable : rien à dire", tick(m, 101.2, 10, 4), []);
}

// ── Ce qui ne doit rien déclencher ──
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
  tick(m, 100.7, 10, 2); // en formation
  check("annoncé mais jamais franchi : sans suite à l'entrée dans la dernière heure", brief(m.flush(at(15, 0, 10))), ["CLOSED OPENING haut 101 @100.7 untriggered final"]);
  check("une seule fois", brief(m.flush(at(15, 0, 25))), []);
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
  tick(m, 100.5, 9, 31);
  tick(m, 102.5, 9, 36); // au-dessus du plus haut de la veille…
  tick(m, 101.5, 9, 44); // …puis revenu dessous
  m.setPreviousDay("TEST", DAY, 102, 99); // la veille n'arrive qu'ensuite
  tick(m, 101.95, 10, 19, 58);
  check("niveau déjà dépassé plus tôt dans la séance : pas une première cassure", tick(m, 102.1, 10, 20), []);
}
{
  const m = new StairMachine(clock);
  m.setPreviousDay("TEST", DAY, 102, 99);
  tick(m, 101.95, 10, 30, 58); // séance prise en route : le début n'a pas été vu
  check("séance non suivie depuis l'ouverture : extrêmes de la veille non utilisés", tick(m, 102.1, 10, 31), []);
}
{
  const m = new StairMachine(clock);
  m.setPreviousDay("TEST", "2026-12-28", 102, 99); // extrêmes d'un autre jour
  tick(m, 99.05, 9, 40, 58);
  check("extrêmes d'une autre séance : non utilisés", tick(m, 98.9, 9, 41), []);
}

// ── Quelle séance est « la veille » ──
{
  const bar = (day: string, h: number, l: number) => ({ t: Date.parse(`${day}T14:30:00Z`), h, l });
  const bars = [bar("2026-12-23", 90, 80), bar("2026-12-24", 105, 95), bar("2026-12-28", 102, 99), bar("2026-12-29", 110, 100)];
  check("dernière séance avant le jour, la bougie du jour exclue", previousSession(bars, "2026-12-29"), { high: 102, low: 99 });
  check("après un week-end", previousSession(bars.slice(0, 2), "2026-12-28"), { high: 105, low: 95 });
  check("relevé resté 6 jours en arrière : refusé", previousSession(bars.slice(0, 1), "2026-12-29"), null);
  check("aucune bougie", previousSession([], "2026-12-29"), null);
}

// ── Reprise après redémarrage ──
{
  const m = new StairMachine(clock);
  m.block([stairId(DAY, "TEST", "OPENING", 1)]);
  opening(m);
  tick(m, 100.95, 10, 3, 58);
  check("escalier déjà écrit avant le redémarrage : jamais rejoué", tick(m, 101.05, 10, 4), []);
  tick(m, 100.05, 10, 5, 58);
  check("l'autre sens reste suivi", tick(m, 99.9, 10, 6), ["TRIGGERED OPENING bas 100 @99.9"]);
}

// ── Reste-t-il quelque chose à annoncer sur ce titre ? (le radar ne se tait que dans ce cas) ──
{
  const FIVE = 5 * 60_000;
  const m = new StairMachine(clock);
  check("avant tout cours : non", m.live("TEST", at(9, 30), FIVE), false);
  opening(m);
  check("ouverture en cours, sans extrêmes de la veille : rien d'armé", m.live("TEST", at(9, 59), FIVE), false);
  tick(m, 100.5, 10, 0);
  check("10:00, fourchette armée : oui", m.live("TEST", at(10, 0), FIVE), true);
  check("un autre titre : non", m.live("AUTRE", at(10, 0), FIVE), false);
  check("plus de cours depuis 6 minutes : non", m.live("TEST", at(10, 6), FIVE), false);
  tick(m, 100.5, 15, 0, 5);
  check("dernière heure, rien de déclenché : plus rien à annoncer", m.live("TEST", at(15, 0, 5), FIVE), false);
}
{
  const FIVE = 5 * 60_000;
  const m = new StairMachine(clock);
  m.setPreviousDay("TEST", DAY, 102, 99);
  tick(m, 100.5, 9, 31);
  check("dès l'ouverture avec les extrêmes de la veille : oui", m.live("TEST", at(9, 31), FIVE), true);
  const late = new StairMachine(clock);
  late.setPreviousDay("TEST", DAY, 102, 99);
  tick(late, 100.5, 11, 0);
  tick(late, 100.6, 11, 1);
  check("séance prise en route (redémarrage) : rien d'armé, le radar garde la parole", late.live("TEST", at(11, 1), FIVE), false);
}
{
  const FIVE = 5 * 60_000;
  const m = new StairMachine(clock);
  opening(m);
  tick(m, 100.95, 10, 3, 58);
  tick(m, 101.05, 10, 4); // haut déclenché
  tick(m, 100.6, 10, 6, 30);
  tick(m, 100.7, 10, 7, 5); // haut échoué
  check("un escalier fini, l'autre sens encore armé : oui", m.live("TEST", at(10, 7, 5), FIVE), true);
  tick(m, 100.05, 10, 8, 58);
  tick(m, 99.9, 10, 9); // bas déclenché
  tick(m, 100.2, 10, 9, 40);
  tick(m, 100.3, 10, 10, 2); // bas échoué
  check("tous les escaliers du titre finis : non", m.live("TEST", at(10, 10, 2), FIVE), false);
}

// ── Identité et indépendance des titres ──
{
  const m = new StairMachine(clock);
  opening(m, "AAA");
  opening(m, "BBB");
  m.observe({ symbol: "AAA", price: 100.95, ts: at(10, 3, 58) });
  const [e] = m.observe({ symbol: "AAA", price: 101.05, ts: at(10, 4) });
  check("identité : version, jour, titre, niveau, sens", e.id, "esc:1:2026-12-29:AAA:OPENING:H");
  check("le franchissement porte son instant et son cours", [e.triggeredAt, e.triggerPrice], [at(10, 4), 101.05]);
  const [held] = m.observe({ symbol: "AAA", price: 101.4, ts: at(10, 14) });
  check("chaque suite les porte aussi : une écriture perdue se répare", [held.stage, held.triggeredAt, held.triggerPrice], ["HELD", at(10, 4), 101.05]);
  check("un titre ne déclenche pas l'autre", brief(m.observe({ symbol: "BBB", price: 100.5, ts: at(10, 4) })), []);
}

// ── L'escalier ne fait taire le radar que lorsqu'il parle du titre ──
{
  const FIVE = 5 * 60_000;
  const HALF = 30 * 60_000;
  const m = new StairMachine(clock);
  opening(m);
  tick(m, 100.2, 10, 0);
  check("10:00, niveaux armés mais loin du cours : le radar garde la parole", m.engaged("TEST", at(10, 0, 30), FIVE, HALF), false);
  check("…alors que l'escalier reste « à suivre »", m.live("TEST", at(10, 0, 30), FIVE), true);
  tick(m, 100.5, 10, 1);
  tick(m, 100.7, 10, 2);
  check("en formation : l'escalier parle du titre", m.engaged("TEST", at(10, 2, 30), FIVE, HALF), true);
  // Le cours recule sans franchir, un cours par minute jusqu'à 10:40
  for (let k = 3; k <= 40; k++) tick(m, 100.5, 10, k);
  check("formation restée sans franchissement depuis plus de 30 min : plus engagé", m.engaged("TEST", at(10, 40), FIVE, HALF), false);
  tick(m, 100.95, 10, 40, 58);
  tick(m, 101.05, 10, 41);
  check("déclenché et suivi : engagé", m.engaged("TEST", at(10, 41, 30), FIVE, HALF), true);
  check("sans cours depuis 6 minutes : plus engagé", m.engaged("TEST", at(10, 47, 1), FIVE, HALF), false);
}

// ── Ce que l'abonné détient déjà sur le titre ──
check("rien de détenu : aucune ligne", holdingsLine("NVDA", 1, []), "");
check(
  "même sens : simple rappel",
  holdingsLine("NVDA", 1, [{ label: "CALL 190 · 16/01 (plan suivi)", direction: 1 }]),
  "Déjà ouvert sur NVDA : CALL 190 · 16/01 (plan suivi)"
);
check(
  "sens contraire : signalé en tête",
  holdingsLine("NVDA", -1, [{ label: "CALL 190 · 16/01 (plan suivi)", direction: 1 }, { label: "100 titres", direction: 1 }]),
  "⚠️ Sens contraire à ce que tu détiens sur NVDA : CALL 190 · 16/01 (plan suivi), 100 titres"
);

if (failures > 0) {
  console.error(`\n${failures} contrôle(s) en échec`);
  process.exit(1);
}
console.log("\nEscalier intraday : tous les contrôles passent.");
