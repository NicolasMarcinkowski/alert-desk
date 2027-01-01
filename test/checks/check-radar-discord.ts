import assert from "node:assert/strict";
import { radarCard } from "../../src/lib/radar/message.ts";
import { discordPayload } from "../../src/lib/notify/discord.ts";

const time = new Date("2026-12-31T17:25:00Z");
const signal = {symbol:"TSLA", direction:1, patterns:["Cassure 20 bougies","Sortie de compression"],
  minutes:5, price:389.23, invalid:386.95, volume:2.9,
  contract:{right:"CALL" as const, expiry:"2027-01-04",strike:392.5,ask:4.05,moves:[]}};
const card = radarCard(signal,time);
assert.equal(card.title,"TSLA · CALL 392,50 $ · 04/01/2027 @ 4,05 $");
assert.match(card.description,/~15 min.*405/);
assert.match(card.description,/sous .*386,95/);
assert.equal(card.timestamp,time.toISOString());
assert.deepEqual(discordPayload("long",card),{embeds:[card],allowed_mentions:{parse:[]}});
assert.deepEqual(discordPayload("simple"),{content:"simple",allowed_mentions:{parse:[]}});
const lower = radarCard({...signal,direction:-1,contract:null,invalid:null,volume:0},time);
assert.notEqual(lower.color,card.color);
assert.match(lower.description,/Aucun contrat coté/);
assert.doesNotMatch(lower.description,/Invalide|Volume|CALL|PUT/);

const {radarStep} = await import("../../src/lib/radar/watch.ts");
const t = time.getTime();
const step = (minutes:number, bid:number, spot=389, previous=0, milestone=0, delay=15) =>
  radarStep(t,t+(minutes+delay)*60000,previous,milestone,"CALL",386,4,{time:t+minutes*60000,spot,bid});
assert.equal(step(0,5),null);
assert.equal(step(5,5,389,t+5*60000),null);
assert.equal(step(1,5,389,0,0,26),null);
assert.equal(step(5,4.8)?.milestone,20);
assert.equal(step(10,6)?.milestone,50);
assert.equal(step(11,5,389,0,50)?.milestone,50);
assert.equal(step(12,8)?.milestone,100);
assert.equal(step(13,2,385)?.outcome,"STOP");
assert.equal(step(60,3)?.outcome,"TIME");
assert.equal(step(85,3)?.outcome,"INCOMPLETE");
assert.equal(radarStep(t,t+60000,0,0,"PUT",390,4,{time:t+60000,bid:2,spot:391})?.outcome,"STOP");
