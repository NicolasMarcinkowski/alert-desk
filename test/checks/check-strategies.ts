/* Smoke test numérique des évaluateurs de stratégies sur séries synthétiques. */
import {
  pullbackEma20,
  donchian55,
  putsDefensifs,
  rsi2Rebond,
  fadeSequence,
  isSkip,
  type StrategyInput,
} from "../../src/lib/setups/strategies.ts";
import type { Bar } from "../../src/lib/marketdata/bars.ts";

let failures = 0;
function check(label: string, cond: boolean, detail?: unknown) {
  if (!cond) {
    failures++;
    console.error(`FAIL ${label}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
  } else {
    console.log(`ok   ${label}`);
  }
}

const DAY = 24 * 60 * 60 * 1000;
/** Série de `n` bougies terminant HIER (la clôture du jour vient du live). */
function series(n: number, closeAt: (i: number) => number, vol = 1000): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const c = closeAt(i);
    const t = Date.now() - (n - i) * DAY;
    bars.push({ t, o: c * 0.999, h: c * 1.006, l: c * 0.994, c, v: vol });
  }
  return bars;
}
const okEarnings = { known: true, date: null };
const input = (over: Partial<StrategyInput>): StrategyInput => ({
  symbol: "SPY",
  etf: true,
  bars: [],
  live: 0,
  options: null,
  ivRank: null,
  earnings: okEarnings,
  ...over,
});

// ---------- S5 rebond RSI(2) : uptrend long + 3 fortes baisses ----------
{
  // 300 séances qui montent doucement (SMA200 croissante), puis 3 chutes
  const bars = series(300, (i) => 100 + i * 0.3);
  const last = bars[bars.length - 1].c; // ~189.7
  for (let k = 1; k <= 3; k++) {
    const c = last - k * 2.2;
    bars.push({ t: Date.now() - (3 - k + 1) * DAY, o: c + 1, h: c + 1.5, l: c - 0.5, c, v: 1000 });
  }
  const live = last - 8.5; // 4e baisse consécutive, nettement sous SMA5, > SMA200
  const r = rsi2Rebond(input({ bars, live }));
  check("S5 déclenche", r !== null && !isSkip(r), r);
  if (r && !isSkip(r)) {
    check("S5 stop = E − ATR", r.stop < r.entry && r.entry === Math.round(live * 100) / 100);
    check("S5 exitRule Connors", r.exitRule === "close_above_sma5");
    check("S5 target1 = SMA5 > entrée", r.target1 > r.entry);
  }
  // IV rank prioritaire sur les seuils absolus dans le conseil d'option
  const rHighRank = rsi2Rebond(input({ bars, live, ivRank: 75 }));
  check(
    "S5 conseil spread quand IV rank 75",
    rHighRank !== null && !isSkip(rHighRank) && rHighRank.optionAdvice.includes("IV rank 75"),
    rHighRank && !isSkip(rHighRank) ? rHighRank.optionAdvice : rHighRank
  );
}

// ---------- S5 ne déclenche PAS sous la SMA200 ----------
{
  const bars = series(300, (i) => 300 - i * 0.3); // downtrend
  const live = bars[bars.length - 1].c - 8;
  const r = rsi2Rebond(input({ bars, live }));
  check("S5 muet en downtrend", r === null, r);
}

// ---------- S6 fade CALL : 5 clôtures consécutives en baisse, amplitude > 2 ATR ----------
{
  const bars = series(300, (i) => 100 + i * 0.35);
  const last = bars[bars.length - 1].c;
  // 4 baisses closes + le live en 5e — amplitude cumulée large, RSI14 bas
  for (let k = 1; k <= 4; k++) {
    const c = last - k * 2.4;
    bars.push({ t: Date.now() - (4 - k + 1) * DAY, o: c + 1.2, h: c + 2, l: c - 0.6, c, v: 1000 });
  }
  const live = last - 4 * 2.4 - 2.4;
  const r = fadeSequence(input({ bars, live }));
  check("S6 déclenche CALL", r !== null && !isSkip(r) && r.direction === "CALL", r);
  if (r && !isSkip(r)) {
    const c0 = Number(r.context.c0);
    check("S6 T2 = C0 (retracement complet)", Math.abs(Number(r.target2) - c0) < 0.01);
    check("S6 T1 = mi-chemin", Math.abs(r.target1 - (r.entry + 0.5 * (c0 - r.entry))) < 0.01);
    check("S6 streak ≤ −4", Number(r.context.streak) <= -4, r.context.streak);
  }
}

// ---------- S6 muet si la tendance ne colle pas (baisses SOUS la SMA200) ----------
{
  const bars = series(300, (i) => 300 - i * 0.5);
  const last = bars[bars.length - 1].c;
  for (let k = 1; k <= 4; k++) {
    const c = last - k * 2;
    bars.push({ t: Date.now() - (4 - k + 1) * DAY, o: c + 1, h: c + 1.5, l: c - 0.5, c, v: 1000 });
  }
  const live = last - 10;
  const r = fadeSequence(input({ bars, live }));
  check("S6 pas de call contre-tendance", r === null, r);
}

// ---------- S1 : fail-closed earnings sur single name (+ contrôle positif) ----------
{
  // Uptrend en zigzag (RSI non dégénéré) + pullback 2 séances vers l'EMA20
  const zig = (i: number) => 100 + i * 0.25 + (i % 2 === 0 ? -0.9 : 0.9);
  const bars = series(320, zig);
  const last = bars[bars.length - 1].c;
  bars.push({ t: Date.now() - 2 * DAY, o: last, h: last + 0.2, l: last - 3.4, c: last - 2.8, v: 1000 });
  bars.push({ t: Date.now() - 1 * DAY, o: last - 2.8, h: last - 1.2, l: last - 4.2, c: last - 2, v: 1000 });
  const live = last - 1; // reprise, encore proche de la moyenne
  // Contrôle positif : earnings connus et lointains → signal complet attendu
  const ok = pullbackEma20(
    input({ symbol: "MSFT", etf: false, bars, live, earnings: { known: true, date: null } })
  );
  check("S1 déclenche (contrôle positif)", ok !== null && !isSkip(ok), ok);
  if (ok && !isSkip(ok)) {
    check("S1 fenêtre d'entrée 3 j (level_cross)", ok.entryMode === "level_cross" && ok.entryWindowDays === 3);
    check("S1 entrée au-dessus du high J−1", ok.entry > last - 1.2);
    check("S1 atrAtSignal présent", ok.atrAtSignal > 0);
  }
  // Earnings inconnus → même contexte, signal BLOQUÉ (fail-closed)
  const blocked = pullbackEma20(
    input({ symbol: "MSFT", etf: false, bars, live, earnings: { known: false, date: null } })
  );
  check(
    "S1 fail-closed earnings inconnu",
    blocked !== null && isSkip(blocked) && blocked.skipped.includes("fail-closed"),
    blocked
  );
  // Earnings dans 5 jours → bloqué aussi
  const soon = new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10);
  const blocked2 = pullbackEma20(
    input({ symbol: "MSFT", etf: false, bars, live, earnings: { known: true, date: soon } })
  );
  check("S1 bloqué earnings proches", blocked2 !== null && isSkip(blocked2), blocked2);
}

// ---------- S3 : régime baissier + cassure 20 j ----------
{
  // Downtrend en zigzag : RSI14 reste au-dessus de 25, pente SMA200 négative
  const zag = (i: number) => 400 - i * 0.35 + (i % 2 === 0 ? 1.1 : -1.1);
  const bars = series(320, zag);
  const cLows = bars.map((b) => b.l);
  const low20 = Math.min(...cLows.slice(-20));
  const live = low20 * 0.999 - 0.4; // juste sous le niveau de cassure
  const r = putsDefensifs(input({ bars, live }));
  check("S3 déclenche PUT", r !== null && !isSkip(r) && r.direction === "PUT", r);
  if (r && !isSkip(r)) {
    check("S3 stop > entrée (PUT)", r.stop > r.entry);
    check("S3 T1 sous l'entrée", r.target1 < r.entry);
    check("S3 spread obligatoire", r.optionAdvice.includes("OBLIGATOIRE"));
  }
}

// ---------- S2 : cassure 55 j avec volume — et gardes ----------
{
  // Single name (extension max 25 %) : pente modérée + zigzag
  const base = (i: number) => 100 + i * 0.12 + (i % 2 === 0 ? -0.5 : 0.5);
  const bars = series(320, base);
  const last = bars[bars.length - 1].c;
  const high55 = Math.max(...bars.slice(-55).map((b) => b.h));
  const live = high55 * 1.004; // au-dessus du niveau ×1,001
  // Bougie du jour EN COURS (le scanner passe des bougies fraîches)
  bars.push({ t: Date.now(), o: last, h: live * 1.001, l: last * 0.998, c: live, v: 2000 });
  const r = donchian55(
    input({ symbol: "MSFT", etf: false, bars, live, earnings: { known: true, date: null } })
  );
  check("S2 déclenche sur volume fort", r !== null && !isSkip(r), r);
  if (r && !isSkip(r)) {
    check("S2 entrée = plus-haut 55 j × 1,001", Math.abs(r.entry - high55 * 1.001) < 0.02);
    check("S2 entrée à l'ouverture du lendemain (next_open)", r.entryMode === "next_open");
  }
  // Volume faible → muet
  bars[bars.length - 1] = { ...bars[bars.length - 1], v: 900 };
  const r2 = donchian55(
    input({ symbol: "MSFT", etf: false, bars, live, earnings: { known: true, date: null } })
  );
  check("S2 muet sans volume", r2 === null, r2);
  // Bougie du jour ABSENTE (Yahoo en retard) → skip fail-loud, jamais silencieux
  const stale = bars.slice(0, -1);
  const r3 = donchian55(
    input({ symbol: "MSFT", etf: false, bars: stale, live, earnings: { known: true, date: null } })
  );
  check(
    "S2 skip si bougie du jour absente",
    r3 !== null && isSkip(r3) && r3.skipped.includes("bougie du jour"),
    r3
  );
}

if (failures > 0) {
  console.error(`\n${failures} échec(s)`);
  process.exit(1);
}
console.log("\nTous les contrôles stratégies passent.");
