import { prisma } from "@/lib/db/client";
import { sseHub } from "@/lib/engine/sse-hub";
import { getBars } from "@/lib/marketdata/bar-cache";
import { nyDay } from "@/lib/marketdata/ny-time";
import type { Quote, SymbolRef } from "@/lib/marketdata/types";
import { dispatchToUser } from "@/lib/notify/dispatch";
import { registerSignal } from "@/lib/outcomes/repository";
import { DEFAULT_COST_BPS } from "@/lib/outcomes/types";
import { symbols } from "@/lib/radar/patterns";
import { analysisBody, knownNews, MAX_CALLS, MODEL, requestReview } from "./analysis";
import {
  CHECK_DELAY, CHECK_GRACE, checkLevel, Detector, type Detection, usable, VERSION,
} from "./detector";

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
  if (key) await analyze(id, d, owner, key);
}

async function analyze(id: string, d: Detection, owner: string | null, key: string) {
  let analysisState = "ERROR";
  let analysis;
  try {
    const scan = await prisma.radarScan.findUnique({ where: { symbol: d.symbol } });
    const news = knownNews(scan, d.detectedAt);
    const body = analysisBody(d, news);
    if (body && Date.now() - d.detectedAt < 10_000) {
      // Quota atomique UTC commun à tous les titres et utilisateurs. Un
      // échec consomme sa réservation. Ni outil payant ni nouvelle tentative.
      const month = new Date().toISOString().slice(0, 7);
      const reserved = await prisma.$executeRaw`
        INSERT INTO app.opportunity_budget (month, calls) VALUES (${month}, 1)
        ON CONFLICT (month) DO UPDATE SET calls = opportunity_budget.calls + 1
        WHERE opportunity_budget.calls < ${MAX_CALLS}`;
      if (!reserved) analysisState = "LIMIT";
      else {
        const review = await requestReview(body, key);
        if (review) {
          analysis = { ...review, model: MODEL, news, observedAt: scan?.updated.toISOString() ?? null };
          analysisState = "DONE";
        }
      }
    }
  } catch {
    console.warn("[opportunités] analyse indisponible");
  }
  await prisma.opportunity.update({
    where: { id }, data: { analysisState, analysis, analyzedAt: new Date() },
  });
  refresh(owner);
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
    if (!owner && result?.held && d.filterPassed) await notify(d);
  }
  const run = () => void check().catch(() => console.warn("[opportunités] contrôle indisponible"));
  setTimeout(run, Math.max(0, deadline - Date.now()));
}

async function notify(d: Detection) {
  const subscribers = await prisma.user.findMany({
    where: { opportunityTelegram: true, email: { in: allowed(), mode: "insensitive" } },
    select: { id: true },
  });
  const result = checkLevel(d, detector.latest(d.symbol), Date.now());
  if (!result?.held) return;
  const text = [
    `À l’essai · ${d.symbol} · cassure ${d.direction > 0 ? "haussière" : "baissière"}`,
    `Niveau encore franchi à +1 min · ${result.price.toFixed(2)} USD · FIGÉ à ${new Date(result.at).toISOString().slice(11, 19)} UTC`,
    "Filtre local favorable · Simulation sur le sous-jacent · Voir Opportunités",
  ].join("\n");
  await Promise.all(subscribers.map(async ({ id }) => {
    const result = await dispatchToUser(id, { telegram: true, discord: false }, text);
    if (!result.telegram?.ok) console.warn("[opportunités] Telegram indisponible");
  }));
}
