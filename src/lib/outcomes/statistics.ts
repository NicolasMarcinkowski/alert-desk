import type { OutcomeStatusKey } from "./types";
type Observation = {
  source: string;
  strategyKey: string;
  strategyVersion: number;
  executionVersion: number;
  horizon: string;
  regime: string;
  symbol: string;
  status: OutcomeStatusKey;
  netReturnPct: number | null;
};

export function summarize(values: readonly number[]) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  if (!n) return null;
  const rate = sorted.filter((x) => x > 0).length / n;
  // Wilson score interval for the positive proportion.
  const z = 1.95996398454,
    k = (z * z) / n;
  const center = (rate + k / 2) / (1 + k);
  const radius = (z * Math.sqrt((rate * (1 - rate) + k / 4) / n)) / (1 + k);
  return {
    n,
    rate,
    low: Math.max(0, center - radius),
    high: Math.min(1, center + radius),
    mean: sorted.reduce((a, b) => a + b, 0) / n,
    median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
  };
}

export function groupOutcomes(
  rows: readonly Observation[],
  split: "symbol" | "regime" | "none" = "none",
) {
  const buckets = new Map<string, { row: Observation; values: number[] }>();
  for (const row of rows) {
    if (
      row.status !== "RESOLVED" ||
      row.netReturnPct === null ||
      !Number.isFinite(row.netReturnPct)
    )
      continue;
    const key = JSON.stringify([
      row.source,
      row.strategyKey,
      row.strategyVersion,
      row.executionVersion,
      row.horizon,
      split === "none" ? null : row[split],
    ]);
    const bucket = buckets.get(key) ?? { row, values: [] };
    bucket.values.push(row.netReturnPct);
    buckets.set(key, bucket);
  }
  return Array.from(buckets, ([key, { row, values }]) => ({
    key,
    row,
    ...summarize(values)!,
  })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
}
