import assert from "node:assert/strict";
import { sendReminder } from "../../src/lib/plans/reminder.ts";
import { isTradingDay, sessionClose } from "../../src/lib/ideas/calendar.ts";
import { addSessions } from "../../src/lib/ideas/validate.ts";

assert.equal(addSessions("2026-12-31", 1), "2027-01-04");
assert.equal(addSessions("2027-03-25", 1), "2027-03-29");
assert.equal(isTradingDay("2027-06-18"), false);
assert.equal(sessionClose("2027-11-26"), Date.parse("2027-11-26T18:00Z"));
assert.equal(sessionClose("2028-07-03"), Date.parse("2028-07-03T17:00Z"));
assert.equal(sessionClose("2027-07-06"), Date.parse("2027-07-06T20:00Z"));


let marked = 0;
let sent = 0;
const mark = async () => ++marked;
const due = async () => marked === 0;
const send = async () => {
  sent++;
  return { discord: { ok: true }, telegram: { ok: false } };
};
await sendReminder("plan", due, async () => ({}), mark);
await sendReminder("plan", due, async () => ({ telegram: { ok: false } }), mark);
await assert.rejects(sendReminder("plan", due, async () => { throw Error("offline"); }, mark));
assert.equal(marked, 0);
await Promise.all([sendReminder("plan", due, send, mark), sendReminder("plan", due, send, mark)]);
await sendReminder("plan", due, send, mark);
assert.equal(marked, 1);
assert.equal(sent, 1);
console.log("Calendrier et rappels OK");

import { realizedUsd } from "../../src/lib/ideas/realized.ts";
const fill = { commissionCurrency: "USD", commission: "2", ibkrCodes: null };
const trade = {
  status: "CLOSED", realizedPnl: "12", commissions: "2", pnlConfirmed: true,
  account: { userId: "owner", broker: "IBKR" }, instrument: { currency: "USD" },
  executions: [fill],
};
assert.equal(realizedUsd("owner", trade), 10);
assert.equal(realizedUsd("other", trade), null);
assert.equal(realizedUsd("owner", { ...trade, status: "OPEN" }), null);
assert.equal(realizedUsd("owner", { ...trade, pnlConfirmed: false }), null);
assert.equal(realizedUsd("owner", { ...trade, executions: [{ ...fill, commissionCurrency: "EUR" }] }), null);
assert.equal(realizedUsd("owner", { ...trade, executions: [{ ...fill, ibkrCodes: "C;Ex" }] }), null);
assert.equal(realizedUsd("owner", { ...trade, realizedPnl: "-12" }), -14);
