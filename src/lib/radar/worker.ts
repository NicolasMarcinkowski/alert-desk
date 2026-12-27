import type { Bar } from "../marketdata/bars";
import { radarContext } from "./context";
import { selectSignals, detectionDelayMs } from "./selection";
import { loadIntradayBars } from "@/lib/marketdata/intraday-store";
import {
  registerSignal,
  resolvePendingOutcomes,
  spyDailyBars,
} from "@/lib/outcomes/repository";
import { radarInput } from "./outcome-input";
import { prisma } from "@/lib/db/client";
import { dispatchToUser } from "@/lib/notify/dispatch";
import {
  currentStrategy,
  strategyVersion,
  evaluate,
  minute,
  outcome,
  step,
  symbols,
  type EventData,
} from "./patterns";
import { explain } from "./analysis";
import { headlines, prices } from "./sources";
import { rememberHeadlines } from "./news-cache";

async function record(
  symbol: string,
  event: EventData,
  labels: (spy: Map<number, Bar>) => Record<string, unknown>,
) {
  const id = [symbol, event.end].join("-");
  const reference = await loadIntradayBars(
    "SPY",
    "5m",
    event.end - 6 * step,
    event.end - step,
  ).catch(() => []);
  const detected = new Date();
  const inserted = await prisma.radarSignal.createMany({
    data: [{ id, symbol, detected, payload: { ...event, strategyVersion } }],
    skipDuplicates: true,
  });
  if (!inserted.count) return;
  try {
    // Régime figé à la détection : SPY journalier via le bar-cache partagé
    // (sinon UNKNOWN presque toujours — le radar ne lit pas ce cache).
    const spy = await spyDailyBars().catch(() => null);
    await registerSignal(
      radarInput(
        id,
        symbol,
        event,
        detected.getTime(),
        labels(new Map(reference.map((b) => [b.t, b]))),
      ),
      spy,
    );
  } catch {
    console.warn("[radar] enregistrement labo impossible", id);
  }
  const analysis = await explain(symbol, event);
  if (analysis)
    await prisma.radarSignal.update({ where: { id }, data: { analysis } });
  const subscribers = await prisma.radarSubscription.findMany({
    where: {
      user: {
        email: {
          in: (process.env.ALLOWED_EMAILS ?? "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          mode: "insensitive",
        },
      },
    },
  });
  const text = [
    `Radar · ${symbol} · ${event.direction > 0 ? "Hausse" : "Baisse"} · ${event.minutes} min`,
    event.patterns.join(" + "),
    `${event.price.toFixed(2)} USD · volume ×${event.volume.toFixed(1)} · score ${event.score}/100`,
    `Bougie terminée à ${new Date(event.end).toISOString().slice(11, 16)} UTC · Simulation`,
    event.news[0]?.headline,
    analysis,
  ]
    .filter(Boolean)
    .join("\n")
    .replaceAll("@", "＠");
  await Promise.all(
    subscribers.map(async (sub) => {
      const result = await dispatchToUser(sub.userId, sub, text, "radar");
      if (Object.values(result).some((r) => !r.ok))
        console.warn("[radar] notification non livrée");
    }),
  );
}

export async function scan(symbol: string) {
  const [bars, { news, newsObservedAt }] = await Promise.all([
    prices(symbol),
    headlines(symbol).then((news) => {
      const newsObservedAt = Date.now();
      rememberHeadlines(symbol, news, newsObservedAt);
      return { news, newsObservedAt };
    }),
  ]);
  const lookup = new Map(bars.map((b) => [b.t, b]));
  const frames = [5, 15, 60, 390].map((m) => evaluate(bars, m, lookup));
  const updated = new Date();
  const payload = {
    strategyVersion,
    frames: frames.map(({ minutes, last, stats, candles }) => ({
      minutes,
      last,
      stats,
      candles,
    })),
    news: news ?? [],
    newsOk: news !== null,
    newsObservedAt,
  };
  await prisma.radarScan.upsert({
    where: { symbol },
    create: { symbol, updated, payload },
    update: { updated, payload },
  });
  const unresolved = await prisma.radarSignal.findMany({
    where: {
      symbol,
      result: null,
      detected: { gte: new Date(Date.now() - 7 * 86400000) },
    },
  });
  for (const row of unresolved) {
    const event = row.payload as EventData;
    // Unversioned signals predate v1 but used the same execution rule.
    if (
      event.strategyVersion !== undefined &&
      event.strategyVersion !== "v1" &&
      !currentStrategy(event)
    )
      continue;
    // Live observations can only enter after the actual detection time.
    const result = outcome(
      lookup,
      Math.ceil(row.detected.getTime() / step) * step,
      event.direction,
    );
    if (result !== null)
      await prisma.radarSignal.update({
        where: { id: row.id },
        data: { result },
      });
  }
  const now = Date.now();
  const best = selectSignals(
    frames.map((f) => ({
      minutes: f.minutes,
      signals: f.last ? [f.last] : [],
    })),
  ).find((s) => s.end <= now && now - s.end < step);
  if (best)
    await record(
      symbol,
      {
        ...best,
        news: (news ?? []).filter(
          (a) => a.time <= best.end && best.end - a.time <= 6 * 3600000,
        ).map(({ headline, time, source, url }) => ({ headline, time, source, url })),
      },
      (spy) => radarContext(best, frames, lookup, spy),
    );
}

const state = globalThis as typeof globalThis & {
  radarTimer?: ReturnType<typeof setTimeout>;
};
/**
 * Actif par défaut en production seulement : en dev il tirerait Yahoo pour
 * 20 titres dès le démarrage et écrirait dans la base locale (bruit pour les
 * vérifications E2E). `RADAR_ENABLED=1` l'active en dev, `RADAR_DISABLED=1`
 * le coupe partout.
 */
export function radarEnabled(env = process.env) {
  if (env.RADAR_DISABLED === "1") return false;
  return env.NODE_ENV === "production" || env.RADAR_ENABLED === "1";
}

export function startRadar() {
  if (state.radarTimer || !radarEnabled()) return;
  async function cycle() {
    try {
      const now = Date.now();
      const m = minute(now);
      const during =
        ![0, 6].includes(new Date(now).getUTCDay()) && m >= 575 && m <= 985;
      const recent = await prisma.radarScan.findMany({
        where: {
          payload: { path: ["strategyVersion"], equals: strategyVersion },
        },
        select: { symbol: true, updated: true },
      });
      const due = symbols.filter((s) => {
        const prior = recent.find((r) => r.symbol === s);
        return (
          !prior ||
          now - prior.updated.getTime() >= (during ? 240000 : 6 * 3600000)
        );
      });
      for (let i = 0; i < due.length; i += 3) {
        await Promise.all(
          due
            .slice(i, i + 3)
            .map((s) => scan(s).catch(() => console.warn("[radar] échec", s))),
        );
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      const summary = await resolvePendingOutcomes(Date.now(), {
        source: ["RADAR", "OPPORTUNITY"],
        horizons: ["15m", "1h"],
      });
      if (summary.errors.length)
        console.warn(
          "[radar] erreurs de résolution labo",
          summary.errors.length,
        );
    } catch {
      console.warn("[radar] cycle interrompu");
    } finally {
      state.radarTimer = setTimeout(
        cycle,
        step - (Date.now() % step) + detectionDelayMs,
      );
    }
  }
  state.radarTimer = setTimeout(cycle, 10000);
}
