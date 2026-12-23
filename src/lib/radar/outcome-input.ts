import { strategyVersion, type EventData } from "./patterns.ts";
import { DEFAULT_COST_BPS, type SignalInput } from "../outcomes/types.ts";

export function radarInput(
  signalId: string,
  symbol: string,
  event: EventData,
  detectedAt: number,
  labels: Record<string, unknown> = {},
): SignalInput {
  const { score, patterns, volume, pressure, minutes } = event;
  return {
    source: "RADAR",
    signalId,
    symbol,
    strategyKey: [...patterns].sort().join(" + ") || "confluence",
    strategyVersion: Number(strategyVersion.slice(1)),
    direction: event.direction > 0 ? 1 : -1,
    detectedAt,
    entry: { kind: "next_open" },
    costBps: DEFAULT_COST_BPS,
    context: {
      ...labels,
      score,
      figures: [...patterns],
      volume,
      pressure,
      minutes,
    },
  };
}
