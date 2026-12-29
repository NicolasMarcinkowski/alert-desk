import assert from "node:assert/strict";
import { drawdownPct, realized } from "../../src/lib/paper/performance.ts";

assert.equal(drawdownPct(1000, []), null);
assert.equal(drawdownPct(1000, [{ equity: 750 }]), 25);
assert.equal(drawdownPct(1000, [{ equity: 1500 }, { equity: 900 }, { equity: 1700 }]), 40);
const fill = (id: string, deltaCents: number, closesFillId: string | null = null) =>
  ({ id, deltaCents, closesFillId, outcome: "EXECUTED" });
assert.deepEqual(realized([
  fill("a", -10100), fill("b", -20100), fill("c", -15100),
  fill("d", 14900, "a"), fill("e", 15900, "b"),
  { ...fill("f", 0, "c"), outcome: "UNFILLED" },
]), { closed: 2, wins: 1, losses: 1, netCents: 600 });
console.log("Bilan simulé OK");
