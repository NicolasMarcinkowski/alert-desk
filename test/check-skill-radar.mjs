import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const directory = mkdtempSync(join(tmpdir(), "radar-replay-"));
const file = join(directory, "candles.json");
const start = Date.parse("2026-12-18T14:30:00Z");
const bars = Array.from({ length: 78 }, (_, i) => ({
  t: start + i * 300000,
  o: 100,
  c: 101,
  h: 102,
  l: 99,
  v: 100,
}));
const replay = (end) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        ".agents/skills/alert-desk-radar/scripts/expliquer.mjs",
        file,
        "15",
        end,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ),
  );
try {
  writeFileSync(file, JSON.stringify(bars));
  const baseline = replay("2026-12-18T14:46:00Z");
  assert.equal(baseline.bougiesSource, 3);
  assert.equal(baseline.signal.price, 101);
  assert.equal(baseline.fin, "2026-12-18T14:45:00.000Z");
  bars[3].c = 250;
  bars[3].h = 255;
  writeFileSync(file, JSON.stringify(bars));
  assert.deepEqual(replay("2026-12-18T14:46:00Z"), baseline);
  assert.ok(
    replay("2026-12-18T21:00:00Z").exclusionsAvantArbitrage.some((s) =>
      s.includes("15 h"),
    ),
  );
  assert.throws(() => replay("2026-12-18T14:46:00"));
  console.log(
    "Rejeu hors ligne · agrégation, coupure, séance et fuseau vérifiés",
  );
} finally {
  unlinkSync(file);
  rmdirSync(directory);
}
