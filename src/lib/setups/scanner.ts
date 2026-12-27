/**
 * Scanner de setups — appelé en fin de séance par /api/cron/setups.
 *
 * À chaque run :
 *  1. mesure l'issue des setups ouverts sur les bougies clôturées écoulées
 *     (paper tracking : gap d'annulation, entrée, stop, target, time-stop),
 *     et re-tente les notifications jamais parties ;
 *  2. évalue TOUTES les règles du registre (`lib/rules/all.ts` : playbook,
 *     règles systématiques, chandeliers) sur les 20 titres, avec des bougies
 *     FRAÎCHES (jamais le bar-cache 6 h — le volume du jour y serait périmé) +
 *     cours live + analyse options EOD (ETF) + earnings fail-closed ;
 *  3. journalise TOUT : signaux créés, données manquantes (fail-loud).
 *
 * RECOMMANDATION : un signal n'est notifié et mis en avant que si sa règle est
 * VALIDÉE par l'étude historique au moment du signal (`rule_studies`). Les
 * autres signaux sont enregistrés et suivis en silence (observation) : ce
 * suivi est ce qui permettra un jour de les valider — ou non.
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
import { isSkip } from "./strategies";
import { ALL_RULES, RULE_BY_KEY, RULES_UNIVERSE } from "@/lib/rules/all";
import { formatEvidence } from "@/lib/rules/format";
import { evidenceOf, loadStudyMap, runRuleStudies } from "@/lib/rules/store";
import type { Evidence } from "@/lib/rules/types";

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
  /** Durée par phase en ms — pour repérer ce qui ralentit le scan. */
  timings: Record<string, number>;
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
    // Plan ancré : une fois l'ouverture connue, on inscrit les niveaux RÉELS
    // (entrée = ouverture, stop et objectif décalés d'autant). Le rejeu reste
    // identique aux passages suivants (décalage nul) et les alertes de niveaux
    // comme l'affichage portent sur les vrais prix.
    if (activation && setup.entryMode === "next_open_anchored") {
      const shift = activation.fill - Number(setup.entry);
      if (Math.abs(shift) > 1e-9) {
        data.entry = activation.fill.toFixed(6);
        data.stop = (Number(setup.stop) + shift).toFixed(6);
        data.target1 = (Number(setup.target1) + shift).toFixed(6);
      }
    }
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

/** Une recommandation jamais notifiée est re-tentée pendant 24 heures. */
const NOTIFY_RETRY_MS = 86_400_000;

/**
 * Version des issues « labo » d'un signal annoncé « à l'ouverture suivante » :
 * v2 = entrée à l'ouverture de la séance SUIVANTE, comme le disent le rejeu et
 * la notification ; v1 entrait à la bougie 5 min suivante, le jour même. Les
 * lignes v1 restent telles quelles : rien n'est recalculé.
 */
const NEXT_OPEN_OUTCOME_VERSION = 2;

/** Re-tente les notifications jamais parties (crash, canal muet, base indisponible). */
async function retryPendingNotifications(summary: ScanSummary): Promise<void> {
  // Seules les recommandations se notifient (les signaux d'observation restent silencieux).
  const pending = await prisma.setup.findMany({
    where: {
      state: { in: ["SIGNALED", "ACTIVE"] },
      notifiedAt: null,
      recommended: true,
      // Au-delà, l'entrée annoncée est passée : une notification tardive tromperait
      signaledAt: { gte: new Date(Date.now() - NOTIFY_RETRY_MS) },
    },
  });
  for (const setup of pending) {
    try {
      await notifyRecommendation(setup);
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
  const [open, channels, managed, followed] = await Promise.all([
    // Alertes de niveaux pour les RECOMMANDATIONS uniquement : les signaux
    // d'observation ne doivent rien envoyer.
    prisma.setup.findMany({
      where: { state: { in: ["SIGNALED", "ACTIVE"] }, recommended: true },
    }),
    prisma.notificationChannel.findMany({
      where: { enabled: true },
      select: { userId: true },
    }),
    prisma.alertRule.findMany({
      where: { params: { path: ["managedBy"], equals: "setups" } },
      select: { id: true, userId: true, params: true },
    }),
    // Un signal suivi par un plan ouvert : le plan porte ses propres sorties
    prisma.tradePlan.findMany({
      where: { state: "OPEN", origin: "SETUP" },
      select: { userId: true, originId: true },
    }),
  ]);
  const userIds = [...new Set(channels.map((c) => c.userId))];
  const followedKeys = new Set(followed.map((p) => `${p.userId}|${p.originId}`));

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
      if (followedKeys.has(`${userId}|${setup.id}`)) continue;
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

/** Nombre d'envois aboutis (un par canal et par utilisateur). */
async function notifyUsers(text: string): Promise<number> {
  const channels = await prisma.notificationChannel.findMany({
    where: { enabled: true },
    select: { userId: true },
  });
  const userIds = [...new Set(channels.map((c) => c.userId))];
  let delivered = 0;
  for (const userId of userIds) {
    const deliveries = await dispatchToUser(userId, { telegram: true, discord: true }, text, "signals");
    delivered += Object.values(deliveries).filter((d) => d.ok).length;
  }
  return delivered;
}

/**
 * Notifie une recommandation et la date comme notifiée SEULEMENT si un envoi
 * a abouti : un envoi en échec ne lève pas d'erreur, il se lit dans le résultat.
 */
async function notifyRecommendation(setup: Setup): Promise<void> {
  if ((await notifyUsers(buildMessage(setup))) === 0) {
    throw new Error("aucun envoi abouti");
  }
  await prisma.setup.update({
    where: { id: setup.id },
    data: { notifiedAt: new Date() },
  });
}

function entryLine(setup: Setup): string {
  const entry = Number(setup.entry);
  switch (setup.entryMode) {
    case "level_cross":
      return `Entrée au franchissement de ${entry} (valable ${setup.entryWindowDays} séances)`;
    case "signal_close":
      return `Entrée à la clôture (${entry})`;
    case "next_open_anchored":
      return `Entrée à l'ouverture de la prochaine séance (repère ${entry}, niveaux recalés sur l'ouverture réelle)`;
    default:
      return `Entrée à l'ouverture de la prochaine séance (repère ${entry})`;
  }
}

/** Message d'une recommandation, construit depuis la ligne en base (utilisable au retry). */
function buildMessage(setup: Setup): string {
  const label = RULE_BY_KEY.get(setup.strategy)?.label ?? setup.strategy;
  const action = setup.direction === "CALL" ? "Achat" : "Vente (ou achat de put)";
  const evidence = setup.evidence as unknown as Evidence | null;
  const lines = [
    `🎯 Recommandation — ${setup.symbol} · ${action}`,
    label,
    `${entryLine(setup)} · Stop ${Number(setup.stop)} · Objectif ${Number(setup.target1)}`,
    `Risque ${Number(setup.riskPct)} % du capital · sortie au plus tard après ${setup.timeStopDays} séances`,
    setup.optionAdvice,
  ];
  if (evidence) lines.push(formatEvidence(evidence));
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
    timings: {},
  };
  const lap = (phase: string, since: number): number => {
    const now = Date.now();
    summary.timings[phase] = (summary.timings[phase] ?? 0) + (now - since);
    return now;
  };
  let clock = Date.now();
  const today = dayOf(Date.now());

  // --- Verdicts de l'étude historique : seules les règles VALIDÉES recommandent
  let studies = await loadStudyMap();
  if (studies.size === 0) {
    // Première mise en service (ou table vidée) : on calcule l'étude tout de
    // suite plutôt que d'attendre le nightly — sans elle, rien n'est recommandé.
    try {
      const run = await runRuleStudies();
      summary.skips.push(
        `étude des règles calculée à la volée (${run.rules} règles, ${run.validated.length} validée(s))`
      );
      for (const line of run.errors) summary.errors.push(`étude des règles: ${line}`);
      studies = await loadStudyMap();
    } catch (e) {
      summary.errors.push(
        `étude des règles impossible — aucun signal ne peut être recommandé (${e instanceof Error ? e.message : e})`
      );
    }
  }
  const validated = [...studies.values()].filter((st) => st.verdict === "VALIDEE");
  // Un signal encore ouvert dont la règle vient d'être validée devient une
  // recommandation (cas de la mise en service, ou d'une règle qui fait ses preuves).
  for (const study of validated) {
    const promoted = await prisma.setup.updateMany({
      where: {
        strategy: study.key,
        recommended: false,
        state: { in: ["SIGNALED", "ACTIVE"] },
      },
      data: {
        recommended: true,
        evidence: evidenceOf(study) as unknown as Prisma.InputJsonValue,
      },
    });
    if (promoted.count > 0) {
      summary.skips.push(`${study.key}: ${promoted.count} signal(s) ouvert(s) promu(s) en recommandation`);
    }
  }

  clock = lap("etude", clock);

  // --- Données fraîches par symbole (fail-loud sur chaque manque)
  const barsBySymbol = new Map<string, Bar[]>();
  for (const { symbol } of RULES_UNIVERSE) {
    const bars = await fetchDailyBars(symbol);
    if (bars) barsBySymbol.set(symbol, bars);
    else summary.errors.push(`${symbol}: bougies Yahoo indisponibles`);
  }
  clock = lap("bougies", clock);

  // --- 1. Mesure des setups ouverts (tourne aussi les jours fériés — elle ne
  // consomme que des bougies closes) + retry des notifications perdues
  await measureOpenSetups(barsBySymbol, summary);
  await retryPendingNotifications(summary);
  clock = lap("mesure", clock);

  // --- 2. Évaluation des stratégies
  const quietCutoff = new Date(
    Date.now() - QUIET_DAYS_AFTER_RESOLUTION * 24 * 60 * 60 * 1000
  );

  for (const { symbol, etf } of RULES_UNIVERSE) {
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

    clock = Date.now();
    const quote = await fetchQuote({ kind: "STK", symbol });
    clock = lap("cotations", clock);
    if (!quote) {
      summary.errors.push(`${symbol}: cours live indisponible`);
      continue;
    }
    // Analyse options : ETF seulement (fetch Yahoo fragile, cache 30 min)
    const options = etf ? await getOptionsAnalysis(symbol) : null;
    // IV rank depuis l'historique nightly — null tant que < 60 séances
    const ivRank = etf ? (await ivRankFor(symbol))?.rank ?? null : null;
    clock = lap("options", clock);
    const earnings = etf
      ? { known: true, date: null }
      : await getNextEarnings(symbol);
    clock = lap("resultats", clock);

    for (const { key, fn } of ALL_RULES) {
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

      const study = studies.get(key);
      const recommended = study?.verdict === "VALIDEE";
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
            recommended,
            evidence: study
              ? (evidenceOf(study) as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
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

      summary.created.push(
        `${symbol} ${key} ${result.direction}${recommended ? " · RECOMMANDATION" : " · observation"}`
      );
      // Issues multi-horizons unifiées (labo) — complément du suivi stop/target
      // en R ; un échec ici ne doit pas bloquer la notification.
      try {
        await registerSignal(
          {
            source: "SETUPS",
            signalId: created.id,
            symbol,
            strategyKey: key,
            strategyVersion:
              result.entryMode === "level_cross" || result.entryMode === "signal_close"
                ? 1
                : NEXT_OPEN_OUTCOME_VERSION,
            direction: result.direction === "CALL" ? 1 : -1,
            detectedAt: Date.now(),
            entry:
              result.entryMode === "level_cross"
                ? {
                    kind: "level_cross",
                    level: result.entry,
                    windowDays: result.entryWindowDays,
                  }
                : {
                    kind:
                      result.entryMode === "signal_close" ? "signal_close" : "next_session_open",
                  },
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
      if (!recommended) continue; // observation : enregistré et suivi, jamais notifié
      try {
        await notifyRecommendation(created);
      } catch (e) {
        // notifiedAt reste null → re-tenté au prochain run (retryPending…)
        summary.errors.push(
          `${symbol} ${key}: notification échouée, re-tentée au prochain run (${e instanceof Error ? e.message : e})`
        );
      }
    }
    clock = lap("regles", clock);
  }

  // --- 3. Alertes de niveaux temps réel sur les setups ouverts
  clock = Date.now();
  try {
    await syncLevelAlerts(summary);
  } catch (e) {
    summary.errors.push(
      `synchronisation des alertes de niveaux échouée (${e instanceof Error ? e.message : e})`
    );
  }
  lap("alertes", clock);

  // Fail-loud : les manques se voient dans les logs serveur ET la réponse cron
  for (const line of [...summary.skips, ...summary.errors]) {
    console.warn(`[setups] ${line}`);
  }
  return summary;
}
