import type { Bar } from "@/lib/marketdata/bars";

export const symbols =
  "SPY QQQ AAPL NVDA MSFT AMZN META GOOGL AMD TSLA PLTR AVGO NFLX ARM TSM JPM XOM MU COIN IWM".split(
    " ",
  );
export const step = 300_000;
const day = 86400000;
const ny = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
});

export function minute(t: number) {
  const [h, m] = ny.format(t).split(":").map(Number);
  return h * 60 + m;
}

export function clean(bars: Bar[], now: number) {
  const unique = new Map<number, Bar>();
  for (const b of bars) {
    if (
      b.t % step ||
      b.t + step > now ||
      !Object.values(b).every(Number.isFinite)
    )
      continue;
    if (
      b.l <= 0 ||
      b.v <= 0 ||
      b.h < Math.max(b.o, b.c) ||
      b.l > Math.min(b.o, b.c)
    )
      continue;
    const m = minute(b.t);
    if (m >= 570 && m < 960) unique.set(b.t, b);
  }
  return [...unique.values()].sort((a, b) => a.t - b.t);
}

export type Candle = { [K in keyof Bar]: Bar[K] } & { slot: number; end: number; session: number };
export function aggregate(bars: Bar[], minutes: number): Candle[] {
  const result: Candle[] = [];
  const count = minutes / 5;
  for (let i = 0; i + count <= bars.length; i++) {
    const b = bars[i];
    const slot = minute(b.t) - 570;
    if (slot % minutes || slot + minutes > 390) continue;
    const last = bars[i + count - 1];
    if (last.t !== b.t + (count - 1) * step) continue;
    const chunk = bars.slice(i, i + count);
    result.push({
      ...b,
      slot,
      session: Math.floor(b.t / day),
      end: last.t + step,
      h: Math.max(...chunk.map((x) => x.h)),
      l: Math.min(...chunk.map((x) => x.l)),
      c: last.c,
      v: chunk.reduce((a, x) => a + x.v, 0),
    });
    i += count - 1;
  }
  return result;
}

export type Signal = {
  end: number;
  price: number;
  direction: number;
  patterns: string[];
  volume: number;
  pressure: number;
  vwap: number;
  score: number;
};
export type Stats = Record<string, { n: number; wins: number; sum: number }>;
export type Frame = {
  minutes: number;
  last: Signal | null;
  candles: Candle[];
  stats: Stats;
};
export type Article = {
  headline: string;
  url: string;
  time: number;
  source: string;
};
// Bump when selection, scoring or simulated execution changes.
export const strategyVersion = "v1";
export function currentStrategy(payload: unknown) {
  return typeof payload === "object" && payload !== null &&
    "strategyVersion" in payload && payload.strategyVersion === strategyVersion;
}

export type Snapshot = { strategyVersion?: string; frames: Frame[]; news: Article[]; newsOk: boolean };
export type EventData = Signal & { strategyVersion?: string; minutes: number; news: Article[] };

// One hour from the next available open, same session only. 10 bps round trip.
export function outcome(bars: Map<number, Bar>, at: number, direction: number) {
  const start = bars.get(at);
  if (!start) return null;
  for (let i = 1; i < 12; i++) if (!bars.has(at + i * step)) return null;
  const exit = bars.get(at + 11 * step)!;
  return direction * (exit.c / start.o - 1) * 100 - 0.1;
}

export function evaluate(
  bars: Bar[],
  minutes: number,
  lookup: Map<number, Bar>,
): Frame {
  const candles = aggregate(bars, minutes);
  const history = new Map<number, number[]>();
  const stats: Stats = {};
  let last: Signal | null = null;
  let openingCount = 0;
  let weighted = 0,
    total = 0,
    previousVWAP = 0,
    openingHigh = 0,
    openingLow = Infinity;
  for (const [i, b] of candles.entries()) {
    const p = candles[i - 1],
      a = candles[i - 2];
    if (!p || p.session !== b.session) {
      weighted = total = previousVWAP = openingHigh = 0;
      openingLow = Infinity;
      openingCount = 0;
    }
    weighted += ((b.h + b.l + b.c) / 3) * b.v;
    total += b.v;
    const vwap = weighted / total;
    const prior = history.get(b.slot) ?? [];
    const volume =
      prior.length >= 5
        ? (b.v * prior.length) / prior.reduce((x, y) => x + y, 0)
        : 0;
    history.set(b.slot, [...prior.slice(-9), b.v]);
    const direction = b.c >= b.o ? 1 : -1;
    const up = direction === 1;
    const range = b.h - b.l;
    const body = Math.abs(b.c - b.o);
    const pressure = range ? (2 * (b.c - b.l)) / range - 1 : 0;
    const patterns: string[] = [];
    const continuous = p && (minutes === 390 || p.end === b.t);
    const prev = candles.slice(Math.max(0, i - 20), i);
    if (
      prev.length === 20 &&
      (up
        ? b.c > Math.max(...prev.map((x) => x.h))
        : b.c < Math.min(...prev.map((x) => x.l)))
    ) {
      patterns.push("Cassure 20 bougies");
    }
    if (continuous && body > 0) {
      // Definitions use only candles available at the instant of the signal.
      if (
        up &&
        a &&
        (minutes === 390 || a.end === p.t) &&
        a.o - a.c > 0.6 * (a.h - a.l) &&
        Math.abs(p.c - p.o) < 0.3 * (a.o - a.c) &&
        Math.max(p.c, p.o) <= a.c &&
        b.c > (a.o + a.c) / 2
      )
        patterns.push("Étoile du matin");
      if (
        prev.length === 20 &&
        (minutes === 390 || prev[0].session === b.session)
      ) {
        const meanRange = prev.reduce((sum, x) => sum + x.h - x.l, 0) / 20;
        const tight = prev.slice(-4);
        const ceiling = Math.max(...tight.map((x) => x.h));
        const floor = Math.min(...tight.map((x) => x.l));
        if (
          meanRange > 0 &&
          ceiling - floor < 1.4 * meanRange &&
          (up ? b.c > ceiling : b.c < floor)
        )
          patterns.push("Sortie de compression");
        const impulse = prev[15];
        if (
          up &&
          impulse.c - impulse.o > 2 * meanRange &&
          floor > (impulse.c + impulse.o) / 2 &&
          p.c < impulse.c &&
          ceiling <= impulse.h &&
          b.c > impulse.h
        )
          patterns.push("Drapeau haussier");
        const left = prev.slice(0, 7),
          right = prev.slice(13);
        const peak = Math.max(...left.map((x) => x.h));
        const second = Math.max(...right.map((x) => x.h));
        const neck = Math.min(...prev.slice(7, 13).map((x) => x.l));
        if (
          !up &&
          Math.abs(peak - second) < 0.4 * meanRange &&
          Math.min(peak, second) - neck > 2 * meanRange &&
          right.every((x) => x.l >= neck) &&
          b.c < neck
        )
          patterns.push("Double sommet");
      }
      if (
        up
          ? p.c < p.o && b.o <= p.c && b.c >= p.o
          : p.c > p.o && b.o >= p.c && b.c <= p.o
      )
        patterns.push("Englobante");
      if (
        a &&
        (minutes === 390 || a.end === p.t) &&
        body >= 0.1 * range &&
        body <= 0.35 * range
      ) {
        if (up && a.c > p.c && b.o - b.l >= 2 * body && b.h - b.c <= body)
          patterns.push("Marteau");
        if (!up && a.c < p.c && b.h - b.o >= 2 * body && b.c - b.l <= body)
          patterns.push("Étoile filante");
      }
      if (
        minutes < 390 &&
        (p.c - previousVWAP) * direction <= 0 &&
        (b.c - vwap) * direction > 0
      )
        patterns.push("Franchissement VWAP");
      if (
        minutes <= 15 &&
        b.slot >= 30 &&
        b.slot < 120 &&
        openingCount * minutes === 30 &&
        (up
          ? p.c <= openingHigh && b.c > openingHigh
          : p.c >= openingLow && b.c < openingLow)
      )
        patterns.push("Cassure ouverture");
    }
    if (b.slot < 30) {
      openingCount++;
      openingHigh = Math.max(openingHigh, b.h);
      openingLow = Math.min(openingLow, b.l);
    }
    previousVWAP = vwap;
    const score =
      (patterns.length ? 35 : 0) +
      (patterns.length > 1 ? 10 : 0) +
      (volume >= 2 ? 30 : volume >= 1.5 ? 20 : 0) +
      (pressure * direction >= 0.5 ? 15 : 0) +
      ((b.c - vwap) * direction > 0 ? 10 : 0);
    last = {
      end: b.end,
      price: b.c,
      direction,
      patterns,
      volume,
      pressure,
      vwap,
      score,
    };
    if (score < 80 || minutes === 390 || minute(b.end) >= 900) continue;
    const result = outcome(lookup, b.end, direction);
    if (result === null) continue;
    for (const name of patterns) {
      const key = name + (up ? " ↑" : " ↓");
      const row = (stats[key] ??= { n: 0, wins: 0, sum: 0 });
      row.n++;
      row.sum += result;
      if (result > 0) row.wins++;
    }
  }
  return { minutes, last, candles: candles.slice(-24), stats };
}
