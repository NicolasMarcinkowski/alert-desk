/**
 * Idées IA — auteurs possibles des idées (PUR).
 *
 * Deux modèles peuvent proposer chaque matin, chacun son passage : Claude
 * (par l'API, ou par Claude Code sur un abonnement) et Codex (par sa ligne de
 * commande, sur un abonnement). Leurs idées se mesurent sous deux clés
 * distinctes, pour les comparer dans le Laboratoire.
 */

export const IDEA_PROVIDERS = ["claude", "codex"] as const;
export type IdeaProvider = (typeof IDEA_PROVIDERS)[number];

export const PROVIDER_LABELS: Record<IdeaProvider, string> = {
  claude: "Claude",
  codex: "Codex",
};

export function isIdeaProvider(value: unknown): value is IdeaProvider {
  return IDEA_PROVIDERS.includes(value as IdeaProvider);
}

/** Clé de stratégie dans la mesure des issues — jamais renommée. */
export function strategyKey(provider: IdeaProvider): string {
  return `idee_ia_${provider}`;
}
