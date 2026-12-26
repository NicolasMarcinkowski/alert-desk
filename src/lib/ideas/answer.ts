/**
 * Idées IA — réponse d'un modèle reçue de l'extérieur (PUR, sans dépendance).
 *
 * Quand le modèle tourne hors de l'app (lanceur `infra/ai-runner`, sur un
 * abonnement Claude ou ChatGPT), sa réponse arrive par la route admin. Elle a
 * la même forme que la sortie structurée du mode API (`model.ts`) : le schéma
 * ci-dessous est donné tel quel aux lignes de commande, et `parseAnswer`
 * refuse tout ce qui n'y entre pas. Le contrôle des idées elles-mêmes reste
 * celui de `validate.ts`.
 */

import type { ProposedIdea } from "./validate";

export const ANSWER_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "ideas"],
  properties: {
    summary: { type: "string" },
    ideas: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "symbol",
          "direction",
          "entryLevel",
          "targetSpot",
          "stopSpot",
          "validDays",
          "thesis",
        ],
        properties: {
          symbol: { type: "string" },
          direction: { type: "string", enum: ["CALL", "PUT"] },
          entryLevel: { type: "number" },
          targetSpot: { type: "number" },
          stopSpot: { type: "number" },
          validDays: { type: "number" },
          thesis: { type: "string" },
        },
      },
    },
  },
} as const;

export interface ModelAnswer {
  summary: string;
  ideas: ProposedIdea[];
}

const MAX_IDEAS = 20;
const MAX_TEXT = 2_000;

const text = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_TEXT;

/** Réponse conforme au schéma, sinon `null`. */
export function parseAnswer(value: unknown): ModelAnswer | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { summary, ideas } = value as { summary?: unknown; ideas?: unknown };
  if (!text(summary) || !Array.isArray(ideas) || ideas.length > MAX_IDEAS) return null;
  const out: ProposedIdea[] = [];
  for (const raw of ideas) {
    if (!raw || typeof raw !== "object") return null;
    const i = raw as Record<string, unknown>;
    if (
      !text(i.symbol) ||
      (i.direction !== "CALL" && i.direction !== "PUT") ||
      typeof i.entryLevel !== "number" ||
      typeof i.targetSpot !== "number" ||
      typeof i.stopSpot !== "number" ||
      typeof i.validDays !== "number" ||
      !text(i.thesis)
    ) {
      return null;
    }
    out.push({
      symbol: i.symbol,
      direction: i.direction,
      entryLevel: i.entryLevel,
      targetSpot: i.targetSpot,
      stopSpot: i.stopSpot,
      validDays: i.validDays,
      thesis: i.thesis,
    });
  }
  return { summary, ideas: out };
}
