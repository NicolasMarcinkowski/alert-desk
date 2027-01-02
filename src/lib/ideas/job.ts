import { signalCode } from "@/lib/notify/reference";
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
 *
 * Chaque appel de modèle commence par une RÉSERVATION de l'essai dans cette
 * ligne (`claimRun`) : deux lanceurs qui demandent le même jour le même auteur
 * n'en obtiennent qu'une, le compte des essais du jour survit aux redémarrages
 * du lanceur comme de l'app, et un essai resté sans réponse se reprend seul.
 * Les décisions (créneau, voie d'appel, reprise) sont dans `status.ts`, pur.
 */

import { prisma } from "@/lib/db/client";
import { Prisma } from "@/generated/prisma";
import { completedBars } from "@/lib/marketdata/bar-series";
import { fetchDailyBars, type Bar } from "@/lib/marketdata/bars";
import { getNextEarnings } from "@/lib/marketdata/earnings";
import { nyDay } from "@/lib/marketdata/ny-time";
import { classifyRegime } from "@/lib/marketdata/regime";
import { ivRankFor } from "@/lib/options/snapshot";
import { sessionClose } from "./calendar";
import { registerSignals } from "@/lib/outcomes/repository";
import { DEFAULT_COST_BPS } from "@/lib/outcomes/types";
import { RULES_UNIVERSE } from "@/lib/rules/all";
import { activePortfolio, initialFx, promptBlock, recordDecision } from "@/lib/paper/store";
import { ideasModel, proposeIdeas, type ProposeIdeas } from "./model";
import { studyPotential, breakoutGuide, targetRefusal } from "./potential";
import { ideaNote } from "./note";
import { PROMPT_VERSION, SYSTEM_PROMPT, userMessage } from "./prompt";
import { PROVIDER_LABELS, strategyKey, type IdeaProvider } from "./providers";
import {
  CLAIM_TTL_MS,
  dueDecision,
  inWindow,
  NO_SUBSCRIBER,
  OUTSIDE_WINDOW,
  routeOf,
  runDecision,
  type IdeasRoute,
} from "./status";
import {
  snapshotTable,
  symbolSnapshot,
  type OptionsContext,
  type SymbolSnapshot,
} from "./snapshot";
import { ideaHoldsSymbol, UNRESOLVED_TRACKING, validateIdeas } from "./validate";

/** Passages par mois et par auteur. */
export const MAX_RUNS_PER_MONTH = 40;
/** En dessous, la photo est trop partielle pour être confiée au modèle. */
const MIN_SYMBOLS = 10;
/** La photo du matin est gardée ce temps : consigne et contrôle lisent les mêmes chiffres. */
const SNAPSHOT_TTL_MS = 45 * 60_000;
/** Une photo d'options plus vieille n'est plus montrée au modèle (jours calendaires). */
const OPTIONS_MAX_AGE_DAYS = 5;

export interface IdeasRunResult {
  status: "skipped" | "dry-run" | "claimed" | "done" | "refused" | "error";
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
  histories?: Map<string, Bar[]>;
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
  const histories = new Map<string, Bar[]>();
  let spy: Bar[] | null = null;
  for (const { symbol, etf } of RULES_UNIVERSE) {
    const fetched = await fetchDailyBars(symbol, "10y");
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
    if (snap) {
      snapshots.set(symbol, snap);
      histories.set(symbol, bars);
    }
  }
  const data = { snapshots, spy, histories };
  if (snapshots.size >= MIN_SYMBOLS) {
    globalRef.__alertDeskIdeasSnapshot = { day: today, at: now, data };
  }
  return data;
}

const apiKey = () => Boolean(process.env.ANTHROPIC_API_KEY);

const runKey = (day: string, provider: IdeaProvider) => ({ day_provider: { day, provider } });

const RUN_STATE = { status: true, startedAt: true, attempts: true, error: true } as const;

/**
 * Un passage de cet auteur est-il à faire maintenant ? Lecture légère (base
 * seulement), pour le lanceur externe qui la consulte avant d'appeler un modèle.
 * `caller` : qui demande — le lanceur (défaut) ou le mode API de l'app. Chaque
 * auteur n'a qu'une voie d'appel : l'autre s'entend toujours répondre non.
 */
export async function ideasStatus(
  provider: IdeaProvider,
  now = Date.now(),
  caller: IdeasRoute = "runner"
): Promise<{ due: boolean; detail: string }> {
  if (!inWindow(now)) return { due: false, detail: OUTSIDE_WINDOW };
  const [subscribers, run] = await Promise.all([
    prisma.user.count({ where: { aiIdeas: true } }),
    prisma.ideaRun.findUnique({ where: runKey(nyDay(now), provider), select: RUN_STATE }),
  ]);
  return dueDecision({
    now,
    provider,
    caller,
    apiKey: apiKey(),
    subscribers,
    run: run && { ...run, startedAt: run.startedAt.getTime() },
  });
}

type Claim = { ok: true } | { ok: false; detail: string };

/**
 * Réserve l'essai du jour pour cet auteur. Un seul appelant gagne : la clé
 * primaire tranche pour le premier essai, une mise à jour conditionnelle pour
 * les reprises (elle ne passe que si la ligne est restée telle qu'elle a été
 * lue). `force` reprend aussi un passage en cours ou décliné, jamais un abouti.
 */
async function claimRun(
  provider: IdeaProvider,
  day: string,
  now: number,
  options: { force?: boolean; model: string }
): Promise<Claim> {
  const fresh = {
    status: "PENDING" as const,
    startedAt: new Date(now),
    finishedAt: null,
    error: null,
    model: options.model,
    promptVersion: PROMPT_VERSION,
  };
  for (let round = 0; round < 2; round++) {
    const run = await prisma.ideaRun.findUnique({ where: runKey(day, provider), select: RUN_STATE });
    if (!run) {
      try {
        await prisma.ideaRun.create({ data: { day, provider, ...fresh } });
        return { ok: true };
      } catch (e) {
        // Un autre appel vient de créer la ligne : la relire pour dire pourquoi
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue;
        throw e;
      }
    }
    if (run.status === "DONE") return { ok: false, detail: "passage déjà fait aujourd'hui" };
    if (!options.force) {
      const decision = runDecision({ ...run, startedAt: run.startedAt.getTime() }, now);
      if (decision.next !== "claim") return { ok: false, detail: decision.detail };
    }
    const { count } = await prisma.ideaRun.updateMany({
      where: { day, provider, status: run.status, attempts: run.attempts, startedAt: run.startedAt },
      data: { ...fresh, attempts: { increment: 1 } },
    });
    if (count === 1) return { ok: true };
  }
  return { ok: false, detail: "passage en cours" };
}

/**
 * Le dépôt d'une réponse obtenue hors de l'app est-il recevable ? Dans le
 * créneau, ou juste après pour un essai réservé dans le créneau ; jamais pour
 * un auteur que l'app appelle elle-même par l'API.
 */
export async function depositAllowed(
  provider: IdeaProvider,
  now = Date.now()
): Promise<{ ok: boolean; detail: string }> {
  if (routeOf(provider, apiKey()) !== "runner") {
    return {
      ok: false,
      detail: `${PROVIDER_LABELS[provider]} passe par la clé d'API du serveur : le lanceur ne l'appelle pas`,
    };
  }
  if (inWindow(now)) return { ok: true, detail: "" };
  const run = await prisma.ideaRun.findUnique({
    where: runKey(nyDay(now), provider),
    select: { status: true, startedAt: true },
  });
  const reserved = run?.status === "PENDING" && now - run.startedAt.getTime() < CLAIM_TTL_MS;
  return { ok: reserved, detail: reserved ? "" : OUTSIDE_WINDOW };
}

interface Prepared {
  today: string;
  snapshots: Map<string, SymbolSnapshot>;
  histories?: Map<string, Bar[]>;
  spy: Bar[] | null;
  openSymbols: Set<string>;
  prompt: { system: string; user: string };
}

/** Photo du marché et consigne du jour pour cet auteur — aucune écriture, aucun appel de modèle. */
async function prepare(provider: IdeaProvider, now: number): Promise<Prepared | IdeasRunResult> {
  const today = nyDay(now);
  const { snapshots, spy, histories } = await marketSnapshot(now);
  if (snapshots.size < MIN_SYMBOLS) {
    return { status: "skipped", detail: `données de marché insuffisantes (${snapshots.size} titres)` };
  }
  // Chaque auteur ne voit que ses propres idées ouvertes : les choix de l'un
  // ne retirent pas de titres à l'autre. Ouverte = entrée encore surveillée,
  // ou idée entrée dont le suivi en direct n'est pas soldé.
  const unresolved = { in: [...UNRESOLVED_TRACKING] };
  const open = await prisma.idea.findMany({
    where: {
      provider,
      OR: [
        { validUntil: { gte: new Date(`${today}T00:00:00Z`) } },
        { tracking: { is: { origin: "LIVE", OR: [{ state: unresolved }, { optionState: unresolved }] } } },
      ],
    },
    select: {
      symbol: true,
      validUntil: true,
      tracking: { select: { origin: true, state: true, optionState: true } },
    },
  });
  const openSymbols = new Set(
    open
      .filter((i) => ideaHoldsSymbol({ ...i, validUntil: i.validUntil.toISOString().slice(0, 10) }, today))
      .map((i) => i.symbol)
  );
  const regime = spy ? (REGIMES[classifyRegime(spy, now)] ?? null) : null;
  const prompt = {
    system: SYSTEM_PROMPT,
    user: userMessage({
      today,
      regime,
      openSymbols: [...openSymbols],
      table: snapshotTable([...snapshots.values()]),
      guide: [...snapshots.keys()].map(symbol =>
        symbol + " · " + breakoutGuide(histories?.get(symbol) ?? [], today)
      ).join("\n"),
      portfolio: await promptBlock(provider).catch(
        () => "Portefeuille simulé : état indisponible ce matin, ne passe aucun ordre."
      ),
    }),
  };
  return { today, snapshots, spy, histories, openSymbols, prompt };
}

/** Plafond mensuel : jours de passage de cet auteur ce mois-ci, le jour en cours ne compte pas contre lui-même. */
async function monthlyCapReached(provider: IdeaProvider, today: string): Promise<boolean> {
  const runs = await prisma.ideaRun.count({
    where: { provider, day: { startsWith: today.slice(0, 7), not: today } },
  });
  return runs >= MAX_RUNS_PER_MONTH;
}

const CAP_REACHED = "plafond mensuel de passages atteint";

/**
 * Réservation d'un essai par le lanceur externe, AVANT qu'il appelle un modèle :
 * rend la consigne si l'essai lui revient, « skipped » sinon (rien à faire, ou
 * un autre lanceur l'a déjà pris). Le dépôt de la réponse termine l'essai.
 */
export async function claimIdeas(options: {
  provider: IdeaProvider;
  now?: number;
}): Promise<IdeasRunResult> {
  const now = options.now ?? Date.now();
  const { provider } = options;
  const status = await ideasStatus(provider, now, "runner");
  if (!status.due) return { status: "skipped", detail: status.detail };
  const prepared = await prepare(provider, now);
  if ("status" in prepared) return prepared;
  if (await monthlyCapReached(provider, prepared.today)) {
    return { status: "skipped", detail: CAP_REACHED };
  }
  const claim = await claimRun(provider, prepared.today, now, {
    model: `${provider} (lanceur externe)`,
  });
  if (!claim.ok) return { status: "skipped", detail: claim.detail };
  return { status: "claimed", prompt: prepared.prompt };
}

/**
 * `provider` : auteur des idées (Claude par défaut) ;
 * `propose` : appel du modèle — par défaut l'API Claude, sinon une réponse
 * rapportée par le lanceur externe ou une réponse factice ;
 * `external` : la réponse vient du lanceur — elle termine l'essai qu'il a
 * réservé (`claimIdeas`) au lieu d'en ouvrir un autre ;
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
    external?: boolean;
    /** Modèle annoncé au début du passage (mode externe) */
    model?: string;
  } = {}
): Promise<IdeasRunResult> {
  const now = options.now ?? Date.now();
  const provider = options.provider ?? "claude";
  const propose = options.propose ?? proposeIdeas;

  if (!options.dryRun && !options.propose) {
    if (provider !== "claude") {
      return { status: "skipped", detail: "seul Claude est appelé par l'API ; Codex passe par le lanceur externe" };
    }
    if (!apiKey()) {
      return { status: "skipped", detail: "clé ANTHROPIC_API_KEY absente" };
    }
  }
  const subscribers = await prisma.user.findMany({
    where: { aiIdeas: true },
    select: { id: true },
  });
  if (subscribers.length === 0 && !options.force && !options.dryRun) {
    return { status: "skipped", detail: NO_SUBSCRIBER };
  }
  const prepared = await prepare(provider, now);
  if ("status" in prepared) return prepared;
  if (options.dryRun) return { status: "dry-run", prompt: prepared.prompt };
  const { today, snapshots, spy, histories, openSymbols, prompt } = prepared;
  if (await monthlyCapReached(provider, today)) {
    return { status: "skipped", detail: CAP_REACHED };
  }

  // Un passage en échec se rejoue (trois essais par jour, jamais après un refus
  // du service) ; un passage abouti ne se rejoue jamais. `force` écarte aussi
  // un passage resté en cours ou décliné.
  const run = { day: today, provider, status: "PENDING" as const };
  const reserved =
    options.external &&
    (await prisma.ideaRun.count({ where: run })) === 1;
  if (!reserved) {
    const claim = await claimRun(provider, today, now, {
      force: options.force,
      model: options.model ?? ideasModel(),
    });
    if (!claim.ok) return { status: "skipped", detail: claim.detail };
  }
  // Les trois issues ne s'écrivent que sur un essai encore en cours : si un
  // autre dépôt l'a terminé entre-temps, celui-ci repart sans rien écrire.
  const SETTLED: IdeasRunResult = { status: "skipped", detail: "passage déjà terminé par un autre dépôt" };

  let result;
  try {
    result = await propose(prompt.system, prompt.user);
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    const { count } = await prisma.ideaRun.updateMany({
      where: run,
      data: {
        status: "ERROR",
        finishedAt: new Date(),
        error,
        ...(options.model ? { model: options.model } : {}),
      },
    });
    return count === 1 ? { status: "error", detail: error } : SETTLED;
  }
  if (result.kind === "refused") {
    const { count } = await prisma.ideaRun.updateMany({
      where: run,
      data: { status: "REFUSED", finishedAt: new Date(), model: result.model, error: result.detail },
    });
    return count === 1 ? { status: "refused", detail: result.detail } : SETTLED;
  }

  const { kept: candidates, rejected } = validateIdeas(result.ideas, { today, snapshots, openSymbols });
  const studies = new Map(candidates.map(idea => [
    idea.symbol,
    studyPotential(idea, histories?.get(idea.symbol) ?? [], today, snapshots.get(idea.symbol)?.ivAtm ?? null),
  ]));
  const kept = candidates.filter(idea => {
    const reason = targetRefusal(idea, studies.get(idea.symbol) ?? null);
    if (reason) rejected.push({ symbol: idea.symbol, reason });
    return !reason;
  });
  // Le change est la seule lecture réseau nécessaire au premier ordre.
  const hasOrders = result.opens?.length || result.closes?.length;
  const fx = hasOrders && !(await activePortfolio(provider)) ? await initialFx() : undefined;
  const decidedAt = Date.now();
  const saved = await prisma.$transaction(async (tx) => {
    const { count } = await tx.ideaRun.updateMany({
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
    if (count !== 1) return null;
    const created = [];
    for (const idea of kept) {
      const row = await tx.idea.create({
        data: {
          tracking: { create: { version: 2, origin: "LIVE" } },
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
            expiresAt: new Date(sessionClose(idea.validUntil)),
            params: {
              managedBy: "ideas",
              ideaId: row.id,
              note: signalCode("idea:"+row.id)+" · "+ideaNote(idea, PROVIDER_LABELS[provider], studies.get(idea.symbol)),
            },
          },
        });
      }
    }
    // Mesure commune des issues : entrée au franchissement du niveau, dans la fenêtre de validité
    await registerSignals(
      created.map(({ id, idea }) => ({
        source: "IDEAS" as const,
        signalId: id,
        symbol: idea.symbol,
        strategyKey: strategyKey(provider),
        strategyVersion: PROMPT_VERSION,
        direction: idea.direction === "CALL" ? (1 as const) : (-1 as const),
        detectedAt: decidedAt,
        entry: { kind: "level_cross" as const, level: idea.entryLevel, windowDays: idea.validDays, validUntil: idea.validUntil },
        costBps: DEFAULT_COST_BPS,
        context: { potential: studies.get(idea.symbol) ?? null, model: result.model, target: idea.targetSpot, stop: idea.stopSpot },
      })),
      spy,
      { tx }
    );

    // Portefeuille simulé : les ordres s'écrivent maintenant, datés de cet
    // instant. Le moteur les exécutera plus tard, sur une cotation postérieure.
    await recordDecision({
      provider,
      day: today,
      decidedAt,
      opens: result.opens ?? [],
      closes: result.closes ?? [],
      lastClose: new Map([...snapshots].map(([symbol, s]) => [symbol, s.close])),
    }, tx, fx);
    return true;
  });
  if (!saved) return SETTLED;

  return { status: "done", proposed: result.ideas.length, kept: kept.length, rejected };
}

/**
 * Mode API — appelé par le moteur à chaque rafraîchissement : lance le passage
 * du jour de Claude une fois, en tâche de fond, dans le créneau. Sans clé
 * `ANTHROPIC_API_KEY` il ne fait rien : le passage vient alors du lanceur externe.
 */
export function maybeRunIdeas(now = Date.now()): void {
  if (!apiKey() || !inWindow(now)) return;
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
