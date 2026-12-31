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
