/**
 * Évaluateurs de setups — fonctions PURES (aucune I/O) appliquant les règles
 * du playbook signaux options. Chaque évaluateur reçoit les données du jour
 * (bougies fraîches, cours live, analyse options EOD éventuelle, earnings)
 * et retourne :
 *  - un `SetupSignal` complet (toutes les règles passent),
 *  - `null` (règles non remplies — cas normal, silencieux),
 *  - `{ skipped }` (donnée MANQUANTE — fail-loud : le scanner doit logger,
 *    jamais faire comme si le filtre passait).
 *
 * Conventions partagées avec le moteur d'alertes : clôture provisoire du jour
 * = dernier cours live (closesWithLive), niveaux de breakout sur bougies
 * clôturées uniquement (completedBars). Stops/targets = niveaux SOUS-JACENT.
 * Le choix d'option est une recommandation textuelle — l'app ne route rien.
 *
 * ⚠️ Paramètres FIGÉS (anti-overfitting, exigence de la revue) : toute
 * retouche de seuil invalide le paper tracking accumulé en base.
 */

import {
  atr,
  ema,
  highest,
  lowest,
  rsi,
  sma,
  streak,
} from "@/lib/indicators";
import type { Bar } from "@/lib/marketdata/bars";
import { closesWithLive, completedBars } from "@/lib/marketdata/bar-series";
import type { OptionsAnalysis } from "@/lib/options/analysis";
import type { EarningsInfo } from "@/lib/marketdata/earnings";

/** Univers couvert par le scanner (ordre = priorité d'affichage). */
export const SETUPS_UNIVERSE: ReadonlyArray<{ symbol: string; etf: boolean }> = [
  { symbol: "SPY", etf: true },
  { symbol: "QQQ", etf: true },
  { symbol: "NVDA", etf: false },
  { symbol: "AAPL", etf: false },
  { symbol: "MSFT", etf: false },
  { symbol: "META", etf: false },
];

export interface StrategyInput {
  symbol: string;
  etf: boolean;
  /** Bougies journalières FRAÎCHES (fetch du scanner, jamais le bar-cache 6 h). */
  bars: Bar[];
  /** Dernier cours live — clôture provisoire du jour. */
  live: number;
  /** Analyse options EOD (SPY/QQQ), null si indisponible — jamais bloquant. */
  options: OptionsAnalysis | null;
  /**
   * IV rank 0–100 (percentile de l'IV ATM sur ~1 an de snapshots nightly) —
   * null tant que l'historique est insuffisant (< 60 séances). Quand il
   * existe, il remplace les seuils d'IV absolus dans les conseils d'option.
   */
  ivRank: number | null;
  /** Calendrier earnings, contrat fail-closed (known=false bloque les single names). */
  earnings: EarningsInfo;
  /**
   * Instant de l'évaluation (epoch ms) — défaut : maintenant. Sert UNIQUEMENT à
   * identifier la bougie du jour ; injecté par le rejeu historique
   * (`lib/rules/study.ts`) pour évaluer la règle telle qu'elle l'aurait été ce
   * jour-là. Aucun seuil n'en dépend.
   */
  now?: number;
}

export type SetupDirectionValue = "CALL" | "PUT";

/** Libellés d'affichage des stratégies (page /setups, notifications). */
export const STRATEGY_LABELS: Record<string, string> = {
  pullback_ema20: "Pullback EMA20",
  donchian_55: "Cassure 55 j",
  puts_defensifs: "Puts défensifs",
  rsi2_rebond: "Rebond RSI(2)",
  fade_sequence: "Fade de séquence",
};

/**
 * Mesure de l'issue par le scanner :
 *  - "levels"          : stop/target1 sont des niveaux fixes sur le sous-jacent
 *  - "close_above_sma5": sortie Connors — première clôture > SMA5 (S5)
 */
export type ExitRule = "levels" | "close_above_sma5";

/**
 * Sémantique d'entrée, rejouée par replay.ts :
 *  - "signal_close" : entrée à la clôture du jour de signal (S5/S6)
 *  - "next_open"    : entrée à l'ouverture du lendemain, INCONDITIONNELLE hors
 *    anti-gap (S2/S3) — les échecs par gap de retour restent dans les stats
 *  - "level_cross"  : niveau à franchir sous entryWindowDays séances (S1)
 */
export type EntryMode =
  | "signal_close"
  | "next_open"
  | "next_open_anchored" // règles « détecteur » : stop et objectif suivent l'ouverture réelle
  | "level_cross";

export interface SetupSignal {
  strategy: string;
  direction: SetupDirectionValue;
  /** Niveau d'entrée théorique sur le sous-jacent. */
  entry: number;
  stop: number;
  target1: number;
  target2: number | null;
  /** Sortie forcée après N séances en position (theta). */
  timeStopDays: number;
  entryMode: EntryMode;
  /** Fenêtre de franchissement (séances) — pertinent pour level_cross seulement. */
  entryWindowDays: number;
  /** Annulation si l'ouverture du lendemain gappe au-delà de ± k × ATR (0 = pas de règle). */
  cancelGapAtr: number;
  exitRule: ExitRule;
  /** ATR(14) au signal, valeur brute — paramètre des règles de gap au rejeu. */
  atrAtSignal: number;
  /** Risque par trade en % du capital (convention du playbook). */
  riskPct: number;
  /** Delta indicatif pour l'estimation du nombre de contrats. */
  deltaAssumed: number;
  /** Recommandation d'option (DTE, delta, sec vs spread) — texte affiché tel quel. */
  optionAdvice: string;
  /** Valeurs des filtres figées au signal (journal / audit). */
  context: Record<string, unknown>;
}

export interface StrategySkip {
  skipped: string;
}

export type StrategyResult = SetupSignal | StrategySkip | null;
export type StrategyFn = (input: StrategyInput) => StrategyResult;

function isSkip(r: StrategyResult): r is StrategySkip {
  return r !== null && "skipped" in r;
}
export { isSkip };

/* ------------------------------------------------------------------ */
/* Helpers partagés                                                    */
/* ------------------------------------------------------------------ */

/**
 * Filtre earnings FAIL-CLOSED (single names) : date inconnue = signal bloqué.
 * `null` = filtre passé ; sinon la raison du blocage.
 * 10 séances ≈ 14 jours calendaires (approximation documentée du playbook).
 */
export function earningsBlock(input: StrategyInput, calendarDays = 14): string | null {
  if (input.etf) return null;
  if (!input.earnings.known) {
    return "earnings inconnus (API indisponible) — fail-closed";
  }
  if (input.earnings.date) {
    const limit = new Date((input.now ?? Date.now()) + calendarDays * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    if (input.earnings.date <= limit) {
      return `earnings le ${input.earnings.date} (fenêtre ${calendarDays} j)`;
    }
  }
  return null;
}

/** Seuils d'IV ATM (décimal) au-delà desquels le debit spread est recommandé. */
function ivThreshold(symbol: string): number {
  switch (symbol) {
    case "SPY":
      return 0.25;
    case "QQQ":
      return 0.3;
    case "NVDA":
      return 0.55;
    default:
      return 0.45; // AAPL / MSFT / META
  }
}

/**
 * Recommandation sec vs spread — IV rank en priorité (calibré sur l'année du
 * ticker), seuils d'IV absolus provisoires en secours.
 */
export function structureAdvice(input: StrategyInput, forceSpread: boolean): string {
  if (forceSpread) return "debit spread (obligatoire pour ce setup)";
  const iv = input.options?.atmIv ?? null;
  const pct = iv !== null ? Math.round(iv * 100) : null;
  if (input.ivRank !== null) {
    const r = Math.round(input.ivRank);
    if (r >= 60) return `IV rank ${r} % (chère vs son année) → debit spread recommandé`;
    if (r <= 30) return `IV rank ${r} % (basse) → option sèche acceptable (spread si capital < ~50 k)`;
    return `IV rank ${r} %${pct !== null ? ` (ATM ~${pct} %)` : ""} → spread par défaut si la prime paraît chère`;
  }
  if (iv === null) {
    return "IV indisponible — spread par défaut si le premium paraît cher";
  }
  return iv > ivThreshold(input.symbol)
    ? `IV ATM ~${pct} % (élevée, seuil absolu provisoire) → debit spread recommandé`
    : `IV ATM ~${pct} % → option sèche acceptable (spread si capital < ~50 k)`;
}

/** Arrondi présentable des niveaux (2 décimales suffisent sur cet univers). */
export function lvl(x: number): number {
  return Math.round(x * 100) / 100;
}

interface CommonSeries {
  closes: number[];
  completed: Bar[];
  cHighs: number[];
  cLows: number[];
  cCloses: number[];
  atr14: number;
  sma200: number;
  sma200Prev20: number;
  rsi14: number;
}

/** Séries et indicateurs communs — `null` si l'historique est insuffisant. */
function commonSeries(input: StrategyInput): CommonSeries | null {
  const closes = closesWithLive(input.bars, input.live, input.now);
  const completed = completedBars(input.bars, input.now);
  const cHighs = completed.map((b) => b.h);
  const cLows = completed.map((b) => b.l);
  const cCloses = completed.map((b) => b.c);
  const atr14 = atr(cHighs, cLows, cCloses, 14);
  const sma200 = sma(closes, 200);
  const sma200Prev20 = sma(closes.slice(0, -20), 200);
  const rsi14 = rsi(closes, 14);
  if (atr14 === null || sma200 === null || sma200Prev20 === null || rsi14 === null) {
    return null;
  }
  return { closes, completed, cHighs, cLows, cCloses, atr14, sma200, sma200Prev20, rsi14 };
}

const HISTORY_SKIP = "historique de bougies insuffisant (il faut ~220 séances)";

/* ------------------------------------------------------------------ */
/* S1 — Pullback EMA20 en tendance établie (CALL)                      */
/* ------------------------------------------------------------------ */

export const pullbackEma20: StrategyFn = (input) => {
  const s = commonSeries(input);
  if (s === null) return { skipped: HISTORY_SKIP };
  const { closes, cHighs, cLows, cCloses, atr14, sma200, sma200Prev20, rsi14 } = s;
  const live = input.live;
  const strict = input.symbol === "NVDA" || input.symbol === "META";

  // R1 — régime : au-dessus d'une SMA200 haussière, SMA50 > SMA200
  const sma50 = sma(closes, 50);
  if (sma50 === null) return { skipped: HISTORY_SKIP };
  if (!(live > sma200 && sma200 > sma200Prev20 && sma50 > sma200)) return null;

  // R2 — pullback : le plus-bas des 3 dernières séances closes a touché l'EMA20…
  const ema20c = ema(cCloses, 20);
  const low3 = lowest(cLows.slice(-3), 3);
  const closeLow3 = lowest(cCloses.slice(-3), 3);
  if (ema20c === null || low3 === null || closeLow3 === null) {
    return { skipped: HISTORY_SKIP };
  }
  if (!(low3 <= ema20c)) return null;
  // …sans casser le régime
  if (!(closeLow3 > sma200)) return null;

  // R6 — momentum borné
  const [rsiMin, rsiMax] = strict ? [45, 65] : [40, 70];
  if (!(rsi14 >= rsiMin && rsi14 <= rsiMax)) return null;

  // R7 — pas de pullback acheté dans une jambe parabolique (single names volatils)
  if (strict && (live - sma50) / sma50 > 0.12) return null;

  // R8 — earnings fail-closed
  const blocked = earningsBlock(input);
  if (blocked) return { skipped: blocked };

  // Niveaux — l'entrée est un franchissement à venir (fenêtre 3 séances).
  // max(…, EMA20) : le franchissement du niveau implique alors mécaniquement
  // cours > EMA20 (règle 3 du playbook), que le rejeu ne vérifie pas seul.
  const lastHigh = cHighs[cHighs.length - 1];
  const entry = Math.max(lastHigh * 1.0005, ema20c);
  const low5 = lowest(cLows.slice(-5), 5);
  if (low5 === null) return { skipped: HISTORY_SKIP };
  const stop = low5 - 0.5 * atr14;
  const r = entry - stop;
  if (r <= 0) return null;
  const high20 = highest(cHighs.slice(-20), 20);
  const target2 = Math.max(high20 ?? 0, entry + 2.5 * r);

  const spreadDefault = strict; // NVDA/META : spread quel que soit l'IV (revue)
  return {
    strategy: "pullback_ema20",
    direction: "CALL",
    entry: lvl(entry),
    stop: lvl(stop),
    target1: lvl(entry + 1.5 * r),
    target2: lvl(target2),
    timeStopDays: 10,
    entryMode: "level_cross",
    entryWindowDays: 3,
    cancelGapAtr: 0,
    exitRule: "levels",
    atrAtSignal: atr14,
    riskPct: 1,
    deltaAssumed: 0.65,
    optionAdvice: `Call 30–45 DTE, Δ 0,60–0,70 · ${structureAdvice(input, spreadDefault)} · sortir/rouler à DTE ≤ 21 · sortie si clôture < SMA200`,
    context: {
      rsi14: lvl(rsi14),
      atr14: lvl(atr14),
      sma200: lvl(sma200),
      sma50: lvl(sma50),
      ema20: lvl(ema20c),
      earningsDate: input.earnings.date,
      atmIv: input.options?.atmIv ?? null,
    },
  };
};

/* ------------------------------------------------------------------ */
/* S2 — Cassure 55 jours avec alignement de régime (CALL)              */
/* ------------------------------------------------------------------ */

export const donchian55: StrategyFn = (input) => {
  const s = commonSeries(input);
  if (s === null) return { skipped: HISTORY_SKIP };
  const { closes, cHighs, cLows, atr14, sma200 } = s;
  const live = input.live;

  const high55 = highest(cHighs.slice(-55), 55);
  const sma50 = sma(closes, 50);
  if (high55 === null || sma50 === null) return { skipped: HISTORY_SKIP };

  // R1 — clôture (provisoire) au-dessus du plus-haut 55 séances closes
  const level = high55 * 1.001;
  if (!(live > level)) return null;
  // Fraîcheur : la veille, le niveau n'était pas déjà dépassé (vraie bascule).
  // high55 inclut la bougie J−1 → comparer la clôture de la veille au canal
  // 55 séances tel qu'il était à J−1 (fenêtre EXCLUANT la dernière bougie).
  const prevClose = s.cCloses[s.cCloses.length - 1];
  const high55Prev = highest(cHighs.slice(-56, -1), 55);
  if (high55Prev !== null && prevClose > high55Prev * 1.001) return null;

  // R2 — régime aligné
  if (!(sma50 > sma200 && live > sma50)) return null;

  // R3 — extension bornée vs SMA200
  const maxExt = input.etf ? 0.15 : 0.25;
  if ((live - sma200) / sma200 > maxExt) return null;

  // R4 — participation : volume du jour vs moyenne 20 j (bougies FRAÎCHES
  // requises — le scanner tourne dans les 20 dernières minutes de séance)
  const todayBar = input.bars[input.bars.length - 1];
  const todayUtc = new Date(input.now ?? Date.now()).toISOString().slice(0, 10);
  if (new Date(todayBar.t).toISOString().slice(0, 10) !== todayUtc) {
    // Fail-loud : sans la bougie du jour, le filtre volume est invérifiable —
    // ne jamais le considérer passé en silence.
    return { skipped: "bougie du jour absente (volume du jour invérifiable)" };
  }
  const volAvg = sma(s.completed.map((b) => b.v), 20);
  if (volAvg === null || volAvg <= 0) return { skipped: "volume moyen incalculable" };
  if (!(todayBar.v >= 1.3 * volAvg)) return null;

  // R5 — earnings fail-closed
  const blocked = earningsBlock(input);
  if (blocked) return { skipped: blocked };

  const entry = level;
  const low10 = lowest(cLows.slice(-10), 10);
  if (low10 === null) return { skipped: HISTORY_SKIP };
  const stop = Math.max(low10, entry - 2 * atr14);
  const r = entry - stop;
  if (r <= 0) return null;

  return {
    strategy: "donchian_55",
    direction: "CALL",
    entry: lvl(entry),
    stop: lvl(stop),
    target1: lvl(entry + 2 * r),
    target2: null, // trailing plus-bas 10 j non simulé en v1 (documenté)
    // Convention de mesure v1 : le playbook n'a pas de time-stop ici (sortie
    // = trailing) — 20 séances ≈ la borne « sortir/rouler à DTE ≤ 21 » d'un
    // call 45–60 DTE, et garantit qu'un paper trade se résout toujours.
    timeStopDays: 20,
    entryMode: "next_open", // entrée à l'ouverture du lendemain, inconditionnelle
    entryWindowDays: 0,
    cancelGapAtr: 1.5, // gap d'ouverture > entrée + 1,5 ATR → annulé
    exitRule: "levels",
    atrAtSignal: atr14,
    riskPct: 0.75,
    deltaAssumed: 0.62,
    optionAdvice: `Call 45–60 DTE, Δ 0,60–0,65 · debit spread par défaut (IV gonflée à la cassure) · 1 seul breakout ouvert à la fois · 1 roll max puis sortie · ${structureAdvice(input, true)}`,
    context: {
      high55: lvl(high55),
      volumeToday: todayBar.v,
      volAvg20: Math.round(volAvg),
      extensionPct: lvl(((live - sma200) / sma200) * 100),
      atr14: lvl(atr14),
      earningsDate: input.earnings.date,
    },
  };
};

/* ------------------------------------------------------------------ */
/* S3 — Puts défensifs : cassure baissière en régime baissier (PUT)    */
/* ------------------------------------------------------------------ */

export const putsDefensifs: StrategyFn = (input) => {
  if (!input.etf) return null; // SPY/QQQ uniquement (revue : single names exclus)
  const s = commonSeries(input);
  if (s === null) return { skipped: HISTORY_SKIP };
  const { closes, cHighs, cLows, atr14, sma200, sma200Prev20, rsi14 } = s;
  const live = input.live;

  // R1 — régime baissier structurel
  const sma50 = sma(closes, 50);
  if (sma50 === null) return { skipped: HISTORY_SKIP };
  if (!(live < sma200 && sma50 < sma200 && sma200 <= sma200Prev20)) return null;

  // R2 — cassure du plus-bas 20 séances closes (validée en clôture provisoire)
  const low20 = lowest(cLows.slice(-20), 20);
  if (low20 === null) return { skipped: HISTORY_SKIP };
  const level = low20 * 0.999;
  if (!(live < level)) return null;

  // R3 — pas de survente extrême (rebond plus probable que la poursuite)
  if (!(rsi14 >= 25)) return null;

  // R4 — extension bornée sous la SMA50
  if ((sma50 - live) / sma50 > 0.08) return null;

  const entry = level;
  const high5 = highest(cHighs.slice(-5), 5);
  if (high5 === null) return { skipped: HISTORY_SKIP };
  let stop = high5;
  if (stop - entry > 2 * atr14) stop = entry + 1.5 * atr14;
  const r = stop - entry;
  if (r <= 0) return null;

  return {
    strategy: "puts_defensifs",
    direction: "PUT",
    entry: lvl(entry),
    stop: lvl(stop),
    target1: lvl(entry - 1.5 * r),
    target2: lvl(entry - 2.5 * r),
    timeStopDays: 7,
    entryMode: "next_open", // entrée à l'ouverture du lendemain, inconditionnelle
    entryWindowDays: 0,
    cancelGapAtr: 1, // gap down > 1 ATR sous le niveau → annulé
    exitRule: "levels",
    atrAtSignal: atr14,
    riskPct: 0.75,
    deltaAssumed: 0.62,
    optionAdvice:
      "Put 30–45 DTE, Δ −0,60/−0,65 · put debit spread OBLIGATOIRE (IV déjà en expansion) · max 2 puts simultanés sur l'univers · putWall/gammaFlip = bonus de prise de profit, jamais une raison de tenir",
    context: {
      low20: lvl(low20),
      rsi14: lvl(rsi14),
      atr14: lvl(atr14),
      putWall: input.options?.putWall ?? null,
      gammaFlip: input.options?.gammaFlip ?? null,
    },
  };
};

/* ------------------------------------------------------------------ */
/* S5 — Rebond RSI(2) en tendance haussière, « Connors » (CALL)        */
/* ------------------------------------------------------------------ */

export const rsi2Rebond: StrategyFn = (input) => {
  if (!input.etf) return null; // SPY/QQQ uniquement
  const s = commonSeries(input);
  if (s === null) return { skipped: HISTORY_SKIP };
  const { closes, atr14, sma200 } = s;
  const live = input.live;

  // R1 — tendance de fond haussière
  if (!(live > sma200)) return null;

  // R2 — survente extrême court terme
  const rsi2 = rsi(closes, 2);
  if (rsi2 === null) return { skipped: HISTORY_SKIP };
  if (!(rsi2 <= 10)) return null;

  // R3 — le prix est réellement sous sa moyenne courte
  const sma5 = sma(closes, 5);
  if (sma5 === null) return { skipped: HISTORY_SKIP };
  if (!(live < sma5)) return null;

  // R4 — filtre GEX optionnel, JAMAIS bloquant (donnée fragile par design)
  const gexConfirmed =
    input.options === null ? null : input.options.totalGex >= 0;

  const entry = live;
  const stop = entry - atr14;

  return {
    strategy: "rsi2_rebond",
    direction: "CALL",
    entry: lvl(entry),
    stop: lvl(stop),
    // Cible AFFICHÉE = SMA5 du jour ; la sortie réelle est mobile (première
    // clôture > SMA5, règle Connors) — mesurée par exitRule dédiée.
    target1: lvl(sma5),
    target2: null,
    timeStopDays: 5,
    entryMode: "signal_close", // entrée à la clôture du signal
    entryWindowDays: 0,
    cancelGapAtr: 0.5, // ouverture lendemain > E + 0,5 ATR → réversion consommée
    exitRule: "close_above_sma5",
    atrAtSignal: atr14,
    riskPct: 1,
    deltaAssumed: 0.7,
    optionAdvice: `Call 30–45 DTE, Δ 0,65–0,75 (ITM) · spread par défaut si capital < ~50 k (le sizing sec donne souvent 0 contrat) · blackout semaines FOMC/CPI (vérif. manuelle) · circuit breaker : 3 stops consécutifs = stratégie suspendue · ${structureAdvice(input, false)}`,
    context: {
      rsi2: lvl(rsi2),
      sma5: lvl(sma5),
      atr14: lvl(atr14),
      gexConfirmed,
      totalGex: input.options?.totalGex ?? null,
    },
  };
};

/* ------------------------------------------------------------------ */
/* S6 — Fade de séquence : 4+ clôtures consécutives (CALL + PUT)       */
/* ------------------------------------------------------------------ */

export const fadeSequence: StrategyFn = (input) => {
  if (!input.etf) return null; // SPY/QQQ uniquement
  const s = commonSeries(input);
  if (s === null) return { skipped: HISTORY_SKIP };
  const { closes, atr14, sma200, rsi14 } = s;
  const live = input.live;

  // R1 — séquence strictement monotone (égalité casse — convention figée)
  const st = streak(closes);
  if (st === null) return { skipped: HISTORY_SKIP };
  if (Math.abs(st) < 4) return null;

  // Direction : fade de la séquence DANS le sens de la tendance de fond
  let direction: SetupDirectionValue;
  if (st <= -4 && live > sma200 && rsi14 <= 40) direction = "CALL";
  else if (st >= 4 && live < sma200 && rsi14 >= 60) direction = "PUT";
  else return null;

  // R2 — amplitude cumulée ≥ 2 ATR (garantit RR ≥ 1 sur T1 par construction)
  const c0 = closes[closes.length - 1 - Math.abs(st)];
  if (c0 === undefined) return { skipped: HISTORY_SKIP };
  if (Math.abs(c0 - live) < 2 * atr14) return null;

  // Jour de la première variation de la séquence — le scanner s'en sert pour
  // la règle « un seul signal par séquence » (pas de re-signal après un stop
  // tant qu'une clôture opposée n'a pas cassé le streak).
  const days = input.bars.map((b) => new Date(b.t).toISOString().slice(0, 10));
  const todayUtc = new Date(input.now ?? Date.now()).toISOString().slice(0, 10);
  if (days.length === 0 || days[days.length - 1] !== todayUtc) days.push(todayUtc);
  const streakStartDay = days[closes.length - Math.abs(st)] ?? todayUtc;

  const entry = live;
  const sign = direction === "CALL" ? 1 : -1;
  const stop = entry - sign * atr14;
  const target1 = entry + 0.5 * (c0 - entry); // retracement 50 % (FIXE)
  const target2 = c0; // retracement complet

  return {
    strategy: "fade_sequence",
    direction,
    entry: lvl(entry),
    stop: lvl(stop),
    target1: lvl(target1),
    target2: lvl(target2),
    timeStopDays: 5,
    entryMode: "signal_close",
    entryWindowDays: 0,
    cancelGapAtr: 0.5,
    exitRule: "levels",
    atrAtSignal: atr14,
    riskPct: 1,
    deltaAssumed: 0.65,
    optionAdvice: `${direction === "CALL" ? "Call" : "Put"} 21–35 DTE, Δ ~0,65 · anti-cumul avec S5 (une seule ligne de risque le même jour) · côté put : IV dégonflée après le rallye = option « pas chère » · ${structureAdvice(input, false)}`,
    context: {
      streak: st,
      c0: lvl(c0),
      streakStartDay,
      amplitudeAtr: lvl(Math.abs(c0 - live) / atr14),
      rsi14: lvl(rsi14),
      atr14: lvl(atr14),
    },
  };
};

/* ------------------------------------------------------------------ */

/**
 * Registre des stratégies actives du scanner. S4 (croisement SMA 9/21) est
 * volontairement absente : elle vit sur les alertes natives SMA_CROSS_UP/DOWN
 * — c'est sa raison d'être (banc d'essai zéro-code).
 */
export const STRATEGIES: ReadonlyArray<{ key: string; fn: StrategyFn }> = [
  { key: "pullback_ema20", fn: pullbackEma20 },
  { key: "donchian_55", fn: donchian55 },
  { key: "puts_defensifs", fn: putsDefensifs },
  { key: "rsi2_rebond", fn: rsi2Rebond },
  { key: "fade_sequence", fn: fadeSequence },
];
