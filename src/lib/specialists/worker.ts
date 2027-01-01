/**
 * Spécialistes par titre — moteur du pilote (serveur).
 *
 * Un minuteur du processus, démarré par `instrumentation.ts` seulement si le
 * pilote est allumé (`SPECIALISTS_ENABLED=1`). En séance il passe toutes les
 * cinq secondes : mémoire par action, prise en charge des nouveaux signaux du
 * Radar, clôture des tâches hors délai. Il ne fait JAMAIS d'appel de modèle :
 * en mode réel les tâches attendent le lanceur sur abonnement, en simulation
 * un faux modèle interne les sert.
 *
 * Le Radar ne dépend pas de lui : il ne fait que lire ce que le Radar a déjà
 * écrit, et son arrêt ou sa panne ne change ni les signaux ni les
 * notifications existantes.
 */

import { isTradingDay } from "@/lib/ideas/calendar";
import type { IdeaProvider } from "@/lib/ideas/providers";
import type { EarningsInfo } from "@/lib/marketdata/earnings";
import { nyDay, nyMinute, SESSION_OPEN_MINUTE, sessionCloseMinute } from "@/lib/marketdata/ny-time";
import { recordContact } from "@/lib/ops/heartbeat";
import { PROMPT_VERSION, PROTOCOL, switches } from "./protocol";
import { defaultModel, SIMULATED_MODEL, type SimulatedModel } from "./simulator";
import {
  claimTask,
  collectEarnings,
  collectNews,
  depositAnswer,
  depositFailure,
  intake,
  memory,
  purgeMemory,
  sweep,
} from "./store";

export const WORKER_JOB = "specialists:worker";
const TICK_MS = 5_000;
const IDLE_TICK_MS = 60_000;
const BEAT_MS = 60_000;

/** La séance est-elle ouverte (ou close depuis moins de cinq minutes) ? */
export function inSession(now: number): boolean {
  const day = nyDay(now);
  if (!isTradingDay(day)) return false;
  const minute = nyMinute(now);
  return minute >= SESSION_OPEN_MINUTE && minute <= sessionCloseMinute(day) + 5;
}

/** Dernière demi-heure de la séance : la fenêtre de travail du scanner de clôture. */
export function nearClose(now: number): boolean {
  const day = nyDay(now);
  if (!isTradingDay(day)) return false;
  const left = sessionCloseMinute(day) - nyMinute(now);
  return left >= 0 && left <= 30;
}

/**
 * Un pas du faux modèle : rend les appels arrivés à terme, puis réserve des
 * tâches tant qu'il reste des places. Les appels en cours ne vivent que dans
 * la mémoire du processus — après un redémarrage ils finissent « appel sans
 * réponse », exactement comme un vrai lanceur coupé.
 */
export async function simulateStep(
  now: number,
  providers: readonly IdeaProvider[],
  options: { model?: SimulatedModel; slots?: number } = {}
): Promise<{ delivered: number; started: number }> {
  const running = memory().simulated;
  const model = options.model ?? defaultModel;
  let delivered = 0;
  for (const run of [...running.values()].filter((r) => r.dueAt <= now)) {
    running.delete(run.attempt);
    const deposit = {
      task: run.task,
      attempt: run.attempt,
      provider: run.provider,
      promptVersion: PROMPT_VERSION,
      model: SIMULATED_MODEL,
    };
    const { outcome } = run.call;
    if (outcome.kind === "answer") {
      await depositAnswer({ ...deposit, answer: outcome.answer, inputTokens: null, outputTokens: null }, now);
    } else if (outcome.kind === "failure") {
      await depositFailure({ ...deposit, error: outcome.error }, now);
    } else {
      continue;
    }
    delivered++;
  }
  let started = 0;
  for (const provider of providers) {
    for (;;) {
      const claim = await claimTask(provider, now, {
        simulated: true,
        slots: options.slots ?? PROTOCOL.slots.simulate,
      });
      if (claim.status !== "claimed") break;
      const call = model({ provider, symbol: claim.symbol, task: claim.task });
      running.set(claim.attempt, {
        task: claim.task,
        attempt: claim.attempt,
        provider,
        dueAt: now + call.delayMs,
        call,
      });
      started++;
    }
  }
  return { delivered, started };
}

export interface TickSummary {
  mode: string;
  reads: number;
  facts: number;
  admitted: number;
  excluded: number;
  deferred: number;
  expired: number;
  lost: number;
}

/**
 * Un passage du pilote. Chaque étape est isolée : une mémoire illisible
 * n'empêche pas de prendre en charge un signal, et rien ici ne remonte
 * jusqu'au Radar ou au moteur.
 */
export async function tick(
  now = Date.now(),
  options: {
    model?: SimulatedModel;
    slots?: number;
    /** Lecture du calendrier des résultats : une fonction est attendue avant de poursuivre, `null` la saute */
    earnings?: ((symbol: string) => Promise<EarningsInfo>) | null;
  } = {}
): Promise<TickSummary> {
  const sw = switches();
  const summary: TickSummary = {
    mode: sw.mode,
    reads: 0,
    facts: 0,
    admitted: 0,
    excluded: 0,
    deferred: 0,
    expired: 0,
    lost: 0,
  };
  if (sw.mode === "off") return summary;
  const step = async (label: string, work: () => Promise<Partial<TickSummary>>) => {
    try {
      Object.assign(summary, await work());
    } catch (e) {
      console.warn(`[specialistes] ${label}`, e instanceof Error ? e.message : e);
    }
  };
  await step("mémoire", () => collectNews(now));
  // Hors du chemin des avis : le calendrier des résultats a son propre débit, partagé avec le
  // scanner de clôture — on le lui laisse pendant la dernière demi-heure de séance
  if (options.earnings === undefined) {
    if (!nearClose(now)) void collectEarnings(now).catch(() => {});
  }
  else if (options.earnings) {
    const read = options.earnings;
    await step("résultats", async () => {
      await collectEarnings(now, read);
      return {};
    });
  }
  if (sw.mode === "simulate" || sw.mode === "live") {
    const mode = sw.mode;
    await step("prise en charge", () => intake(now, mode, sw.providers));
    await step("balayage", () => sweep(now));
    if (mode === "simulate") {
      await step("simulation", async () => {
        await simulateStep(now, sw.providers, options);
        return {};
      });
    }
  }
  const state = memory();
  const today = nyDay(now);
  if (state.lastPurgeDay !== today) {
    state.lastPurgeDay = today;
    await step("purge", async () => {
      await purgeMemory(now);
      return {};
    });
  }
  if (now - state.lastBeatAt >= BEAT_MS) {
    state.lastBeatAt = now;
    await recordContact(WORKER_JOB, new Date(now), { mode: sw.mode, providers: sw.providers });
  }
  return summary;
}

/** Démarre le minuteur si le pilote est allumé. Sans effet sinon, et sans effet une seconde fois. */
export function startSpecialists(): void {
  const state = memory();
  if (state.timer || switches().mode === "off") return;
  const cycle = async () => {
    try {
      await tick();
    } catch (e) {
      console.warn("[specialistes] passage interrompu", e instanceof Error ? e.message : e);
    } finally {
      state.timer = setTimeout(cycle, inSession(Date.now()) ? TICK_MS : IDLE_TICK_MS);
    }
  };
  state.timer = setTimeout(cycle, 15_000);
  console.log(`[specialistes] pilote démarré (${switches().mode})`);
}
