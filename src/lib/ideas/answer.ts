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

import { MONEYNESS, type Moneyness, type ProposedClose, type ProposedOpen } from "@/lib/paper/rules";
import type { ProposedIdea } from "./validate";

export const ANSWER_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "ideas", "opens", "closes"],
  properties: {
    summary: { type: "string" },
    // Portefeuille simulé (lib/paper) : achats d'options et reventes demandés
    opens: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "symbol",
          "right",
          "expiryDays",
          "moneyness",
          "contracts",
          "stopSpot",
          "targetSpot",
          "exitDays",
          "reason",
        ],
        properties: {
          symbol: { type: "string" },
          right: { type: "string", enum: ["CALL", "PUT"] },
          expiryDays: { type: "number" },
          moneyness: { type: "string", enum: ["ITM1", "ATM", "OTM1", "OTM2"] },
          contracts: { type: "number" },
          stopSpot: { type: "number" },
          targetSpot: { type: "number" },
          exitDays: { type: "number" },
          reason: { type: "string" },
        },
      },
    },
    closes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["position", "reason"],
        properties: {
          position: { type: "string" },
          reason: { type: "string" },
        },
      },
    },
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
  /** Ordres du portefeuille simulé — listes vides si la réponse n'en porte pas */
  opens: ProposedOpen[];
  closes: ProposedClose[];
}

const MAX_IDEAS = 20;
const MAX_ORDERS = 20;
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
  const orders = parseOrders(value as Record<string, unknown>);
  return orders ? { summary, ideas: out, ...orders } : null;
}

/** Les deux listes d'ordres : absentes = vides, présentes = conformes au schéma, sinon `null`. */
function parseOrders(
  value: Record<string, unknown>
): { opens: ProposedOpen[]; closes: ProposedClose[] } | null {
  const rawOpens = value.opens ?? [];
  const rawCloses = value.closes ?? [];
  if (
    !Array.isArray(rawOpens) ||
    !Array.isArray(rawCloses) ||
    rawOpens.length > MAX_ORDERS ||
    rawCloses.length > MAX_ORDERS
  ) {
    return null;
  }
  const opens: ProposedOpen[] = [];
  for (const raw of rawOpens) {
    if (!raw || typeof raw !== "object") return null;
    const o = raw as Record<string, unknown>;
    if (
      !text(o.symbol) ||
      (o.right !== "CALL" && o.right !== "PUT") ||
      typeof o.expiryDays !== "number" ||
      !MONEYNESS.includes(o.moneyness as Moneyness) ||
      typeof o.contracts !== "number" ||
      typeof o.stopSpot !== "number" ||
      typeof o.targetSpot !== "number" ||
      typeof o.exitDays !== "number" ||
      !text(o.reason)
    ) {
      return null;
    }
    opens.push({
      symbol: o.symbol,
      right: o.right,
      expiryDays: o.expiryDays,
      moneyness: o.moneyness as Moneyness,
      contracts: o.contracts,
      stopSpot: o.stopSpot,
      targetSpot: o.targetSpot,
      exitDays: o.exitDays,
      reason: o.reason,
    });
  }
  const closes: ProposedClose[] = [];
  for (const raw of rawCloses) {
    if (!raw || typeof raw !== "object") return null;
    const c = raw as Record<string, unknown>;
    if (!text(c.position) || !text(c.reason)) return null;
    closes.push({ position: c.position, reason: c.reason });
  }
  return { opens, closes };
}
