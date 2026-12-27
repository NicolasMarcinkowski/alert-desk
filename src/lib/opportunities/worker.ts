import { prisma } from "@/lib/db/client";
import { sseHub } from "@/lib/engine/sse-hub";
import { getBars } from "@/lib/marketdata/bar-cache";
import { nyDay } from "@/lib/marketdata/ny-time";
import type { Quote, SymbolRef } from "@/lib/marketdata/types";
import { registerSignal } from "@/lib/outcomes/repository";
import { DEFAULT_COST_BPS } from "@/lib/outcomes/types";
import { symbols } from "@/lib/radar/patterns";
import { analysisBody, MAX_CALLS, MODEL, prepareReview, requestReview } from "./analysis";
import { breakoutMessage } from "./delivery";
import { newsSnapshot } from "./news";
import {
  CHECK_DELAY, CHECK_GRACE, checkLevel, Detector, type Detection, usable, VERSION,
} from "./detector";
import { breakoutSubscribers, sendBreakout } from "./notify";

const root = globalThis as typeof globalThis & { __opportunityDetector?: Detector };
const detector = root.__opportunityDetector ??= new Detector();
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
  const key = process.env.OPPORTUNITIES_OPENAI_KEY;
  const inserted = await prisma.$transaction(async (tx) => {
    const { count } = await tx.opportunity.createMany({
      skipDuplicates: true,
      data: [{
        id, userId: owner, symbol: d.symbol, direction: d.direction, strategyVersion: VERSION,
        price: d.price.toFixed(6), level: d.level.toFixed(6),
        tickAt: new Date(d.tickAt), detectedAt: new Date(d.detectedAt),
        context: d.context, filterPassed: d.filterPassed, analysisState: key ? "PENDING" : "OFF",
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
  scheduleCheck(id, d, owner);
  await analyze(id, d, owner, key);
}

// Une réservation par appel, témoin compris. Aucun dépassement si deux
// symboles déclenchent au même instant ou si le fournisseur échoue.
async function reserve() {
  const month = new Date().toISOString().slice(0, 7);
  const count = await prisma.$executeRaw`
    INSERT INTO app.opportunity_budget (month, calls) VALUES (${month}, 1)
    ON CONFLICT (month) DO UPDATE SET calls = opportunity_budget.calls + 1
    WHERE opportunity_budget.calls < ${MAX_CALLS}`;
  return count > 0;
}

async function analyze(id: string, d: Detection, owner: string | null, key?: string) {
  const scan = await prisma.radarScan.findUnique({ where: { symbol: d.symbol } }).catch(() => null);
  const snapshot = newsSnapshot(scan, d.detectedAt);
  let analysisState = key ? "ERROR" : "OFF";
  let review = null;
  let control = null;
  let newsUsed = 0;
  if (key && Date.now() - d.detectedAt < 10_000) {
    const { body, count } = prepareReview(d, snapshot.news);
    if (body && await reserve()) {
      // Même consigne et mêmes chiffres dans deux requêtes indépendantes.
      // L'avis principal n'attend jamais la réponse du témoin.
      const primary = requestReview(body, key).catch(() => null);
      if (count && owner === null && d.filterPassed &&
          process.env.OPPORTUNITIES_NEWS_COMPARISON === "1") {
        const blind = analysisBody(d, []);
        if (blind) control = reserve().then((ok) => ok ? requestReview(blind, key) : null).catch(() => null);
      }
      review = await primary;
      if (review) {
        newsUsed = count;
        analysisState = "DONE";
      }
    } else if (body) analysisState = "LIMIT";
  }
  const analysis = { ...snapshot, ...review, model: key ? MODEL : null, newsUsed };
  await prisma.opportunity.update({
    where: { id }, data: { analysisState, analysis, analyzedAt: review ? new Date() : null },
  });
  refresh(owner);

  if (review && control) {
    const withoutNews = await control;
    if (withoutNews) {
      await prisma.opportunity.update({
        where: { id },
        data: { analysis: { ...analysis, withoutNews, controlAt: new Date().toISOString() } },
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
}
