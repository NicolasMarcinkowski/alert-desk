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

const {radarStep, entryQuote} = await import("../../src/lib/radar/watch.ts");
const t = time.getTime();
const step = (minutes:number, bid:number, spot=389, previous=0, milestone=0, delay=15, entryBid:number|null=3.9) =>
  radarStep(t,t+(minutes+delay)*60000,previous,milestone,"CALL",386,4,{time:t+minutes*60000,spot,bid},undefined,entryBid);
assert.equal(step(0,5),null);
assert.equal(step(5,5,389,t+5*60000),null);
assert.equal(step(1,5,389,0,0,26),null);
assert.equal(step(5,4.8)?.milestone,0);
assert.equal(step(10,6)?.milestone,50);
assert.equal(step(11,5,389,0,50)?.milestone,50);
assert.equal(step(12,8)?.milestone,100);
assert.equal(step(13,2,385)?.outcome,"STOP");
assert.equal(step(60,3)?.outcome,"TIME");
assert.equal(step(85,3)?.outcome,"INCOMPLETE");
assert.equal(radarStep(t,t+60000,0,0,"PUT",390,4,{time:t+60000,bid:2,spot:391})?.outcome,"STOP");

// Entrée : première chaîne datée APRÈS la détection, jamais la prime affichée à l'annonce (datée ~15 min avant)
assert.equal(entryQuote(t, t, {ask:4, bid:3.9}), null, "chaîne datée de la détection même : pas encore");
assert.equal(entryQuote(t, t-15*60000, {ask:4, bid:3.9}), null, "chaîne antérieure au signal");
assert.deepEqual(entryQuote(t, t+60000, {ask:4.2, bid:4.1}), {ask:4.2, bid:4.1, at:t+60000});
assert.deepEqual(entryQuote(t, t+60000, {ask:4.2, bid:null}), {ask:4.2, bid:null, at:t+60000}, "vendeur seul : entrée possible, sans référence des paliers négatifs");
assert.equal(entryQuote(t, t+60000, {ask:null, bid:4.1}), null, "sans vendeur, pas d'entrée");
assert.equal(entryQuote(t, t+60000, {ask:4, bid:4.5}), null, "fourchette inversée");
assert.equal(entryQuote(t, t+60000, undefined), null);

const {matchesContract, currentChain} = await import("../../src/lib/options/quote-validity.ts");
assert.ok(matchesContract("TSLA","2027-01-04","CALL",392.5,"TSLA270104C00392500"));
assert.ok(!matchesContract("TSLA","2027-01-04","PUT",392.5,"TSLA270104C00392500"));
assert.ok(!matchesContract("TSLA","2027-01-05","CALL",392.5,"TSLA270104C00392500"));
assert.ok(!matchesContract("TSLA","2027-01-04","CALL",390,"TSLA270104C00392500"));
assert.ok(currentChain(t-15*60000,t));
assert.ok(!currentChain(t-26*60000,t));
assert.ok(!currentChain(t+1,t));
assert.equal(step(66,4,386,0,0,10),null);
assert.equal(step(61,4,380)?.outcome,"TIME");
assert.equal(radarStep(t,t+21*60000,0,0,"CALL",386,4,{time:t+6*60000,bid:2,spot:390},t+5*60000)?.outcome,"STOP");

const {premiumStep, stepLabel, reachedOrPassed} = await import("../../src/lib/notify/milestones.ts");
const {signalCode} = await import("../../src/lib/notify/reference.ts");
assert.equal(step(5,5)?.level,25);
// Acheteur d'entrée 3,90 : 3 = −23 % depuis l'acheteur, pas encore un palier (−25 % depuis le vendeur)
assert.equal(step(12,3,389,0,50)?.level,0);
assert.equal(step(12,2.9,389,0,50)?.level,-25, "2,90 = −25,6 % depuis 3,90");
assert.equal(step(12,2.9,389,0,50,15,null)?.level,0, "acheteur d'entrée inconnu : aucun palier négatif");
assert.equal(step(5,5,389,0,0,15,null)?.level,25, "les paliers positifs restent mesurés depuis la prime payée");
assert.equal(premiumStep(4,2,4),-50);
assert.equal(premiumStep(4,1,4),-75);
assert.equal(premiumStep(4,3.01,4),0);
assert.equal(premiumStep(4,4.99,4),0);
// Défaut constaté : achat au vendeur 4,00, acheteur 3,00 à l'instant même (fourchette 29 % du milieu,
// admise jusqu'à 50 %). Sans mouvement du marché, aucune carte « −25 % ».
assert.equal(premiumStep(4,3,3),0, "la fourchette seule ne déclenche pas −25 %");
assert.equal(premiumStep(4,2.25,3),-25, "le vrai −25 % depuis l'acheteur d'entrée");
assert.equal(premiumStep(4,1.5,3),-50);
assert.equal(premiumStep(4,0.75,3),-75);
assert.equal(premiumStep(4,5,3),25, "gain depuis la prime payée : 4 → 5 = +25 %");
assert.equal(premiumStep(4,3,null),0, "acheteur d'entrée inconnu : aucun palier négatif");
assert.equal(premiumStep(4,3,0),0);
assert.equal(premiumStep(4,0,3),0);
assert.equal(stepLabel(50),"🟢 +50 %");
assert.equal(stepLabel(-25),"🔴 -25 %");
assert.ok(reachedOrPassed("DOWN25",["DOWN50"]));
assert.ok(!reachedOrPassed("UP25",["DOWN50"]));
assert.ok(reachedOrPassed("UP50",["EXIT"]));
assert.ok(reachedOrPassed("DOWN75",["CLOSE"]));
const {canBeSuperseded} = await import("../../src/lib/notify/milestones.ts");
// Une carte OPEN en attente de nouvelle tentative n'est jamais remplacée par un palier créé entre-temps
assert.equal(canBeSuperseded("OPEN"),false);
assert.equal(canBeSuperseded("CLOSE"),false);
assert.equal(canBeSuperseded("DOWN25"),true);
assert.equal(canBeSuperseded("UP50"),true);
assert.equal(canBeSuperseded("EXIT"),true);
assert.notEqual(signalCode("idea:123"),signalCode("paper:123"));
