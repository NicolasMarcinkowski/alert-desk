"use client";

import { useState } from "react";
import { FreshnessBadge } from "@/components/ui/FreshnessBadge";

type Series = { symbol: string; points: { day: string; price: number }[] };
const money = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "USD" });
const pct = new Intl.NumberFormat("fr-FR", {
  style: "percent", signDisplay: "exceptZero", minimumFractionDigits: 2,
});
const periods = [
  { days: 5, label: "1 semaine" },
  { days: 21, label: "1 mois" },
  { days: 63, label: "3 mois" },
];

function shortDate(day: string) {
  return day.slice(5).split("-").reverse().join("/");
}

function summarize({ symbol, points }: Series, period: number) {
  const end = points.at(-1);
  const previous = points.at(-2);
  if (!end || !previous) return null;
  const windowPoints = points.slice(-period - 1);
  const prices = windowPoints.map(p => p.price);
  const base = prices[0];
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  const y = (price: number) => high === low ? 40 : 74 - 68 * (price - low) / (high - low);
  const line = prices.map((price, i) => [400 * i / (prices.length - 1), y(price)].join(",")).join(" ");
  return { symbol, end, daily: end.price / previous.price - 1, line,
    baseline: y(base), startDay: windowPoints[0].day, change: end.price / base - 1 };
}

function variation(value: number) {
  return value > 0 ? "text-gain" : value < 0 ? "text-loss" : "text-ink-soft";
}

export function MarketChart({ market }: { market: Series[] }) {
  const [period, setPeriod] = useState(21);
  const rows = market.map(series => summarize(series, period));
  const [spy, qqq] = rows;
  let summary = "Données partielles";
  if (!spy && !qqq) summary = "Cours indisponibles";
  else if (spy && qqq) {
    if (spy.end.day !== qqq.end.day) summary = "Séances différentes";
    else if (spy.daily > 0 && qqq.daily > 0) summary = "SPY et QQQ en hausse";
    else if (spy.daily < 0 && qqq.daily < 0) summary = "SPY et QQQ en baisse";
    else if (spy.daily * qqq.daily < 0) summary = "SPY et QQQ divergent";
    else summary = "Variation nulle sur au moins un ETF";
  }
  return (
    <section className="mb-4 overflow-hidden rounded-xl border border-edge bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-edge bg-linear-to-r from-accent/10 to-transparent px-5 py-4">
        <div>
          <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-accent">
            Marché US · Dernière séance <FreshnessBadge kind="eod" />
          </p>
          <h2 className="mt-1 text-lg font-semibold">{summary}</h2>
        </div>
        <div className="flex flex-wrap gap-1 rounded-lg border border-edge bg-bg p-1" role="group" aria-label="Période approximative des graphiques">
          {periods.map(({ days: n, label }) => (
            <button type="button" key={n} title={`Environ ${label} · ${n} jours de bourse`} aria-pressed={period === n} onClick={() => setPeriod(n)}
              className="cursor-pointer rounded-md px-3 py-1 text-xs text-ink-soft hover:text-ink aria-pressed:bg-accent/15 aria-pressed:text-accent">
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="grid divide-y divide-edge md:grid-cols-2 md:divide-x md:divide-y-0">
        {rows.map((row, i) => row ? (
          <article key={row.symbol} className="min-w-0 p-5">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <h3 className="text-xl font-bold">{row.symbol}</h3>
              <span className="font-mono tabular-nums">{money.format(row.end.price)}</span>
              <span className={`font-mono text-sm tabular-nums ${variation(row.daily)}`}>{pct.format(row.daily)} sur 1 jour</span>
            </div>
            <svg viewBox="0 0 400 80" preserveAspectRatio="none" className={`my-3 h-20 w-full ${variation(row.change)}`} aria-hidden="true">
              <defs>
                <linearGradient id={row.symbol} x2="0" y2="1">
                  <stop stopColor="currentColor" stopOpacity=".22" />
                  <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={`M0 ${row.baseline}H400`} stroke="var(--color-ink-mute)" strokeDasharray="4 4" />
              <polygon points={`0,80 ${row.line} 400,80`} fill={`url(#${row.symbol})`} />
              <polyline points={row.line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            </svg>
            <div className="flex flex-wrap justify-between gap-2 text-xs text-ink-soft">
              <span>Depuis le {shortDate(row.startDay)} <span className={`font-mono ${variation(row.change)}`}>{pct.format(row.change)}</span></span>
              <time dateTime={row.end.day}>Au {row.end.day.split("-").reverse().join("/")}</time>
            </div>
          </article>
        ) : (
          <p className="p-5 text-sm text-ink-soft" key={market[i].symbol}>{market[i].symbol} · Historique indisponible</p>
        ))}
      </div>
      <p className="border-t border-edge px-5 py-3 text-xs text-ink-soft">Yahoo Finance · Cours journaliers potentiellement différés. Les pointillés indiquent le cours de départ.</p>
    </section>
  );
}
