import { summarize } from "@/lib/outcomes/statistics";

export interface Observation {
  provider: string;
  symbol: string;
  regime: string;
  origin: string;
  prompt: number;
  version: number;
  state: string;
  entered: boolean;
  exitAt: number | null;
  netPct: number | null;
  optionState: string;
  sellAt: number | null;
  optionNet: number | null;
}

/** Baisse sur gains réalisés en USD. Les sorties simultanées sont agrégées
 * avant de mesurer le recul pour ne pas dépendre de l'ordre de lecture. */
function stats(trades: { at: number; pnl: number }[]) {
  const values = trades.map(t => t.pnl);
  const summary = summarize(values);
  if (!summary) return null;
  const events = new Map<number, number>();
  for (const t of trades) events.set(t.at, (events.get(t.at) ?? 0) + t.pnl);
  let balance = 0, peak = 0, drawdown = 0;
  for (const [, delta] of [...events].sort((a, b) => a[0] - b[0])) {
    balance += delta;
    peak = Math.max(peak, balance);
    drawdown = Math.max(drawdown, peak - balance);
  }
  return { ...summary, wins: values.filter(v => v > 0).length, balance, drawdown };
}

export function scoreIdeas(rows: Observation[], split: "provider" | "symbol" | "regime" = "provider") {
  const groups = new Map<string, Observation[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.origin, row.prompt, row.version, row.provider, row[split]]);
    const bucket = groups.get(key) ?? [];
    bucket.push(row);
    groups.set(key, bucket);
  }
  return Array.from(groups.values(), group => {
    const count = (state: string) => group.filter(r => r.state === state).length;
    const title = stats(group.flatMap(r =>
      r.netPct !== null && r.exitAt !== null ? [{ at: r.exitAt, pnl: r.netPct * 10 }] : []));
    const options = stats(group.flatMap(r =>
      r.optionState === "CLOSED" && r.optionNet !== null && r.sellAt !== null
        ? [{ at: r.sellAt, pnl: r.optionNet }] : []));
    const { provider, origin, prompt, version, symbol, regime } = group[0];
    return {
      provider, origin, prompt, version, symbol, regime, total: group.length,
      entered: group.filter(r => r.entered).length, waiting: count("WAITING"), open: count("OPEN"),
      expired: count("EXPIRED"), gap: count("GAP"), missing: count("MISSING"),
      targets: count("TARGET"), stops: count("STOPPED"), timed: count("TIME_STOP"),
      optionMissing: group.filter(r => r.entered && ["NO_ASK", "NO_BID", "MISSED", "MISSING"].includes(r.optionState)).length,
      title, options,
    };
  }).sort((a,b) => b.prompt - a.prompt || a.provider.localeCompare(b.provider));
}
