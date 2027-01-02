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
import { notice } from "@/lib/notify/follow";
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
import { radarMessage, radarCard } from "./message";
import { quoteIdea } from "@/lib/options/contract-quote";
import { stairAudience } from "@/lib/stairs/worker";

async function record(
  symbol: string,
  event: EventData,
  labels: (spy: Map<number, Bar>) => Record<string, unknown>,
  /** Niveau du titre qui invalide l'idée : extrême de la bougie du signal, du côté opposé */
  invalid: number | null,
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
  // Résumé facultatif : son échec (budget en base, réseau) ne doit jamais empêcher la
  // notification d'un signal déjà enregistré — l'identifiant bloquerait toute reprise.
  try {
    const analysis = await explain(symbol, event);
    if (analysis)
      await prisma.radarSignal.update({ where: { id }, data: { analysis } });
  } catch {
    console.warn("[radar] résumé indisponible", id);
  }
  // Titre dont l'escalier parle en ce moment : c'est lui qui en parle sur Discord à ses
  // abonnés. Pour eux le radar se tait sur ce canal et ce titre, et continue
  // de détecter et de mesurer.
  const served = await stairAudience(symbol, Date.now()).catch(() => new Set<string>());
  const subscribers = (await prisma.radarSubscription.findMany({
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
  }))
    .map((sub) => (served.has(sub.userId) ? { ...sub, discord: false } : sub))
    .filter((sub) => sub.telegram || sub.discord);
  // Message court, au format d'un appel d'option. Tout le texte vient de
  // l'app (ni titre de presse ni réponse de modèle) : rien à neutraliser.
  const input = {
    symbol,
    direction: event.direction,
    patterns: event.patterns,
    minutes: event.minutes,
    price: event.price,
    volume: event.volume,
    invalid,
    contract: subscribers.length > 0 ? await quoteIdea(symbol, event.direction, Date.now()) : null,
  };
  const text = radarMessage(input);
  const card = radarCard(input, detected);
  const contract = input.contract;
  let follow = contract?.occ && subscribers.some(s=>s.discord);
  if (follow && contract?.occ) {
    try {
      await prisma.radarWatch.create({data:{
        signalId:id, symbol, contract:contract.occ, expiry:contract.expiry, right:contract.right,
        strike:contract.strike.toFixed(6),ask:contract.ask.toFixed(6),invalid:invalid?.toFixed(6),started:detected,
      }});
      card.title = "🔵 OPEN · " + card.title;
      card.footer.text += " · Suivi simulé 1 h";
    } catch {
      follow = false;
      console.warn("[radar] suivi non enregistré",id);
    }
  }
  await Promise.all(
    subscribers.map(async (sub) => {
      const tracked = follow && sub.discord;
      const [result] = await Promise.all([
        dispatchToUser(sub.userId, {...sub,discord:tracked?false:sub.discord}, text, "radar", card),
        tracked ? notice(sub.userId,"radar:"+id,"OPEN",card) : undefined,
      ]);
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
  // Bougie terminée depuis moins de DEUX pas : un cycle en retard (budget Yahoo chargé, 20 titres)
  // enregistre encore le signal, avec son heure de détection réelle, au lieu de le perdre sans
  // trace. Chaque candidat est tenté dans l'ordre : l'identifiant titre-fin de bougie écarte celui
  // déjà enregistré au cycle précédent sans masquer le nouveau. Tous les signaux de la fenêtre sont
  // candidats, pas seulement celui de la dernière bougie : un scan en retard ne saute plus celle d'avant.
  const candidates = selectSignals(
    frames.map((f) => ({
      minutes: f.minutes,
      signals: f.signals,
    })),
  ).filter((s) => s.end <= now && now - s.end < 2 * step);
  for (const best of candidates) {
    const signalCandle = frames
      .find((f) => f.minutes === best.minutes)
      ?.candles.find((c) => c.end === best.end);
    // Un candidat en échec n'emporte pas les suivants du même scan
    try {
      await record(
        symbol,
        {
          ...best,
          news: (news ?? []).filter(
            (a) => a.time <= best.end && best.end - a.time <= 6 * 3600000,
          ).map(({ headline, time, source, url }) => ({ headline, time, source, url })),
        },
        (spy) => radarContext(best, frames, lookup, spy),
        signalCandle ? (best.direction > 0 ? signalCandle.l : signalCandle.h) : null,
      );
    } catch {
      console.warn("[radar] signal non traité", symbol, best.end);
    }
  }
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
      // En séance, un titre est dû s'il n'a pas encore été scanné depuis le début de ce pas de
      // 5 min : un scan fini tard dans le cycle précédent (plus de 60 s après son début) ne le
      // fait plus sauter au cycle suivant, ce qui perdait une bougie sans trace.
      const stepStart = now - (now % step);
      const due = symbols.filter((s) => {
        const prior = recent.find((r) => r.symbol === s);
        if (!prior) return true;
        const at = prior.updated.getTime();
        return during ? at < stepStart : now - at >= 6 * 3600000;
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
