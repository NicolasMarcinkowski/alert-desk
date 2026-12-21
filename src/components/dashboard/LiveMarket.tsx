"use client";

import { useEffect, useState } from "react";
import { FreshnessBadge } from "@/components/ui/FreshnessBadge";

type Quotes = Record<string, { price: number; ts: number }>;
const clock = new Intl.DateTimeFormat("fr-FR", { timeStyle: "medium", timeZone: "America/New_York" });
const price = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "USD" });

export function LiveMarket() {
  const [quotes, setQuotes] = useState<Quotes>({});
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const res = await fetch("/api/market/ibkr", {
          cache: "no-store", signal: AbortSignal.timeout(3000),
        });
        if (res.status === 401 || res.status === 403) stopped = true;
        const data = res.ok ? await res.json() : {};
        if (!stopped || !res.ok) setQuotes(data);
      } catch {
        if (!stopped) setQuotes({});
      }
      if (!stopped) timer = setTimeout(refresh, 5000);
    }
    void refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);
  return (
    <section className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-edge bg-surface px-5 py-3 text-sm">
      <h2 className="font-semibold">IBKR · Séance US · 5 s</h2>
      {["SPY", "QQQ"].map(symbol => {
        const quote = quotes[symbol];
        return (
          <div key={symbol} className="flex items-center gap-2">
            <strong>{symbol}</strong>
            {quote ? (
              <>
                <span className="font-mono text-accent">{price.format(quote.price)}</span>
                {/* Le serveur rejette toute barre de plus de 25 s : LIVE est honnête */}
                <FreshnessBadge kind="live" />
                <span className="text-xs text-ink-soft">{clock.format(quote.ts)} NY</span>
              </>
            ) : <span className="text-xs text-ink-soft">En attente de cotation</span>}
          </div>
        );
      })}
    </section>
  );
}
