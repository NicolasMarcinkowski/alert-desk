import assert from "node:assert/strict";
import { measureIdeaPlan, STEP_MS, sessionOpen } from "../../src/lib/outcomes/measure.ts";
import { sessionClose } from "../../src/lib/ideas/calendar.ts";
import { scoreIdeas, type Observation } from "../../src/lib/ideas/score.ts";

const day = "2026-12-24";
const start = sessionOpen(day);
const plan = { direction: "CALL" as const, detectedAt: start - 60000,
  level: 100, stop: 98, target: 103, validUntil: day };
const bar = (t: number, o = 99, h = 100, l = 99, c = 100) => ({t,o,h,l,c,v:10});
const later = Date.parse("2027-01-08");
const both = measureIdeaPlan(plan, [bar(start, 99, 104, 97)], later);
assert.equal(both.state, "STOPPED");
assert.equal(both.netPct, -2.1);
assert.equal(measureIdeaPlan(plan, [bar(start,104,105,104,105)], later).state, "GAP");
assert.equal(measureIdeaPlan(plan, [bar(start)], start + STEP_MS - 1).state, "WAITING");
assert.equal(measureIdeaPlan(plan, [bar(start)], start + STEP_MS).state, "OPEN");
assert.equal(measureIdeaPlan(plan, [bar(start),bar(start + 2*STEP_MS,100,104)], later).state, "MISSING");
const put = measureIdeaPlan({...plan, direction:"PUT", stop:103, target:95}, [bar(start,101,102,94)], later);
assert.equal(put.state, "TARGET");
assert.equal(put.netPct, 4.9);
const session = (d: string) => Array.from({length:(sessionClose(d)-sessionOpen(d))/STEP_MS},
  (_,i) => bar(sessionOpen(d)+i*STEP_MS));
const half = session(day);
assert.equal(half.length,42);
assert.equal(measureIdeaPlan(plan, half.map(b=>({...b,h:99,c:99})),sessionClose(day)).state,"EXPIRED");
const gap = measureIdeaPlan(plan,[...half,bar(sessionOpen("2026-12-28"),96,97,95,96)],later);
assert.equal(gap.exitPrice,96);
const five = [day,"2026-12-28","2026-12-29","2026-12-30","2026-12-31"].flatMap(session);
const timed = measureIdeaPlan(plan,five,later);
assert.equal(timed.state,"TIME_STOP");
assert.equal(timed.netPct,-0.1);
assert.equal(timed.exitAt,sessionClose("2026-12-31"));
const base: Observation = {provider:"claude", origin:"LIVE", symbol:"SPY", regime:"UNKNOWN", version:1,
  prompt:4, state:"TARGET", entered:true, exitAt:1, netPct:2, optionState:"CLOSED", sellAt:1, optionNet:15};
const pending = {...base, state:"WAITING", entered:false, netPct:null, optionState:"WAITING", optionNet:null};
const group = [base, pending, {...pending,state:"EXPIRED"}, {...base,state:"STOPPED",exitAt:2,netPct:-1,optionState:"NO_BID",optionNet:null}];
const [r] = scoreIdeas(group);
assert.deepEqual([r.total,r.entered,r.expired,r.title?.rate,r.title?.mean,r.title?.drawdown,r.options?.n,r.optionMissing],
  [4,2,1,0.5,5,10,1,1]);
assert.equal(scoreIdeas([pending])[0].title,null);
assert.equal(scoreIdeas([base,{...base,origin:"BACKFILL"},{...base,prompt:3},{...base,provider:"codex"}]).length,4);
assert.equal(scoreIdeas([base,{...base,symbol:"AMD"}],"symbol").length,2);
assert.equal(scoreIdeas([base,{...base,regime:"BULL_LOW_VOL"}],"regime").length,2);
console.log("Suivi des idées OK");

const {rankContracts, expiries} = await import("../../src/lib/ideas/contract.ts");
const leg = {bid:2.4,ask:2.45,strike:100,contract:"ATM"};
const wide = {...leg,bid:1};
const ranked = rankContracts([wide,leg,{...leg,strike:140}],100,30,true,105,98);
assert.equal(ranked.length,1);
assert.ok(ranked[0].score > 0 && ranked[0].iv > 0);
assert.equal(rankContracts([leg],100,30,false,95,102).length,1);
assert.equal(rankContracts([leg],100,30,true,100.01,98).length,0);
assert.deepEqual(expiries([61,30,31,32,33,30,25].map(d=>d*86400),"1970-01-01"),[30,31,32].map(d=>d*86400));
const end = bar(start+2*STEP_MS,100,104);
assert.equal(measureIdeaPlan(plan,[bar(start),end],later).gapAt,start+STEP_MS);
assert.equal(measureIdeaPlan(plan,[bar(start),bar(start+STEP_MS,100,101,97),end],later).state,"STOPPED");

const {digestDay,digestText} = await import("../../src/lib/ideas/digest.ts");
assert.equal(digestDay(sessionClose(day)+3599999),null);
assert.equal(digestDay(sessionClose(day)+3600000),day);
assert.equal(digestDay(Date.parse("2026-12-25T23:00Z")),null);
assert.equal(digestDay(Date.parse("2026-12-28T21:59Z")),null);
const digestRow = {idea:{provider:"claude",symbol:"SPY",direction:"PUT",run:{promptVersion:4}},
  version:1,state:"STOPPED",entryAt:new Date(start),exitAt:new Date(start+STEP_MS),
  optionState:"CLOSED",buyAt:null,sellAt:new Date(start+STEP_MS),netPct:-2.1,optionNet:-15};
assert.match(digestText(day,[digestRow])!, /SPY ↓ entrée titre · stop -2,10 % · option vendue -15,00/);
assert.equal(digestText("2026-12-28",[digestRow]),null);
assert.match(digestText("2026-12-28",[{...digestRow,state:"OPEN",exitAt:null}])!,/titre ouvert/);
// Bilan long : Telegram jusqu'à 3 900 caractères, Discord refuse au-delà de 2 000 en `content`
{
  const {DIGEST_LIMITS} = await import("../../src/lib/ideas/digest.ts");
  const many = Array.from({length:100},(_,i)=>({...digestRow,idea:{...digestRow.idea,symbol:"T"+String(i).padStart(2,"0")}}));
  const telegram = digestText(day,many)!, discord = digestText(day,many,DIGEST_LIMITS.discord)!;
  const full = digestText(day,many,1e9)!;
  assert.ok(full.length > 3900, "le bilan d'essai dépasse les deux limites");
  assert.ok(telegram.length <= 3900);
  assert.ok(discord.length <= 2000, "Discord : au plus 2 000 caractères ("+discord.length+")");
  assert.ok(discord.endsWith("\nSuite dans Signaux › Idées IA"));
  assert.ok(telegram.endsWith("\nSuite dans Signaux › Idées IA"));
  // Coupe propre : chaque ligne gardée est une ligne entière du bilan complet
  for (const text of [telegram, discord]) {
    const kept = text.split("\n").slice(0,-1);
    assert.deepEqual(kept, full.split("\n").slice(0,kept.length));
  }
  assert.equal(telegram, digestText(day,many,DIGEST_LIMITS.telegram), "Telegram inchangé par défaut");
  const short = digestText(day,[digestRow])!;
  assert.equal(digestText(day,[digestRow],DIGEST_LIMITS.discord), short, "bilan court : même texte sur les deux canaux");
}
assert.equal(both.targetProgress,undefined);
const near = measureIdeaPlan(plan,[bar(start,99,102.8),bar(start+STEP_MS,100,104,97)],later);
assert.ok(near.targetProgress! > 0.9 && near.targetProgress! < 1);
const [diag] = scoreIdeas([{...base,optionNet:-1,excessHour:0.5},
  {...base,state:"STOPPED",targetProgress:0.9,netPct:-1,excessHour:-0.1}]);
assert.equal(diag.title?.factor,2);
assert.equal(diag.title?.payoff,2);
assert.equal(diag.divergence,1);
assert.equal(diag.lossesAtStop,1);
assert.equal(diag.near,1);
assert.equal(diag.excess?.mean,0.2);
assert.equal(scoreIdeas([base])[0].title?.factor,null);
