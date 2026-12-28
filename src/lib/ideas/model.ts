/**
 * Idées IA — appel du modèle (Claude, SDK officiel). Seul fichier qui parle à
 * l'API : le reste du lot reçoit `proposeIdeas` en paramètre et se teste avec
 * une réponse factice.
 *
 * Clé lue dans `ANTHROPIC_API_KEY` par le SDK ; modèle `IDEAS_MODEL` sinon
 * `DEFAULT_MODEL`. Sortie structurée (le modèle rend un objet conforme au
 * schéma) ; si la demande est déclinée par les protections du modèle, l'API la
 * rejoue d'elle-même sur son modèle de repli (`fallbacks: "default"`).
 */

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { ProposedClose, ProposedOpen } from "@/lib/paper/rules";
import type { ProposedIdea } from "./validate";

export const DEFAULT_MODEL = "claude-opus-5-5";

export function ideasModel(): string {
  return process.env.IDEAS_MODEL?.trim() || DEFAULT_MODEL;
}

const Output = z.object({
  summary: z.string(),
  ideas: z.array(
    z.object({
      symbol: z.string(),
      direction: z.enum(["CALL", "PUT"]),
      entryLevel: z.number(),
      targetSpot: z.number(),
      stopSpot: z.number(),
      validDays: z.number(),
      thesis: z.string(),
    })
  ),
});

export type ModelResult =
  | {
      kind: "ok";
      summary: string;
      ideas: ProposedIdea[];
      /** Ordres du portefeuille simulé (lanceur externe seulement : le mode API n'en demande pas) */
      opens?: ProposedOpen[];
      closes?: ProposedClose[];
      /** Modèle qui a réellement répondu (celui de repli, le cas échéant) */
      model: string;
      inputTokens: number;
      outputTokens: number;
    }
  | { kind: "refused"; detail: string; model: string };

export type ProposeIdeas = (system: string, user: string) => Promise<ModelResult>;

export const proposeIdeas: ProposeIdeas = async (system, user) => {
  // TypeScript : délai en millisecondes. Une seule relance, le passage est quotidien.
  const client = new Anthropic({ timeout: 180_000, maxRetries: 1 });
  let response;
  try {
    response = await client.beta.messages.parse({
      model: ideasModel(),
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system,
      messages: [{ role: "user", content: user }],
      output_config: { effort: "medium", format: betaZodOutputFormat(Output) },
    });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      throw new Error("clé ANTHROPIC_API_KEY refusée par l'API");
    }
    if (error instanceof Anthropic.RateLimitError) {
      throw new Error("limite de débit de l'API atteinte");
    }
    if (error instanceof Anthropic.APIConnectionError) {
      throw new Error("API du modèle injoignable");
    }
    if (error instanceof Anthropic.APIError) {
      throw new Error(`erreur de l'API du modèle (HTTP ${error.status ?? "?"})`);
    }
    throw error;
  }

  if (response.stop_reason === "refusal") {
    const details = response.stop_details;
    return {
      kind: "refused",
      detail: (details?.type === "refusal" ? details.category : null) ?? "sans motif",
      model: response.model,
    };
  }
  if (response.stop_reason === "max_tokens" || !response.parsed_output) {
    throw new Error("réponse du modèle incomplète ou illisible");
  }
  return {
    kind: "ok",
    summary: response.parsed_output.summary,
    ideas: response.parsed_output.ideas,
    model: response.model,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  };
};
