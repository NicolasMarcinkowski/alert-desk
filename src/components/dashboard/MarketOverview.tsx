import { unstable_cache } from "next/cache";
import { fetchDailyBars } from "@/lib/marketdata/bars";
import { MarketChart } from "./MarketChart";

const loadMarket = unstable_cache(async () => {
  return Promise.all(["SPY", "QQQ"].map(async symbol => {
    const bars = await fetchDailyBars(symbol, "6mo");
    const points = (bars ?? [])
      .filter(b => Number.isFinite(b.t) && b.c > 0)
      .slice(-64)
      .map(b => ({ day: new Date(b.t).toISOString().slice(0, 10), price: b.c }));
    return { symbol, points };
  }));
}, ["us-market-daily-v1"], { revalidate: 300 });

export async function MarketOverview() {
  const market = await loadMarket();
  return <MarketChart market={market} />;
}
