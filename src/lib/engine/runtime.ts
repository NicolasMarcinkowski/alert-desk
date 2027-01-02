/**
 * Moteur in-process (un seul conteneur en prod) démarré par instrumentation.ts.
 *  - refresh du set de souscriptions toutes les 60 s :
 *    positions ouvertes ∪ items de watchlist (M3 : + symboles d'alertes)
 *  - les 50 slots websocket Finnhub vont en priorité aux positions,
 *    le reste (et toutes les options) est pollé en REST toutes les 30 s
 *  - chaque tick → quote-cache → fan-out SSE (M3 : + évaluateur d'alertes)
 */

import { prisma } from "@/lib/db/client";
import { quoteCache } from "@/lib/marketdata/quote-cache";
import { fetchQuote, getFinnhub, getProvider } from "@/lib/marketdata/registry";
import { cacheKey, type Quote, type SymbolRef } from "@/lib/marketdata/types";
import { fetchDailyBars } from "@/lib/marketdata/bars";
import { setBars, barsStale, pruneBars } from "@/lib/marketdata/bar-cache";
import { getOptionsAnalysis } from "@/lib/marketdata/options-chain";
import { formatOptionName } from "@/lib/utils/format";
import { TAPE_SYMBOLS } from "@/lib/marketdata/tape";
import { inRegularSession, primingSessionDay } from "@/lib/ideas/calendar";
import { runPlanUpkeep } from "@/lib/plans/upkeep";
import { maybeRecalibratePlans } from "@/lib/plans/recalibrate";
import { pollRealQuotes, syncWantedOptions } from "@/lib/plans/real-quotes-job";
import { followPositions } from "@/lib/notify/position-job";
import { trackIdeas } from "@/lib/ideas/tracking";
import { sendIdeaDigests } from "@/lib/ideas/digest-job";
import { maybeRunIdeas } from "@/lib/ideas/job";
import { runPaperTick } from "@/lib/paper/job";
import { paperSymbols } from "@/lib/paper/store";
import { sendMorningBriefs } from "@/lib/plans/brief-job";
import { setTrackedPlans, trackQuote } from "@/lib/plans/estimate-tracker";
import {
  alertSymbols,
  evaluateQuote,
  evaluatorStatus,
  indicatorSymbols,
  optionsAlertSymbols,
  loadAlertRules,
  type EvaluatorPosition,
} from "./alert-evaluator";
import { getUserSymbolKeys } from "./user-symbols";
import { extraSlots, observeTrade } from "@/lib/opportunities/worker";
import { observeStair } from "@/lib/stairs/worker";
import { sseHub } from "./sse-hub";

const REFRESH_SUBSCRIPTIONS_MS = 60_000;
const POLL_INTERVAL_MS = 30_000;
/** Les clôtures historiques ne bougent pas en séance → refetch au plus /6 h. */
const BARS_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** Coalescence des ticks : un broadcast SSE au plus toutes les 300 ms */
const SSE_FLUSH_MS = 300;
const WS_SLOTS = 50;
/** Relève des primes réelles de la passerelle IBKR (fichier local, facultatif). */
const REAL_QUOTES_POLL_MS = 3_000;

interface EngineState {
  started: boolean;
  startedAt: number | null;
  subscriptions: SymbolRef[];
  wsSymbols: string[];
  /** Symboles WS ayant réellement produit un tick Finnhub (sinon pollés) */
  wsAlive: Set<string>;
  /** Dernier tick websocket reçu, par symbole (horloge du serveur) */
  wsLastTick: Map<string, number>;
  pollRefs: SymbolRef[];
  wsUnsubscribe: (() => void) | null;
  refreshTimer: ReturnType<typeof setInterval> | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  flushTimer: ReturnType<typeof setInterval> | null;
  realQuotesTimer: ReturnType<typeof setInterval> | null;
  /** Ticks en attente du prochain flush SSE (dernier tick par symbole) */
  tickBuffer: Map<string, Quote>;
  /** Séance NY du dernier re-priming REST des symboles websocket (prevClose frais) */
  lastPrimeDay: string | null;
  lastTickAt: number | null;
  lastError: string | null;
  /** Verrou anti-chevauchement du polling REST (cycle > intervalle) */
  polling: boolean;
}

const globalRef = globalThis as unknown as { __alertDeskEngine?: EngineState };

function state(): EngineState {
  if (!globalRef.__alertDeskEngine) {
    globalRef.__alertDeskEngine = {
      started: false,
      startedAt: null,
      subscriptions: [],
      wsSymbols: [],
      wsAlive: new Set(),
      wsLastTick: new Map(),
      pollRefs: [],
      wsUnsubscribe: null,
      refreshTimer: null,
      pollTimer: null,
      flushTimer: null,
      realQuotesTimer: null,
      tickBuffer: new Map(),
      lastPrimeDay: null,
      lastTickAt: null,
      lastError: null,
      polling: false,
    };
  }
  return globalRef.__alertDeskEngine;
}

function onQuote(quote: Quote): void {
  const s = state();
  s.lastTickAt = Date.now();
  // Un tick/priming Finnhub prouve que le symbole WS est réellement servi ;
  // sinon (ex. place non-US que Finnhub ignore) il reste dans le poll de
  // secours et n'est jamais figé.
  if (quote.source === "finnhub" && s.wsSymbols.includes(quote.symbol)) {
    s.wsAlive.add(quote.symbol);
    if (quote.websocket) s.wsLastTick.set(quote.symbol, Date.now());
  }
  quoteCache.set(quote);
}

/** positions ∪ alertes ∪ watchlists → refs dédupliquées + positions pour l'évaluateur. */
async function collectSubscriptions(): Promise<{
  refs: SymbolRef[];
  evaluatorPositions: EvaluatorPosition[];
}> {
  const [positions, watchlistItems, ruleSymbols, plans, paper] = await Promise.all([
    prisma.position.findMany({
      include: {
        account: { select: { baseCurrency: true } },
        instrument: {
          select: {
            id: true,
            symbol: true,
            secType: true,
            occSymbol: true,
            currency: true,
            multiplier: true,
            underlyingSymbol: true,
            expiry: true,
            strike: true,
            putCall: true,
          },
        },
      },
    }),
    prisma.watchlistItem.findMany({ select: { symbol: true } }),
    alertSymbols(),
    prisma.tradePlan.findMany({
      where: { state: "OPEN" },
      select: { symbol: true },
      distinct: ["symbol"],
    }),
    paperSymbols().catch(() => [] as string[]),
  ]);

  const refs = new Map<string, SymbolRef>();
  const evaluatorPositions: EvaluatorPosition[] = [];

  // Priorité 1 : positions (d'abord dans la liste → slots websocket)
  for (const p of positions) {
    const instr = p.instrument;
    const ref: SymbolRef =
      instr.secType === "OPT"
        ? {
            kind: "OPT",
            symbol: instr.occSymbol ?? instr.symbol,
            occSymbol: instr.occSymbol ?? undefined,
            currency: instr.currency,
          }
        : { kind: "STK", symbol: instr.symbol, currency: instr.currency };
    refs.set(cacheKey(ref), ref);
    evaluatorPositions.push({
      key: cacheKey(ref),
      brokerAccountId: p.brokerAccountId,
      instrumentId: instr.id,
      quantity: Number(p.quantity),
      avgCost: Number(p.avgCost),
      multiplier: Number(instr.multiplier),
      fxRateToBase: Number(p.fxRateToBase),
      baseCurrency: p.account.baseCurrency,
      displayLabel:
        instr.secType === "OPT" ? formatOptionName(instr) : instr.symbol,
    });
  }
  // Priorité 2 : symboles des règles d'alerte de prix, sous-jacents des
  // plans suivis (un plan sans objectif ni stop n'a aucune règle) et du
  // portefeuille simulé des idées IA (ses stops se lisent sur ces cours)
  for (const symbol of [...ruleSymbols, ...plans.map((p) => p.symbol), ...paper]) {
    const ref: SymbolRef = { kind: "STK", symbol };
    if (!refs.has(cacheKey(ref))) refs.set(cacheKey(ref), ref);
  }
  // Priorité 3 : watchlists (actions par ticker), puis le bandeau de séance
  for (const symbol of [...watchlistItems.map((i) => i.symbol), ...TAPE_SYMBOLS]) {
    const ref: SymbolRef = { kind: "STK", symbol };
    if (!refs.has(cacheKey(ref))) refs.set(cacheKey(ref), ref);
  }

  return { refs: Array.from(refs.values()), evaluatorPositions };
}

/** Bougies journalières des symboles à alerte indicateur (fetch throttlé). */
async function refreshIndicatorBars(): Promise<void> {
  const symbols = await indicatorSymbols();
  pruneBars(new Set(symbols));
  for (const symbol of symbols) {
    if (!barsStale(symbol, BARS_MAX_AGE_MS)) continue;
    const bars = await fetchDailyBars(symbol);
    if (bars) setBars(symbol, bars);
  }
}

/** Analyse de chaîne d'options des symboles à alerte options (cache EOD). */
async function refreshOptionsAnalyses(): Promise<void> {
  const symbols = await optionsAlertSymbols();
  for (const symbol of symbols) {
    // getOptionsAnalysis gère son propre cache TTL ; on peuple juste le cache
    // que l'évaluateur lit ensuite en synchrone.
    await getOptionsAnalysis(symbol);
  }
}

/** Plans ouverts à prime estimée, pour la mesure d'écart contre la cotation réelle. */
async function trackEstimatedPlans(): Promise<void> {
  const plans = await prisma.tradePlan.findMany({
    where: { state: "OPEN", entryIv: { not: null } },
    select: {
      id: true,
      userId: true,
      symbol: true,
      occSymbol: true,
      strike: true,
      expiry: true,
      putCall: true,
      entryIv: true,
      currentIv: true,
    },
  });
  setTrackedPlans(
    plans.map((p) => ({
      planId: p.id,
      userId: p.userId,
      symbol: p.symbol,
      occSymbol: p.occSymbol,
      contract: {
        putCall: p.putCall,
        strike: Number(p.strike),
        expiry: p.expiry.toISOString().slice(0, 10),
      },
      iv: Number(p.currentIv ?? p.entryIv),
    }))
  );
}

/**
 * Primes réelles de la passerelle IBKR : une cotation nouvelle d'un contrat
 * suivi fait réévaluer les règles de son sous-jacent (dont les sorties sur
 * prime) sans attendre son prochain tick.
 */
async function pollRealOptionQuotes(): Promise<void> {
  try {
    for (const symbol of await pollRealQuotes()) {
      const quote = quoteCache.get(symbol);
      if (quote) evaluateQuote(quote);
    }
  } catch (e) {
    console.error("[plans] primes réelles:", e);
  }
}

async function refreshSubscriptions(): Promise<void> {
  const s = state();
  try {
    // Entretien des plans suivis d'abord : les alertes qu'il éteint sortent
    // de l'évaluation dans ce même passage. Son échec ne bloque pas le moteur.
    await runPlanUpkeep().catch((e) => console.error("[plans] entretien:", e));
    await syncWantedOptions().catch((e) =>
      console.error("[plans] contrats demandés à la passerelle IBKR:", e)
    );
    await sendMorningBriefs().catch((e) => console.error("[brief]:", e));
    await trackEstimatedPlans().catch((e) => console.error("[plans] estimation:", e));
    maybeRunIdeas();
    maybeRecalibratePlans();
    // Portefeuille simulé : en tâche de fond (il lit des chaînes d'options)
    void runPaperTick();
    void followPositions();
    void trackIdeas().then(done => done ? sendIdeaDigests() : undefined).catch(e => console.error("[ideas] suivi", e));
    const { refs: subs, evaluatorPositions } = await collectSubscriptions();
    s.subscriptions = subs;
    await loadAlertRules(evaluatorPositions);
    // Bougies (analyse technique) + chaînes d'options (GEX/IV) en arrière-plan :
    // les alertes correspondantes restent dormantes tant que la donnée manque.
    void refreshIndicatorBars().catch(() => {});
    void refreshOptionsAnalyses().catch(() => {});

    const finnhub = getFinnhub();
    const wsCandidates = finnhub
      ? subs.filter((r) => finnhub.supports(r)).slice(0, WS_SLOTS)
      : [];
    const streamRefs = finnhub ? [...wsCandidates, ...extraSlots(wsCandidates, WS_SLOTS)] : [];
    const wsSymbols = streamRefs.map((r) => r.symbol);

    const wsChanged =
      JSON.stringify(wsSymbols) !== JSON.stringify(s.wsSymbols);
    if (wsChanged) {
      s.wsUnsubscribe?.();
      s.wsUnsubscribe =
        finnhub && streamRefs.length > 0
          ? finnhub.subscribe(streamRefs, onQuote)
          : null;
      s.wsSymbols = wsSymbols;
      // Oublie les symboles retirés ; les nouveaux devront re-prouver un tick.
      const nextSet = new Set(wsSymbols);
      s.wsAlive = new Set([...s.wsAlive].filter((sym) => nextSet.has(sym)));
    }

    // Priming REST : le websocket ne pousse pas de prevClose — au premier
    // abonnement ET une fois par séance, juste après l'ouverture de New York.
    // Surtout pas au changement de jour UTC (19-20 h à New York) : le
    // fournisseur y rend encore l'avant-veille pour « clôture précédente », et
    // toute la séance suivante aurait affiché la variation de DEUX jours.
    const session = primingSessionDay(Date.now());
    if (wsCandidates.length > 0 && (wsChanged || (session !== null && s.lastPrimeDay !== session))) {
      if (session !== null) s.lastPrimeDay = session;
      for (const ref of wsCandidates) {
        void fetchQuote(ref).then((q) => q && onQuote(q));
      }
    }

    const wsSet = new Set(wsSymbols);
    // Poll REST : tout ce qui n'est pas WS, PLUS les symboles WS pas encore
    // confirmés par un tick Finnhub (secours contre les symboles jamais servis).
    s.pollRefs = subs.filter(
      (r) =>
        (!wsSet.has(r.symbol) || !s.wsAlive.has(r.symbol)) &&
        getProvider(r) !== null
    );

    // Rafraîchit les sets de symboles autorisés des clients SSE connectés
    for (const userId of sseHub.connectedUserIds()) {
      void getUserSymbolKeys(userId).then((keys) =>
        sseHub.setUserSymbols(userId, keys)
      );
    }
    s.lastError = null;
  } catch (e) {
    s.lastError = e instanceof Error ? e.message : String(e);
  }
}

/** Un titre US liquide traite plusieurs fois par minute : au-delà, le websocket est tenu pour muet. */
const WS_SILENT_MS = 2 * 60_000;

/**
 * Symboles websocket muets EN SÉANCE (connexion ouverte mais plus aucun tick,
 * reconnexion qui échoue) : ils repassent par le poll REST, sinon leurs cours
 * restaient figés et leurs alertes muettes sans autre signe qu'un badge.
 */
function silentWsRefs(s: EngineState, now: number): SymbolRef[] {
  if (!inRegularSession(now)) return [];
  const polled = new Set(s.pollRefs.map((r) => r.symbol));
  return s.subscriptions.filter(
    (r) =>
      s.wsAlive.has(r.symbol) &&
      !polled.has(r.symbol) &&
      now - (s.wsLastTick.get(r.symbol) ?? 0) > WS_SILENT_MS &&
      getProvider(r) !== null
  );
}

async function pollOnce(): Promise<void> {
  const s = state();
  // Anti-chevauchement : si le cycle précédent (derrière le rate limiter)
  // dépasse POLL_INTERVAL_MS, on saute ce tick au lieu d'empiler des cycles.
  if (s.polling) return;
  s.polling = true;
  try {
    for (const ref of [...s.pollRefs, ...silentWsRefs(s, Date.now())]) {
      const quote = await fetchQuote(ref);
      if (quote) onQuote(quote);
    }
  } finally {
    s.polling = false;
  }
}

export function startEngine(): void {
  const s = state();
  if (s.started) return;
  s.started = true;
  s.startedAt = Date.now();

  // Branché une seule fois sur le cache : alertes évaluées immédiatement,
  // ticks coalescés (dernier par symbole) pour le fan-out SSE
  quoteCache.removeAllListeners("quote");
  quoteCache.on("quote", (q: Quote) => {
    s.tickBuffer.set(q.symbol, q);
    if (q.websocket) observeTrade(q);
    evaluateQuote(q);
    trackQuote(q);
    // Escalier intraday : après les alertes, et sans jamais pouvoir les gêner
    if (q.websocket) {
      try {
        observeStair(q);
      } catch (e) {
        console.error("[escalier]", e);
      }
    }
  });

  void refreshSubscriptions().then(() => pollOnce());
  s.refreshTimer = setInterval(() => void refreshSubscriptions(), REFRESH_SUBSCRIPTIONS_MS);
  s.pollTimer = setInterval(() => void pollOnce(), POLL_INTERVAL_MS);
  s.flushTimer = setInterval(() => {
    if (s.tickBuffer.size === 0) return;
    const batch = [...s.tickBuffer.values()];
    s.tickBuffer.clear();
    sseHub.broadcastQuotes(batch);
  }, SSE_FLUSH_MS);

  if (process.env.IBKR_OWNER_EMAIL) {
    s.realQuotesTimer = setInterval(() => void pollRealOptionQuotes(), REAL_QUOTES_POLL_MS);
  }

  console.log("[engine] démarré (market data)");
}

/** À appeler après une mutation de watchlist / une sync (même process). */
export function requestSubscriptionRefresh(): void {
  if (!state().started) return;
  void refreshSubscriptions();
}

export function engineStatus() {
  const s = state();
  return {
    started: s.started,
    startedAt: s.startedAt,
    subscriptionCount: s.subscriptions.length,
    wsSymbols: s.wsSymbols.length,
    polledSymbols: s.pollRefs.length,
    cacheSize: quoteCache.size(),
    sseClients: sseHub.clientCount(),
    lastTickAt: s.lastTickAt,
    lastError: s.lastError,
    finnhubConfigured: getFinnhub() !== null,
    alerts: evaluatorStatus(),
  };
}
