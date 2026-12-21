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

async function record(symbol: string, event: EventData) {
  const id = [symbol, event.end].join("-");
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
      radarInput(id, symbol, event, detected.getTime()),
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
      const result = await dispatchToUser(sub.userId, sub, text);
      if (Object.values(result).some((r) => !r.ok))
        console.warn("[radar] notification non livrée");
    }),
  );
}

export async function scan(symbol: string) {
  const [bars, news] = await Promise.all([prices(symbol), headlines(symbol)]);
  const lookup = new Map(bars.map((b) => [b.t, b]));
  const frames = [5, 15, 60, 390].map((m) => evaluate(bars, m, lookup));
  const updated = new Date();
  const payload = {
    strategyVersion,
    frames,
    news: news ?? [],
    newsOk: news !== null,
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
    if (event.strategyVersion !== undefined && !currentStrategy(event))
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
  // At most one notification per symbol and candle close, preferring higher scores.
  const best = frames
    .filter(
      (f) =>
        f.minutes < 390 &&
        f.last &&
        f.last.score >= 80 &&
        Date.now() - f.last.end < step &&
        minute(f.last.end) < 900,
    )
    .sort((a, b) => b.last!.score - a.last!.score || b.minutes - a.minutes)[0];
  if (best?.last)
    await record(symbol, {
      ...best.last,
      minutes: best.minutes,
      news: (news ?? []).filter(
        (a) =>
          a.time <= best.last!.end && best.last!.end - a.time <= 6 * 3600000,
      ),
    });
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
        source: "RADAR",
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
      state.radarTimer = setTimeout(cycle, step - (Date.now() % step) + 15000);
    }
  }
  state.radarTimer = setTimeout(cycle, 10000);
}
