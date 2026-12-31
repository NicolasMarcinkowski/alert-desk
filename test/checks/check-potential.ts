import assert from "node:assert/strict";
import { studyPotential, breakoutGuide, targetRefusal } from "../../src/lib/ideas/potential.ts";
import { ideaAlert, ideaNote, readableNote } from "../../src/lib/ideas/note.ts";

const start = Date.UTC(2020, 0, 1);
const bars = Array.from({ length: 400 }, (_, i) => ({
  t: start + i * 86400000, o: 100, l: 99, h: 103, c: 100, v: 10,
}));
const plan = { direction: "CALL" as const, entryLevel: 101, stopSpot: 98, targetSpot: 102 };
const today = "2024-01-01";
const report = studyPotential(plan, bars, today, 25)!;
const five = report.rows[2].early;
assert.equal(five.n, 76);
assert.equal(five.first, 76);
assert.equal(five.mean, 0.89);
assert.deepEqual(five.levels, [103, 103, 103]);
assert.equal(targetRefusal(plan, report), null);
assert.ok(report.option!.flat < 0 && report.option!.target > report.option!.flat);
const far = { ...plan, targetSpot: 104 };
assert.match(targetRefusal(far, studyPotential(far, bars, today, null))!, /103,00/);
const conflict = studyPotential({ ...plan, stopSpot: 99 }, bars, today, null)!;
assert.deepEqual([conflict.rows[0].early.touched, conflict.rows[0].early.first,
  conflict.rows[0].early.stopped, conflict.option], [380, 0, 380, null]);
const down = { direction: "PUT" as const, entryLevel: 99.5, stopSpot: 104, targetSpot: 99 };
assert.equal(studyPotential(down, bars, today, null)!.rows[2].early.first, 76);
assert.equal(studyPotential(plan, bars.map(b => ({ ...b, o: 102 })), today, null)!.rows[0].early.n, 0);
const short = studyPotential(far, bars.slice(0, 40), today, null)!;
assert.equal(targetRefusal(far, short), null);
assert.deepEqual(short.rows[2].early.levels, []);
const recent = bars.map((b, i) => ({ ...b, h: i < 380 ? 150 : 103, t: b.t + 731 * 86400000 }));
const later = [...bars, ...recent];
assert.equal(breakoutGuide(later, today), breakoutGuide(bars, today));
assert.deepEqual(studyPotential(plan, later, today, 25)!.rows[2].early, five);
assert.ok(studyPotential(plan, later, today, 25)!.rows[2].recent.n > 0);
assert.deepEqual(studyPotential(plan, [...bars, { ...bars[0], t: Date.parse(today), h: 999 }], today, 25), report);
const note = ideaNote({ ...down, symbol: "ABC" }, "Claude", null);
assert.match(ideaAlert(note, 99.5, 99.4, "LIVE"), /ABC · Baisse du titre.*\nSeuil atteint 99,50 \$ · Cours 99,40 \$ \(LIVE\)/);
assert.equal(readableNote("Idée IA à l'essai (Claude) : put ABC, objectif 99, stop 104. Ancienne idée."), note);
console.log("Objectifs historiques et libellés OK");
assert.equal(five.comparable,76);
assert.equal(five.successes,76);
assert.equal(report.obstacle,null);
assert.equal(studyPotential(far,bars,today,null)!.obstacle,103);
assert.equal(studyPotential(plan,bars.map((b,i)=>i>=396?{...b,h:120}:b),today,null)!.rows[2].early.comparable,0);
