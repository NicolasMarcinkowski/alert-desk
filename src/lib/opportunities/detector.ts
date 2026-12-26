import { nyDay, nyMinute } from "../marketdata/ny-time";
import type { Quote } from "../marketdata/types";

// La version couvre le déclencheur, le filtre et la consigne d'analyse.
export const VERSION = 1;
export const MAX_AGE = 5_000;
export const CHECK_DELAY = 60_000;
export const CHECK_GRACE = 10_000;

// Clôtures anticipées des actions US, https://www.nyse.com/markets/hours-calendars
const shortSessions = new Set([
  "2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03",
  "2028-11-24", "2029-07-03", "2029-11-23", "2029-12-24",
]);
const close = (day: string) => shortSessions.has(day) ? 780 : 960;

export function usable(q: Quote, now: number) {
  return q.source === "finnhub" && q.websocket === true && !q.delayed &&
    Number.isFinite(q.last) && q.last > 0 && q.last < 1e12 &&
    Number.isSafeInteger(q.ts) && q.ts <= now && now - q.ts <= MAX_AGE &&
    ![0, 6].includes(new Date(q.ts).getUTCDay()) && nyMinute(q.ts) >= 570 && nyMinute(now) < close(nyDay(now));
}

export interface Detection {
  symbol: string;
  price: number;
  level: number;
  direction: 1 | -1;
  tickAt: number;
  detectedAt: number;
  filterPassed: boolean | null;
  context: {
    benchmark: string;
    movePct: number | null;
    benchmarkPct: number | null;
    typicalPct: number | null;
  };
}

type Tape = {
  day: string;
  last: Quote;
  high: number;
  low: number;
  closes: Map<number, number>;
  fired: boolean;
};

function change(tape: Tape | undefined, end: number) {
  const first = tape?.closes.get(end - 5);
  const last = tape?.closes.get(end);
  return first && last ? (last / first - 1) * 100 : null;
}

// Référence locale robuste : médiane des amplitudes sur cinq minutes,
// sur les 20 fenêtres précédentes. Les cinq dernières minutes sont exclues.
function typical(tape: Tape, end: number) {
  const values: number[] = [];
  for (let i = 5; i < 25; i++) {
    const delta = change(tape, end - i);
    if (delta === null) return null;
    values.push(Math.abs(delta));
  }
  values.sort((a, b) => a - b);
  return (values[9] + values[10]) / 2;
}

export class Detector {
  private tapes = new Map<string, Tape>();

  latest(symbol: string) {
    return this.tapes.get(symbol)?.last;
  }

  // Appelé uniquement pour les transactions WebSocket, jamais sur le priming REST.
  observe(q: Quote, now: number): Detection | null {
    if (!usable(q, now)) return null;
    const day = nyDay(q.ts);
    const minute = nyMinute(q.ts);
    let tape = this.tapes.get(q.symbol);
    if (tape && q.ts < tape.last.ts) return null;
    if (!tape || day !== tape.day) {
      tape = { day, last: q, high: 0, low: Infinity, closes: new Map(), fired: false };
      this.tapes.set(q.symbol, tape);
    }
    const previous = tape.last;
    tape.last = q;
    tape.closes.set(minute, q.last);
    if (minute < 600) {
      tape.high = Math.max(q.last, tape.high);
      tape.low = Math.min(q.last, tape.low);
      return null;
    }
    // Une seule cassure par titre et séance, en laissant 1 h + l'entrée
    // à la prochaine ouverture de bougie avant la clôture.
    if (tape.fired || nyMinute(now) >= close(day) - 65 || tape.high <= tape.low) return null;
    const direction = q.last > tape.high ? 1 : q.last < tape.low ? -1 : null;
    if (!direction) return null;
    tape.fired = true;
    // Un redémarrage ou un trou de flux ne doit pas créer un faux franchissement.
    if (q.ts - previous.ts > MAX_AGE) return null;
    for (let m = 570; m < 600; m++) if (!tape.closes.has(m)) return null;
    return this.snapshot(q, now, direction, direction === 1 ? tape.high : tape.low);
  }

  snapshot(q: Quote, now: number, direction: 1 | -1, level: number): Detection {
    const end = nyMinute(q.ts) - 1;
    const tape = this.tapes.get(q.symbol);
    const benchmark = q.symbol === "SPY" ? "QQQ" : "SPY";
    const market = this.tapes.get(benchmark);
    const ready = tape?.day === nyDay(q.ts);
    const movePct = ready ? change(tape, end) : null;
    const typicalPct = ready ? typical(tape, end) : null;
    const benchmarkPct = market?.day === nyDay(q.ts) && usable(market.last, now)
      ? change(market, end) : null;
    const filterPassed = movePct === null || typicalPct === null || benchmarkPct === null
      ? null
      : direction * movePct > typicalPct && direction * (movePct - benchmarkPct) > 0;
    return {
      symbol: q.symbol, price: q.last, level, direction, tickAt: q.ts, detectedAt: now,
      filterPassed, context: { movePct, typicalPct, benchmark, benchmarkPct },
    };
  }
}

export function checkLevel(d: Detection, q: Quote | undefined, now: number) {
  if (!q || q.symbol !== d.symbol || !usable(q, now) ||
      q.ts < d.detectedAt + CHECK_DELAY || now > d.detectedAt + CHECK_DELAY + CHECK_GRACE) return null;
  return { held: (q.last - d.level) * d.direction > 0, price: q.last, at: q.ts };
}
