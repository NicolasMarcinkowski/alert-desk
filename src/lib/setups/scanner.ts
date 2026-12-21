/**
 * Scanner de setups — appelé en fin de séance par /api/cron/setups.
 *
 * À chaque run :
 *  1. mesure l'issue des setups ouverts sur les bougies clôturées écoulées
 *     (paper tracking : gap d'annulation, entrée, stop, target, time-stop),
 *     et re-tente les notifications jamais parties ;
 *  2. évalue les stratégies du playbook sur des bougies FRAÎCHES (jamais le
 *     bar-cache 6 h — le volume du jour y serait périmé) + cours live +
 *     analyse options EOD (SPY/QQQ) + earnings fail-closed ;
 *  3. journalise TOUT : signaux créés, données manquantes (fail-loud),
 *     et notifie les utilisateurs ayant un canal actif.
 *
 * Les conventions de mesure vivent dans ./replay (logique pure testable).
 */

import { prisma } from "@/lib/db/client";
import { Prisma, type Setup } from "@/generated/prisma";
import { fetchDailyBars, type Bar } from "@/lib/marketdata/bars";
import { completedBars } from "@/lib/marketdata/bar-series";
import { fetchQuote } from "@/lib/marketdata/registry";
import { getOptionsAnalysis } from "@/lib/marketdata/options-chain";
import { getNextEarnings } from "@/lib/marketdata/earnings";
import { ivRankFor } from "@/lib/options/snapshot";
import { dispatchToUser } from "@/lib/notify/dispatch";
import { requestSubscriptionRefresh } from "@/lib/engine/runtime";
import { replaySetup } from "./replay";
import { registerSignal } from "@/lib/outcomes/repository";
import { DEFAULT_COST_BPS } from "@/lib/outcomes/types";
import { desiredLevelAlerts } from "./level-alerts";
import {
  SETUPS_UNIVERSE,
  STRATEGIES,
  STRATEGY_LABELS,
  isSkip,
} from "./strategies";

/** Pas de nouveau signal (stratégie, symbole) sous N jours après une résolution. */
const QUIET_DAYS_AFTER_RESOLUTION = 3;

/**
 * Exclusions mutuelles « une seule ligne de risque » (même symbole, même
 * jour) — vérifiées EN BASE pour tenir entre deux runs de la même fenêtre.
 */
const RIVALS: Record<string, string[]> = {
  fade_sequence: ["rsi2_rebond"],
  rsi2_rebond: ["fade_sequence"],
};

export interface ScanSummary {
  created: string[];
  resolved: string[];
  skips: string[];
  errors: string[];
}

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/* ------------------------------------------------------------------ */
/* Mesure des setups ouverts + retry des notifications                 */
/* ------------------------------------------------------------------ */

async function measureOpenSetups(
  barsBySymbol: Map<string, Bar[]>,
  summary: ScanSummary
): Promise<void> {
  const open = await prisma.setup.findMany({
    where: { state: { in: ["SIGNALED", "ACTIVE"] } },
  });

  for (const setup of open) {
    const bars = barsBySymbol.get(setup.symbol);
    if (!bars) {
      summary.skips.push(
        `${setup.symbol} ${setup.strategy}: mesure sautée (bougies indisponibles)`
      );
      continue;
    }
    const { activation, resolution } = replaySetup(
      {
        direction: setup.direction,
        entry: Number(setup.entry),
        stop: Number(setup.stop),
        target1: Number(setup.target1),
        timeStopDays: setup.timeStopDays,
        entryMode: setup.entryMode,
        entryWindowDays: setup.entryWindowDays,
        cancelGapAtr: Number(setup.cancelGapAtr),
        exitRule: setup.exitRule,
        atrAtSignal: Number(setup.atrAtSignal),
        signalDay: setup.signalDay,
      },
      completedBars(bars)
    );

    const data: Prisma.SetupUpdateInput = {};
    if (activation && setup.state === "SIGNALED" && !resolution) {
      data.state = "ACTIVE";
      data.activatedAt = new Date(activation.activatedAtMs);
    }
    if (resolution) {
      data.state = resolution.state;
      data.resolution = resolution.resolution;
      data.resolvedAt = new Date(resolution.resolvedAtMs);
      if (activation && !setup.activatedAt) {
        data.activatedAt = new Date(activation.activatedAtMs);
      }
      if (resolution.outcomeR !== null) {
        data.outcomeR = resolution.outcomeR.toFixed(4);
      }
      summary.resolved.push(
        `${setup.symbol} ${setup.strategy} → ${resolution.state}` +
          (resolution.outcomeR !== null
            ? ` (${resolution.outcomeR.toFixed(2)} R)`
            : "")
      );
    }
    if (Object.keys(data).length > 0) {
      await prisma.setup.update({ where: { id: setup.id }, data });
    }
  }
}

/** Re-tente les notifications jamais parties (crash/DB entre create et envoi). */
async function retryPendingNotifications(summary: ScanSummary): Promise<void> {
  const pending = await prisma.setup.findMany({
    where: { state: { in: ["SIGNALED", "ACTIVE"] }, notifiedAt: null },
  });
  for (const setup of pending) {
    try {
      await notifyUsers(buildMessage(setup));
      await prisma.setup.update({
        where: { id: setup.id },
        data: { notifiedAt: new Date() },
      });
    } catch (e) {
      summary.errors.push(
        `${setup.symbol} ${setup.strategy}: notification toujours en échec (${e instanceof Error ? e.message : e})`
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* Alertes de niveaux temps réel                                       */
/* ------------------------------------------------------------------ */

/**
 * Réconcilie les règles d'alerte prix natives avec les niveaux des setups
 * ouverts : le moteur les évalue sur chaque tick websocket → notification à
 * la seconde (le scanner, lui, ne repasse qu'en fin de séance). Marquées
 * `managedBy: "setups"` dans params ; supprimées à la résolution du setup —
 * une règle supprimée à la main par un utilisateur sera recréée au run
 * suivant tant que le setup est ouvert (comportement assumé).
 */
async function syncLevelAlerts(summary: ScanSummary): Promise<void> {
  const [open, channels, managed] = await Promise.all([
    prisma.setup.findMany({
      where: { state: { in: ["SIGNALED", "ACTIVE"] } },
    }),
    prisma.notificationChannel.findMany({
      where: { enabled: true },
      select: { userId: true },
    }),
    prisma.alertRule.findMany({
      where: { params: { path: ["managedBy"], equals: "setups" } },
      select: { id: true, userId: true, params: true },
    }),
  ]);
  const userIds = [...new Set(channels.map((c) => c.userId))];

  // État désiré : (user × setup ouvert × niveau applicable)
  const desired = new Map<
    string,
    { userId: string; setupId: string; symbol: string; role: string; type: "PRICE_ABOVE" | "PRICE_BELOW"; threshold: number }
  >();
  for (const setup of open) {
    const alerts = desiredLevelAlerts({
      direction: setup.direction,
      state: setup.state,
      entryMode: setup.entryMode,
      entry: Number(setup.entry),
      stop: Number(setup.stop),
      target1: Number(setup.target1),
    });
    for (const userId of userIds) {
      for (const a of alerts) {
        desired.set(`${userId}|${setup.id}|${a.role}`, {
          userId,
          setupId: setup.id,
          symbol: setup.symbol,
          role: a.role,
          type: a.type,
          threshold: a.threshold,
        });
      }
    }
  }

  // Diff avec l'existant (clé user|setup|role — le niveau d'un setup est figé)
  const obsolete: string[] = [];
  for (const rule of managed) {
    const p = rule.params as { setupId?: unknown; role?: unknown } | null;
    const key = `${rule.userId}|${String(p?.setupId ?? "")}|${String(p?.role ?? "")}`;
    if (desired.has(key)) desired.delete(key); // déjà en place (quel que soit son état)
    else obsolete.push(rule.id);
  }

  let changed = false;
  if (obsolete.length > 0) {
    await prisma.alertRule.deleteMany({ where: { id: { in: obsolete } } });
    changed = true;
  }
  for (const d of desired.values()) {
    await prisma.alertRule.create({
      data: {
        userId: d.userId,
        type: d.type,
        symbol: d.symbol,
        threshold: d.threshold.toFixed(6),
        state: "ARMED",
        rearmMode: "MANUAL", // un franchissement = une notification, pas de spam
        notifyTelegram: true,
        notifyDiscord: true,
        params: { managedBy: "setups", setupId: d.setupId, role: d.role },
      },
    });
    changed = true;
  }
  if (changed) {
    summary.skips.push(
      `alertes de niveaux synchronisées (+${desired.size} / −${obsolete.length})`
    );
    // Sans ce refresh, le moteur mettrait jusqu'à 60 s à suivre les symboles
    requestSubscriptionRefresh();
  }
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

async function notifyUsers(text: string): Promise<void> {
  const channels = await prisma.notificationChannel.findMany({
    where: { enabled: true },
    select: { userId: true },
  });
  const userIds = [...new Set(channels.map((c) => c.userId))];
  for (const userId of userIds) {
    await dispatchToUser(userId, { telegram: true, discord: true }, text);
  }
}

/** Message construit depuis la ligne en base (utilisable au retry). */
function buildMessage(
  setup: Pick<
    Setup,
    | "strategy"
    | "symbol"
    | "direction"
    | "entry"
    | "stop"
    | "target1"
    | "target2"
    | "riskPct"
    | "timeStopDays"
    | "optionAdvice"
  >
): string {
  const label = STRATEGY_LABELS[setup.strategy] ?? setup.strategy;
  const entry = Number(setup.entry);
  const stop = Number(setup.stop);
  const r = Math.abs(entry - stop);
  const lines = [
    `🎯 Setup ${label} — ${setup.symbol} ${setup.direction}`,
    `Entrée ${entry} · Stop ${stop} · T1 ${Number(setup.target1)}` +
      (setup.target2 !== null ? ` · T2 ${Number(setup.target2)}` : "") +
      ` (R = ${r.toFixed(2)})`,
    `Risque ${Number(setup.riskPct)} % · time-stop ${setup.timeStopDays} séances`,
    setup.optionAdvice,
    "⚠️ Signal papier, règles non validées par backtest — la perte max réelle d'une option achetée est 100 % de la prime.",
  ];
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* Détection des nouveaux signaux                                      */
/* ------------------------------------------------------------------ */

export async function runSetupsScan(): Promise<ScanSummary> {
  const summary: ScanSummary = {
    created: [],
    resolved: [],
    skips: [],
    errors: [],
  };
  const today = dayOf(Date.now());

  // --- Données fraîches par symbole (fail-loud sur chaque manque)
  const barsBySymbol = new Map<string, Bar[]>();
  for (const { symbol } of SETUPS_UNIVERSE) {
    const bars = await fetchDailyBars(symbol);
    if (bars) barsBySymbol.set(symbol, bars);
    else summary.errors.push(`${symbol}: bougies Yahoo indisponibles`);
  }

  // --- 1. Mesure des setups ouverts (tourne aussi les jours fériés — elle ne
  // consomme que des bougies closes) + retry des notifications perdues
  await measureOpenSetups(barsBySymbol, summary);
  await retryPendingNotifications(summary);

  // --- 2. Évaluation des stratégies
  const quietCutoff = new Date(
    Date.now() - QUIET_DAYS_AFTER_RESOLUTION * 24 * 60 * 60 * 1000
  );

  for (const { symbol, etf } of SETUPS_UNIVERSE) {
    const bars = barsBySymbol.get(symbol);
    if (!bars) continue; // déjà journalisé

    // Garde jour férié / données en retard : sans la séance du jour, la
    // clôture provisoire serait un cours de la veille appendé comme séance
    // synthétique — aucun signal ne doit être évalué.
    if (dayOf(bars[bars.length - 1].t) !== today) {
      summary.skips.push(
        `${symbol}: séance du jour absente des bougies (férié ou Yahoo en retard) — évaluation sautée`
      );
      continue;
    }

    const quote = await fetchQuote({ kind: "STK", symbol });
    if (!quote) {
      summary.errors.push(`${symbol}: cours live indisponible`);
      continue;
    }
    // Analyse options : SPY/QQQ seulement (fetch Yahoo fragile, cache 30 min)
    const options = etf ? await getOptionsAnalysis(symbol) : null;
    // IV rank depuis l'historique nightly — null tant que < 60 séances
    const ivRank = etf ? (await ivRankFor(symbol))?.rank ?? null : null;
    const earnings = etf
      ? { known: true, date: null }
      : await getNextEarnings(symbol);

    for (const { key, fn } of STRATEGIES) {
      const result = fn({ symbol, etf, bars, live: quote.last, options, ivRank, earnings });
      if (result === null) continue;
      if (isSkip(result)) {
        summary.skips.push(`${symbol} ${key}: ${result.skipped}`);
        continue;
      }

      // Anti-cumul « une seule ligne de risque » — vérifié EN BASE pour tenir
      // entre deux runs de la même fenêtre de clôture.
      const rivals = RIVALS[key] ?? [];
      if (rivals.length > 0) {
        const rival = await prisma.setup.findFirst({
          where: { strategy: { in: rivals }, symbol, signalDay: today },
          select: { strategy: true },
        });
        if (rival) {
          summary.skips.push(`${symbol} ${key}: anti-cumul avec ${rival.strategy}`);
          continue;
        }
      }

      // S6 : un seul signal par séquence — pas de re-signal (même après la
      // période calme) tant que la séquence courante a déjà été signalée.
      if (key === "fade_sequence") {
        const streakStartDay = String(result.context.streakStartDay ?? "");
        const previous = await prisma.setup.findFirst({
          where: { strategy: key, symbol },
          orderBy: { signaledAt: "desc" },
          select: { signalDay: true },
        });
        if (previous && streakStartDay && previous.signalDay >= streakStartDay) {
          summary.skips.push(`${symbol} ${key}: séquence déjà signalée le ${previous.signalDay}`);
          continue;
        }
      }

      // Dédup : jamais deux setups ouverts (stratégie, symbole), et période
      // calme après une résolution (anti-rafale des stratégies mean reversion)
      const existing = await prisma.setup.findFirst({
        where: {
          strategy: key,
          symbol,
          OR: [
            { state: { in: ["SIGNALED", "ACTIVE"] } },
            { resolvedAt: { gte: quietCutoff } },
          ],
        },
        select: { id: true },
      });
      if (existing) continue;

      let created: Setup;
      try {
        created = await prisma.setup.create({
          data: {
            strategy: key,
            symbol,
            direction: result.direction,
            entry: result.entry.toFixed(6),
            stop: result.stop.toFixed(6),
            target1: result.target1.toFixed(6),
            target2: result.target2?.toFixed(6) ?? null,
            timeStopDays: result.timeStopDays,
            entryMode: result.entryMode,
            entryWindowDays: result.entryWindowDays,
            cancelGapAtr: result.cancelGapAtr.toFixed(4),
            exitRule: result.exitRule,
            riskPct: result.riskPct.toFixed(4),
            deltaAssumed: result.deltaAssumed.toFixed(4),
            optionAdvice: result.optionAdvice,
            atrAtSignal: result.atrAtSignal.toFixed(6),
            context: result.context as Prisma.InputJsonValue,
            signalDay: today,
          },
        });
      } catch (e) {
        if (
          e instanceof Prisma.PrismaClientKnownRequestError &&
          e.code === "P2002"
        ) {
          // Contrainte unique (strategy, symbol, signal_day) : re-run du même
          // jour — idempotent, on ignore.
          continue;
        }
        // Toute autre erreur DB = signal perdu : fail-loud, jamais silencieux.
        summary.errors.push(
          `${symbol} ${key}: échec d'écriture du signal (${e instanceof Error ? e.message : e})`
        );
        continue;
      }

      summary.created.push(`${symbol} ${key} ${result.direction}`);
      // Issues multi-horizons unifiées (labo) — complément du suivi stop/target
      // en R ; un échec ici ne doit pas bloquer la notification.
      try {
        await registerSignal(
          {
            source: "SETUPS",
            signalId: created.id,
            symbol,
            strategyKey: key,
            strategyVersion: 1,
            direction: result.direction === "CALL" ? 1 : -1,
            detectedAt: Date.now(),
            entry:
              result.entryMode === "level_cross"
                ? {
                    kind: "level_cross",
                    level: result.entry,
                    windowDays: result.entryWindowDays,
                  }
                : { kind: result.entryMode },
            costBps: DEFAULT_COST_BPS,
            context: {
              entry: result.entry,
              stop: result.stop,
              target1: result.target1,
              atrAtSignal: result.atrAtSignal,
            },
          },
          barsBySymbol.get("SPY") ?? null
        );
      } catch (e) {
        summary.errors.push(
          `${symbol} ${key}: issues multi-horizons non enregistrées (${e instanceof Error ? e.message : e})`
        );
      }
      try {
        await notifyUsers(buildMessage(created));
        await prisma.setup.update({
          where: { id: created.id },
          data: { notifiedAt: new Date() },
        });
      } catch (e) {
        // notifiedAt reste null → re-tenté au prochain run (retryPending…)
        summary.errors.push(
          `${symbol} ${key}: notification échouée, re-tentée au prochain run (${e instanceof Error ? e.message : e})`
        );
      }
    }
  }

  // --- 3. Alertes de niveaux temps réel sur les setups ouverts
  try {
    await syncLevelAlerts(summary);
  } catch (e) {
    summary.errors.push(
      `synchronisation des alertes de niveaux échouée (${e instanceof Error ? e.message : e})`
    );
  }

  // Fail-loud : les manques se voient dans les logs serveur ET la réponse cron
  for (const line of [...summary.skips, ...summary.errors]) {
    console.warn(`[setups] ${line}`);
  }
  return summary;
}
