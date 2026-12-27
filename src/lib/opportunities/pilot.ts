import type { Detection } from "./detector";
import { analysisBody, prepareReview, requestReview, type Review } from "./analysis";
import type { News } from "./news";

export const REVIEW_MS = 8_000;
export type Mode = "local" | "review" | "compare";

function limit(value: string | undefined) {
  if (value === undefined) return 0;
  return /^\d{1,4}$/.test(value) && Number(value) <= 5000 ? Number(value) : 0;
}

// La clé seule, une faute de frappe ou une option de l'ancien pilote ne valent pas activation.
export function pilotConfig(env: Record<string, string | undefined>) {
  const requested = env.OPPORTUNITIES_AI_MODE;
  const daily = limit(env.OPPORTUNITIES_AI_DAILY_LIMIT);
  const monthly = limit(env.OPPORTUNITIES_AI_MONTHLY_LIMIT);
  const mode: Mode = daily && monthly && env.OPPORTUNITIES_OPENAI_KEY?.trim() &&
    (requested === "review" || requested === "compare") ? requested : "local";
  return { mode, daily, monthly };
}

export function reviewPlan(mode: Mode, detection: Detection, personal: boolean, consent: boolean, news: News[]) {
  if (mode === "local" || (personal && !consent)) return { state: "OFF" as const };
  if (!personal && detection.filterPassed !== true) return { state: "SKIPPED" as const };
  const { body, count } = prepareReview(detection, news);
  // Un témoin n'est comparable que si le premier modèle reçoit bien le contexte.
  if (!body || (news.length && !count)) return { state: "ERROR" as const };
  const control = mode === "compare" && !personal && count ? analysisBody(detection, []) : null;
  return { state: "PENDING" as const, body, control, count };
}

export type Answer = {
  state: "DONE" | "ERROR" | "LATE";
  review: Review | null;
  receivedAt: number;
};

export async function ask(body: string, key: string, detectedAt: number): Promise<Answer> {
  const remaining = detectedAt + REVIEW_MS - Date.now();
  if (remaining <= 0) return { state: "LATE", review: null, receivedAt: Date.now() };
  const signal = AbortSignal.timeout(remaining);
  const review = await requestReview(body, key, signal).catch(() => null);
  const receivedAt = Date.now();
  if (signal.aborted || receivedAt - detectedAt >= REVIEW_MS) {
    return { state: "LATE", review: null, receivedAt };
  }
  return { state: review ? "DONE" : "ERROR", review, receivedAt };
}
