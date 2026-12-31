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
