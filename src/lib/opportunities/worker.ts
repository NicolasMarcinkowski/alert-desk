import { prisma } from "@/lib/db/client";
import { sseHub } from "@/lib/engine/sse-hub";
import { getBars } from "@/lib/marketdata/bar-cache";
import { nyDay } from "@/lib/marketdata/ny-time";
import type { Quote, SymbolRef } from "@/lib/marketdata/types";
import { registerSignal } from "@/lib/outcomes/repository";
import { DEFAULT_COST_BPS } from "@/lib/outcomes/types";
import { symbols } from "@/lib/radar/patterns";
import { aiSettings, eligibility, type AdviceState, type AiSettings } from "./advice";
import { analysisBody, MODEL, parseReview, prepareReview, requestReview, type Review } from "./analysis";
import { adviceMessage, breakoutMessage } from "./delivery";
import { newsSnapshot } from "./news";
import {
  CHECK_DELAY, CHECK_GRACE, checkLevel, Detector, type Detection, usable, VERSION,
} from "./detector";
import { breakoutSubscribers, sendAdvice, sendBreakout } from "./notify";

interface Asked {
  state: Extract<AdviceState, "DONE" | "TIMEOUT" | "ERROR" | "LIMIT_DAY" | "LIMIT_MONTH">;
  review: Review | null;
  answeredAt: number | null;
  /** Instant d'une réponse arrivée après le délai, null s'il n'y en a pas */
  late: Promise<number | null>;
}

const root = globalThis as typeof globalThis & {
  __opportunityDetector?: Detector;
  __opportunityAsked?: Map<string, Promise<Asked>>;
};
const detector = root.__opportunityDetector ??= new Detector();
// Demandes d'avis en cours, par contenu : deux fiches nées de la même transaction partagent un seul appel.
const asking = root.__opportunityAsked ??= new Map<string, Promise<Asked>>();
const universe = new Set(symbols);
export function enabled() {
  return process.env.OPPORTUNITIES_ENABLED === "1" ||
    (process.env.NODE_ENV === "production" && process.env.OPPORTUNITIES_ENABLED !== "0");
}

export function coverage(now: number) {
  return symbols.filter((symbol) => {
    const last = detector.latest(symbol);
    return last && usable(last, now);
  });
}

// Pas de connexion, de priming REST ou de polling supplémentaires pour les
// symboles de recherche. Les abonnements personnels ont toujours priorité.
export function extraSlots(refs: SymbolRef[], capacity: number): SymbolRef[] {
  if (!enabled()) return [];
  const existing = new Set(refs.map((ref) => ref.symbol));
  return symbols.filter((s) => !existing.has(s))
    .slice(0, Math.max(0, capacity - refs.length))
    .map((symbol) => ({ kind: "STK", symbol }));
}

function refresh(owner: string | null) {
  for (const id of owner ? [owner] : sseHub.connectedUserIds()) {
    sseHub.sendToUser(id, "opportunity", {});
  }
}

export function observeTrade(q: Quote) {
  if (!enabled() || !universe.has(q.symbol)) return;
  const detection = detector.observe(q, Date.now());
  if (detection) {
    const id = `orb:${VERSION}:${nyDay(q.ts)}:${q.symbol}`;
    void record(id, detection, null).catch(() => console.warn("[opportunités] écriture impossible"));
  }
}

// Calcul synchrone avant les écritures de l'alerte, envoi seulement après
// son tir atomique. On se limite aux alertes manuelles sur les 20 titres.
export function personalSnapshot(q: Quote, direction: 1 | -1, level: number) {
  const now = Date.now();
  const last = detector.latest(q.symbol);
  if (!enabled() || !usable(q, now) || last?.ts !== q.ts || last.last !== q.last) return null;
  return detector.snapshot(q, now, direction, level);
}

export async function recordPersonal(userId: string, eventId: string, d: Detection) {
  const user = await prisma.user.findUnique({
    where: { id: userId }, select: { opportunityAlerts: true, email: true },
  });
  if (user?.opportunityAlerts && user.email && allowed().includes(user.email.toLowerCase())) {
    await record(`price:${eventId}`, d, userId);
  }
}

function allowed() {
  return (process.env.ALLOWED_EMAILS ?? "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
}

async function record(id: string, d: Detection, owner: string | null) {
  const pending = aiSettings(process.env).mode !== "local";
  const inserted = await prisma.$transaction(async (tx) => {
    const { count } = await tx.opportunity.createMany({
      skipDuplicates: true,
      data: [{
        id, userId: owner, symbol: d.symbol, direction: d.direction, strategyVersion: VERSION,
        price: d.price.toFixed(6), level: d.level.toFixed(6),
        tickAt: new Date(d.tickAt), detectedAt: new Date(d.detectedAt),
        context: d.context, filterPassed: d.filterPassed, analysisState: pending ? "PENDING" : "OFF",
      }],
    });
    if (count && owner === null) {
      await registerSignal({
        source: "OPPORTUNITY", signalId: id, symbol: d.symbol,
        strategyKey: "cassure_ouverture_30m", strategyVersion: VERSION,
        detectedAt: d.detectedAt, direction: d.direction,
        entry: { kind: "next_open" }, costBps: DEFAULT_COST_BPS,
        context: { ...d.context, filterPassed: d.filterPassed, tickAt: d.tickAt },
      }, getBars("SPY"), { tx, horizons: ["15m", "1h"] });
    }
    return count;
  });
  if (!inserted) return;
  refresh(owner);
  // Le contrôle à +1 min, donc la notification, est armé AVANT toute demande d'avis et n'en dépend pas.
  scheduleCheck(id, d, owner);
  await analyze(id, d, owner);
}

class DayLimit extends Error {}

// Une réservation par appel, témoin compris, dans les plafonds du JOUR et du MOIS (UTC),
// communs à tous les titres et utilisateurs. Atomique : deux déclenchements au même
// instant ne dépassent jamais, et une tentative qui échoue reste comptée.
async function reserve(settings: AiSettings): Promise<"ok" | "LIMIT_DAY" | "LIMIT_MONTH"> {
  if (settings.monthlyMax <= 0) return "LIMIT_MONTH";
  if (settings.dailyMax <= 0) return "LIMIT_DAY";
  const iso = new Date(Date.now()).toISOString();
  const month = iso.slice(0, 7);
  const day = iso.slice(0, 10);
  try {
    return await prisma.$transaction(async (tx) => {
      const monthly = await tx.$executeRaw`
        INSERT INTO app.opportunity_budget (month, calls) VALUES (${month}, 1)
        ON CONFLICT (month) DO UPDATE SET calls = opportunity_budget.calls + 1
        WHERE opportunity_budget.calls < ${settings.monthlyMax}`;
      if (!monthly) return "LIMIT_MONTH" as const;
      const daily = await tx.$executeRaw`
        INSERT INTO app.opportunity_budget (month, calls) VALUES (${day}, 1)
        ON CONFLICT (month) DO UPDATE SET calls = opportunity_budget.calls + 1
        WHERE opportunity_budget.calls < ${settings.dailyMax}`;
      // Plafond du jour atteint : l'unité du mois est rendue avec la transaction
      if (!daily) throw new DayLimit();
      return "ok" as const;
    });
  } catch (e) {
    if (e instanceof DayLimit) return "LIMIT_DAY";
    throw e;
  }
}

// Un avis : réservation, appel, attente BORNÉE. Passé le délai la fiche reste sans avis ;
// si le fournisseur répond quand même plus tard, seul l'instant de ce retard est rendu.
function ask(body: string, key: string, settings: AiSettings): Promise<Asked> {
  const known = asking.get(body);
  if (known) return known;
  const none = Promise.resolve(null);
  const promise = (async (): Promise<Asked> => {
    const reserved = await reserve(settings);
    if (reserved !== "ok") return { state: reserved, review: null, answeredAt: null, late: none };
    const call = requestReview(body, key, settings.timeoutMs).then(
      (review) => ({ review, at: Date.now(), timedOut: false }),
      (e: unknown) => ({ review: null, at: Date.now(), timedOut: (e as { name?: string })?.name === "TimeoutError" })
    );
    const bound = new Promise<"bound">((resolve) => setTimeout(() => resolve("bound"), settings.timeoutMs));
    const first = await Promise.race([call, bound]);
    if (first === "bound") {
      return { state: "TIMEOUT", review: null, answeredAt: null, late: call.then((c) => (c.review ? c.at : null)) };
    }
    if (first.review) return { state: "DONE", review: first.review, answeredAt: first.at, late: none };
    return { state: first.timedOut ? "TIMEOUT" : "ERROR", review: null, answeredAt: null, late: none };
  })();
  asking.set(body, promise);
  const forget = setTimeout(() => asking.delete(body), 60_000);
  if (typeof forget === "object") forget.unref();
  return promise;
}

// Photo des actualités (toujours, sans modèle), puis avis du modèle si le mode
// choisi et l'événement le permettent. Rien ici n'est attendu par l'alerte.
async function analyze(id: string, d: Detection, owner: string | null) {
  const settings = aiSettings(process.env);
  const key = process.env.OPPORTUNITIES_RUNNER_TOKEN;
  const scan = await prisma.radarScan.findUnique({ where: { symbol: d.symbol } }).catch(() => null);
  const snapshot = newsSnapshot(scan, d.detectedAt);
  const prepared = prepareReview(d, snapshot.news);
  const decision = eligibility({
    mode: settings.mode, owner, filterPassed: d.filterPassed,
    sinceDetectionMs: Date.now() - d.detectedAt, newsCount: prepared.count,
  });
  const base = {
    ...snapshot, mode: settings.mode, model: settings.mode === "local" ? null : MODEL, newsUsed: 0,
  };
  if (!decision.ask || !key || !prepared.body) {
    const analysisState: AdviceState = decision.ask ? "ERROR" : decision.state;
    await prisma.opportunity.update({ where: { id }, data: { analysisState, analysis: base, analyzedAt: null } });
    refresh(owner);
    return;
  }

  const requestedAt = Date.now();
  // Même consigne et mêmes chiffres dans deux requêtes indépendantes.
  // L'avis principal n'attend jamais la réponse du témoin.
  const primary = ask(prepared.body, key, settings);
  const blind = decision.control ? analysisBody(d, []) : null;
  const control = blind ? ask(blind, key, settings) : null;
  const asked = await primary;
  const analysis = {
    ...base, ...asked.review,
    newsUsed: asked.review ? prepared.count : 0,
    requestedAt: new Date(requestedAt).toISOString(),
    ...(asked.answeredAt === null ? {} : { answerMs: asked.answeredAt - d.detectedAt }),
  };
  await prisma.opportunity.update({
    where: { id },
    data: {
      analysisState: asked.state, analysis,
      analyzedAt: asked.answeredAt === null ? null : new Date(asked.answeredAt),
    },
  });
  refresh(owner);

  // Réponse arrivée après le délai : on note le retard, et rien d'autre ne change —
  // ni l'état de la fiche, ni son avis, ni la notification, ni la mesure.
  void asked.late.then(async (at) => {
    if (at === null) return;
    await prisma.opportunity.updateMany({
      where: { id, analysisState: "TIMEOUT" },
      data: { analysis: { ...analysis, lateMs: at - d.detectedAt } },
    });
    refresh(owner);
  }).catch(() => console.warn("[opportunités] retard d'avis non noté"));

  if (asked.review && control) {
    const witness = await control;
    if (witness.review && witness.answeredAt !== null) {
      await prisma.opportunity.update({
        where: { id },
        data: { analysis: { ...analysis, withoutNews: witness.review, controlAt: new Date(witness.answeredAt).toISOString() } },
      });
      refresh(owner);
    }
  }
}

function scheduleCheck(id: string, d: Detection, owner: string | null) {
  const deadline = d.detectedAt + CHECK_DELAY;
  async function check() {
    const now = Date.now();
    const result = checkLevel(d, detector.latest(d.symbol), now);
    if (!result && now < deadline + CHECK_GRACE) {
      setTimeout(run, 500);
      return;
    }
    const updated = await prisma.opportunity.updateMany({
      where: { id, checkedAt: null },
      data: {
        checkedAt: new Date(result?.at ?? now), held: result?.held ?? null,
        checkedPrice: result?.price.toFixed(6) ?? null,
      },
    });
    if (!updated.count) return;
    refresh(owner);
    // L'alerte personnelle a déjà ses propres canaux et part sans attendre l'IA.
    if (!owner && result?.held && d.filterPassed) await notify(id, d, now);
  }
  const run = () => void check().catch(() => console.warn("[opportunités] contrôle indisponible"));
  setTimeout(run, Math.max(0, deadline - Date.now()));
}

// Telegram et Discord, chacun selon sa case : l'envoi ne dépend ni de l'IA ni du Radar.
async function notify(id: string, d: Detection, confirmedAt: number) {
  const subscribers = await breakoutSubscribers(allowed());
  const result = checkLevel(d, detector.latest(d.symbol), Date.now());
  if (!result?.held) return;
  await sendBreakout(id, subscribers, breakoutMessage(d, result), confirmedAt);
  // Second message, seulement pour qui l'a demandé à part, et seulement si un avis est arrivé à temps
  const row = await prisma.opportunity.findUnique({ where: { id }, select: { analysisState: true, analysis: true } });
  const review = row?.analysisState === "DONE" ? parseReview(row.analysis) : null;
  if (review) await sendAdvice(id, subscribers, adviceMessage(d, review), confirmedAt);
}
