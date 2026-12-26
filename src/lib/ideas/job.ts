/**
 * Idées IA — passage quotidien. Avant l'ouverture américaine : photo des vingt
 * titres, appel du modèle, contrôle de chaque proposition, puis pour chaque
 * idée retenue une alerte d'entrée par utilisateur inscrit et l'inscription
 * dans la mesure commune des issues (source IDEAS).
 *
 * Deux auteurs possibles, chacun son passage du jour (`providers.ts`). Le
 * modèle est appelé soit par l'app (mode API, clé `ANTHROPIC_API_KEY`, lancé
 * par le moteur), soit hors de l'app par le lanceur `infra/ai-runner`, qui
 * prend la consigne par la route admin et y rapporte la réponse. Le reste du
 * passage est identique dans les deux cas.
 *
 * Une ligne `idea_runs` par jour de bourse et par auteur : sa clé primaire
 * garantit un seul passage abouti, et la table garde la trace de ce que le
 * modèle a proposé, de ce que l'app a écarté et de ce que l'appel a consommé.
 */

import { prisma } from "@/lib/db/client";
import { Prisma } from "@/generated/prisma";
import { completedBars } from "@/lib/marketdata/bar-series";
import { fetchDailyBars, type Bar } from "@/lib/marketdata/bars";
import { getNextEarnings } from "@/lib/marketdata/earnings";
import {
  nyDay,
  nyMinute,
  nyWeekday,
  SESSION_OPEN_MINUTE,
} from "@/lib/marketdata/ny-time";
import { classifyRegime } from "@/lib/marketdata/regime";
import { ivRankFor } from "@/lib/options/snapshot";
import { registerSignals } from "@/lib/outcomes/repository";
import { DEFAULT_COST_BPS } from "@/lib/outcomes/types";
import { RULES_UNIVERSE } from "@/lib/rules/all";
import { ideasModel, proposeIdeas, type ProposeIdeas } from "./model";
import { ideaNote } from "./note";
import { PROMPT_VERSION, SYSTEM_PROMPT, userMessage } from "./prompt";
import { PROVIDER_LABELS, strategyKey, type IdeaProvider } from "./providers";
import {
  snapshotTable,
  symbolSnapshot,
  type OptionsContext,
  type SymbolSnapshot,
} from "./snapshot";
import { validateIdeas } from "./validate";

/** 7 h 30 à New York : les clôtures de la veille sont complètes, le brief part à 8 h 45. */
export const IDEAS_MINUTE = 450;
/** Passages par mois et par auteur. */
export const MAX_RUNS_PER_MONTH = 40;
/** En dessous, la photo est trop partielle pour être confiée au modèle. */
const MIN_SYMBOLS = 10;
/** La photo du matin est gardée ce temps : consigne et contrôle lisent les mêmes chiffres. */
const SNAPSHOT_TTL_MS = 45 * 60_000;
/** Une photo d'options plus vieille n'est plus montrée au modèle (jours calendaires). */
const OPTIONS_MAX_AGE_DAYS = 5;

export interface IdeasRunResult {
  status: "skipped" | "dry-run" | "done" | "refused" | "error";
  detail?: string;
  proposed?: number;
  kept?: number;
  rejected?: { symbol: string; reason: string }[];
  prompt?: { system: string; user: string };
}

const REGIMES: Record<string, string> = {
  BULL_LOW_VOL: "hausse, volatilité basse",
  BULL_HIGH_VOL: "hausse, volatilité haute",
  BEAR_LOW_VOL: "baisse, volatilité basse",
  BEAR_HIGH_VOL: "baisse, volatilité haute",
};

interface MarketSnapshot {
  snapshots: Map<string, SymbolSnapshot>;
  spy: Bar[] | null;
}

const globalRef = globalThis as unknown as {
  __alertDeskIdeas?: { running: boolean; checkedDay: string };
  __alertDeskIdeasSnapshot?: { day: string; at: number; data: MarketSnapshot };
};

/** Mesures d'options de la dernière photo nocturne, par titre (lecture de la base seulement). */
async function optionsContext(symbols: string[], now: number): Promise<Map<string, OptionsContext>> {
  const since = new Date(now - OPTIONS_MAX_AGE_DAYS * 86_400_000).toISOString().slice(0, 10);
  const rows = await prisma.optionsSnapshot.findMany({
    where: { symbol: { in: symbols }, dataDate: { gte: since } },
    orderBy: { dataDate: "desc" },
    select: { symbol: true, atmIv: true, putCallOi: true },
  });
  const out = new Map<string, OptionsContext>();
  for (const row of rows) {
    if (out.has(row.symbol)) continue; // la plus récente d'abord
    out.set(row.symbol, {
      atmIv: row.atmIv === null ? null : Number(row.atmIv),
      ivRank: (await ivRankFor(row.symbol))?.rank ?? null,
      putCallOi: row.putCallOi === null ? null : Number(row.putCallOi),
    });
  }
  return out;
}

async function marketSnapshot(now: number): Promise<MarketSnapshot> {
  const today = nyDay(now);
  const cached = globalRef.__alertDeskIdeasSnapshot;
  if (cached && cached.day === today && now - cached.at < SNAPSHOT_TTL_MS && now >= cached.at) {
    return cached.data;
  }
  const options = await optionsContext(RULES_UNIVERSE.map((u) => u.symbol), now);
  const snapshots = new Map<string, SymbolSnapshot>();
  let spy: Bar[] | null = null;
  for (const { symbol, etf } of RULES_UNIVERSE) {
    const fetched = await fetchDailyBars(symbol);
    if (!fetched) continue;
    const bars = completedBars(fetched, now);
    if (symbol === "SPY") spy = bars;
    const snap = symbolSnapshot(
      symbol,
      etf,
      bars,
      etf ? null : await getNextEarnings(symbol),
      options.get(symbol) ?? null
    );
    if (snap) snapshots.set(symbol, snap);
  }
  const data = { snapshots, spy };
  if (snapshots.size >= MIN_SYMBOLS) {
    globalRef.__alertDeskIdeasSnapshot = { day: today, at: now, data };
  }
  return data;
}

/** Créneau du passage : jours de semaine, de 7 h 30 à l'ouverture de New York. */
function inWindow(now: number): boolean {
  const minute = nyMinute(now);
  return nyWeekday(now) && minute >= IDEAS_MINUTE && minute < SESSION_OPEN_MINUTE;
}

/**
 * Un passage de cet auteur est-il à faire maintenant ? Lecture légère (base
 * seulement), pour le lanceur externe qui la consulte avant d'appeler un modèle.
 */
export async function ideasStatus(
  provider: IdeaProvider,
  now = Date.now()
): Promise<{ due: boolean; detail: string }> {
  if (!inWindow(now)) {
    return { due: false, detail: "hors créneau (jours de semaine, de 7 h 30 à 9 h 30 à New York)" };
  }
  if ((await prisma.user.count({ where: { aiIdeas: true } })) === 0) {
    return { due: false, detail: "aucun utilisateur n'a activé les idées IA" };
  }
  const run = await prisma.ideaRun.findUnique({
    where: { day_provider: { day: nyDay(now), provider } },
    select: { status: true },
  });
  if (run && run.status !== "ERROR") {
    return { due: false, detail: run.status === "PENDING" ? "passage en cours" : "passage déjà fait aujourd'hui" };
  }
  return { due: true, detail: run ? "passage en échec, à relancer" : "passage à faire" };
}

/**
 * `provider` : auteur des idées (Claude par défaut) ;
 * `propose` : appel du modèle — par défaut l'API Claude, sinon une réponse
 * rapportée par le lanceur externe ou une réponse factice ;
 * `force` : sans utilisateur inscrit et par-dessus un passage inachevé du jour
 * (mise en service, test) ;
 * `dryRun` : rend la consigne sans appeler le modèle ni rien écrire.
 */
export async function runIdeas(
  options: {
    now?: number;
    force?: boolean;
    dryRun?: boolean;
    provider?: IdeaProvider;
    propose?: ProposeIdeas;
    /** Modèle annoncé au début du passage (mode externe) */
    model?: string;
  } = {}
): Promise<IdeasRunResult> {
  const now = options.now ?? Date.now();
  const today = nyDay(now);
  const provider = options.provider ?? "claude";
  const propose = options.propose ?? proposeIdeas;

  if (!options.dryRun && !options.propose) {
    if (provider !== "claude") {
      return { status: "skipped", detail: "seul Claude est appelé par l'API ; Codex passe par le lanceur externe" };
    }
    if (!process.env.ANTHROPIC_API_KEY) {
      return { status: "skipped", detail: "clé ANTHROPIC_API_KEY absente" };
    }
  }
  const subscribers = await prisma.user.findMany({
    where: { aiIdeas: true },
    select: { id: true },
  });
  if (subscribers.length === 0 && !options.force && !options.dryRun) {
    return { status: "skipped", detail: "aucun utilisateur n'a activé les idées IA" };
  }

  const { snapshots, spy } = await marketSnapshot(now);
  if (snapshots.size < MIN_SYMBOLS) {
    return { status: "skipped", detail: `données de marché insuffisantes (${snapshots.size} titres)` };
  }
  // Chaque auteur ne voit que ses propres idées ouvertes : les choix de l'un
  // ne retirent pas de titres à l'autre.
  const open = await prisma.idea.findMany({
    where: { provider, validUntil: { gte: new Date(`${today}T00:00:00Z`) } },
    select: { symbol: true },
  });
  const openSymbols = new Set(open.map((i) => i.symbol));
  const regime = spy ? (REGIMES[classifyRegime(spy, now)] ?? null) : null;
  const prompt = {
    system: SYSTEM_PROMPT,
    user: userMessage({
      today,
      regime,
      openSymbols: [...openSymbols],
      table: snapshotTable([...snapshots.values()]),
    }),
  };
  if (options.dryRun) return { status: "dry-run", prompt };

  const month = today.slice(0, 7);
  const runsThisMonth = await prisma.ideaRun.count({
    where: { provider, day: { startsWith: month } },
  });
  if (runsThisMonth >= MAX_RUNS_PER_MONTH) {
    return { status: "skipped", detail: "plafond mensuel de passages atteint" };
  }
  // Un passage en échec se rejoue ; un passage abouti ne se rejoue jamais.
  // `force` écarte aussi un passage resté en cours ou décliné.
  const run = { day_provider: { day: today, provider } };
  await prisma.ideaRun.deleteMany({
    where: { day: today, provider, status: options.force ? { not: "DONE" } : "ERROR" },
  });
  try {
    await prisma.ideaRun.create({
      data: {
        day: today,
        provider,
        model: options.model ?? ideasModel(),
        promptVersion: PROMPT_VERSION,
      },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { status: "skipped", detail: "passage déjà fait aujourd'hui" };
    }
    throw e;
  }

  let result;
  try {
    result = await propose(prompt.system, prompt.user);
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    await prisma.ideaRun.update({
      where: run,
      data: { status: "ERROR", finishedAt: new Date(), error },
    });
    return { status: "error", detail: error };
  }
  if (result.kind === "refused") {
    await prisma.ideaRun.update({
      where: run,
      data: { status: "REFUSED", finishedAt: new Date(), model: result.model, error: result.detail },
    });
    return { status: "refused", detail: result.detail };
  }

  const { kept, rejected } = validateIdeas(result.ideas, { today, snapshots, openSymbols });
  const ideas = await prisma.$transaction(async (tx) => {
    const created = [];
    for (const idea of kept) {
      const row = await tx.idea.create({
        data: {
          runDay: today,
          provider,
          symbol: idea.symbol,
          direction: idea.direction,
          entryLevel: idea.entryLevel.toFixed(6),
          targetSpot: idea.targetSpot.toFixed(6),
          stopSpot: idea.stopSpot.toFixed(6),
          validUntil: new Date(`${idea.validUntil}T00:00:00Z`),
          thesis: idea.thesis,
          spotAtCreation: idea.spotAtCreation.toFixed(6),
        },
        select: { id: true },
      });
      created.push({ id: row.id, idea });
      for (const { id: userId } of subscribers) {
        await tx.alertRule.create({
          data: {
            userId,
            type: idea.direction === "CALL" ? "PRICE_ABOVE" : "PRICE_BELOW",
            symbol: idea.symbol,
            threshold: idea.entryLevel.toFixed(6),
            rearmMode: "MANUAL", // une entrée franchie = une notification
            notifyTelegram: true,
            notifyDiscord: true,
            // Fin de la dernière séance de validité (22:00 UTC, après la clôture US)
            expiresAt: new Date(`${idea.validUntil}T22:00:00Z`),
            params: {
              managedBy: "ideas",
              ideaId: row.id,
              note: ideaNote(idea, PROVIDER_LABELS[provider]),
            },
          },
        });
      }
    }
    await tx.ideaRun.update({
      where: run,
      data: {
        status: "DONE",
        finishedAt: new Date(),
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        summary: result.summary.slice(0, 600),
        proposed: result.ideas.length,
        rejected,
      },
    });
    return created;
  });

  // Mesure commune des issues : entrée au franchissement du niveau, dans la fenêtre de validité
  await registerSignals(
    ideas.map(({ id, idea }) => ({
      source: "IDEAS" as const,
      signalId: id,
      symbol: idea.symbol,
      strategyKey: strategyKey(provider),
      strategyVersion: PROMPT_VERSION,
      direction: idea.direction === "CALL" ? (1 as const) : (-1 as const),
      detectedAt: now,
      entry: { kind: "level_cross" as const, level: idea.entryLevel, windowDays: idea.validDays },
      costBps: DEFAULT_COST_BPS,
      context: { model: result.model, target: idea.targetSpot, stop: idea.stopSpot },
    })),
    spy
  );

  return { status: "done", proposed: result.ideas.length, kept: kept.length, rejected };
}

/**
 * Mode API — appelé par le moteur à chaque rafraîchissement : lance le passage
 * du jour de Claude une fois, en tâche de fond, dans le créneau. Sans clé
 * `ANTHROPIC_API_KEY` il ne fait rien : le passage vient alors du lanceur externe.
 */
export function maybeRunIdeas(now = Date.now()): void {
  if (!process.env.ANTHROPIC_API_KEY || !inWindow(now)) return;
  const state = (globalRef.__alertDeskIdeas ??= { running: false, checkedDay: "" });
  const today = nyDay(now);
  if (state.running || state.checkedDay === today) return;
  state.running = true;
  void runIdeas({ now })
    .then((r) => {
      state.checkedDay = today;
      console.log(`[ideas] ${today} : ${r.status}${r.detail ? ` (${r.detail})` : ""}`);
    })
    .catch((e) => console.error("[ideas]", e))
    .finally(() => {
      state.running = false;
    });
}
