/**
 * Routage des notifications Discord par catégorie — PUR (aucune I/O).
 *
 * Chaque message porte une CATÉGORIE fournie par le code qui l'envoie ; le
 * texte n'est jamais analysé pour deviner où l'envoyer. Par catégorie,
 * l'utilisateur choisit : le salon par défaut (le webhook d'avant, sans rien
 * ressaisir), un salon dédié, ou le silence. Sans choix enregistré, c'est le
 * salon par défaut — le comportement d'avant ce lot.
 *
 * Une destination en panne, illisible ou supprimée est un ÉCHEC d'envoi :
 * jamais un message n'est redirigé vers un autre salon, privé ou non.
 * Telegram n'a qu'un chat par utilisateur et n'est pas concerné.
 *
 * Contrôlé dans test/checks/check-notify-routing.ts.
 */

import type { SendResult } from "./outcome";

export const CATEGORIES = [
  {
    key: "alerts",
    label: "Alertes personnelles et plans",
    private: true,
    events: "Mes alertes de prix, d’indicateur et d’options ; sorties et date limite de mes plans suivis.",
  },
  {
    key: "brief",
    label: "Brief du matin",
    private: true,
    events: "Plans ouverts, échéances proches et risque engagé, chaque jour de séance.",
  },
  {
    key: "signals",
    label: "Signaux",
    private: false,
    events: "Recommandations des règles validées et niveaux des signaux.",
  },
  {
    key: "ideas",
    label: "Idées IA",
    private: false,
    events: "Entrées des idées IA à l’essai, suivi Discord des achats et sorties simulés des idées et portefeuilles, bilan du soir.",
  },
  {
    key: "opportunities",
    label: "Opportunités",
    private: false,
    events: "Cassures publiques confirmées après une minute.",
  },
  {
    key: "radar",
    label: "Radar",
    private: false,
    events: "Signaux Radar et suivi Discord des contrats simulés pendant une heure.",
  },
] as const;

export type Category = (typeof CATEGORIES)[number]["key"];

/** Catégories qui montrent des alertes privées, du risque ou des positions. */
export const PRIVATE: ReadonlySet<Category> = new Set(
  CATEGORIES.filter((c) => c.private).map((c) => c.key)
);

export function isCategory(value: unknown): value is Category {
  return CATEGORIES.some((c) => c.key === value);
}

/** Catégorie d'une alerte d'après ce qui gère sa règle (`params.managedBy`). */
export function categoryOfRule(managedBy: string | undefined): Category {
  if (managedBy === "ideas") return "ideas";
  if (managedBy === "setups") return "signals";
  return "alerts"; // alertes créées à la main et sorties des plans suivis
}

export type RouteMode = "DEFAULT" | "DEDICATED" | "OFF";
export interface Route {
  mode: RouteMode;
  destinationId: string | null;
}

/** Destination déchiffrée (chat Telegram, URL de webhook Discord), ou raison de son illisibilité. */
export type ChannelTarget = { target: string } | { error: string };

export type DiscordTarget =
  | { kind: "send"; target: string }
  /** Catégorie désactivée : silence, ce n'est pas un échec */
  | { kind: "off" }
  /** Aucun salon par défaut configuré */
  | { kind: "none" }
  /** Destination illisible ou disparue : l'envoi échoue, il ne va nulle part ailleurs */
  | { kind: "error"; error: string };

/** Où part un message Discord de cette catégorie. Aucun repli d'un salon vers un autre. */
export function discordTarget(
  route: Route | undefined,
  defaultChannel: ChannelTarget | undefined,
  destinations: ReadonlyMap<string, ChannelTarget>
): DiscordTarget {
  if (route?.mode === "OFF") return { kind: "off" };
  if (route?.mode === "DEDICATED") {
    const dedicated = route.destinationId ? destinations.get(route.destinationId) : undefined;
    if (!dedicated) return { kind: "error", error: "salon dédié introuvable" };
    return "error" in dedicated ? { kind: "error", error: dedicated.error } : { kind: "send", target: dedicated.target };
  }
  if (!defaultChannel) return { kind: "none" };
  return "error" in defaultChannel
    ? { kind: "error", error: defaultChannel.error }
    : { kind: "send", target: defaultChannel.target };
}

// ── Saisie ───────────────────────────────────────────────────

export const MAX_DESTINATIONS = 10;
const MAX_LABEL = 40;
const WEBHOOK = /^https:\/\/discord\.com\/api\/webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,120}$/;

/** Nom d'un salon : court, sans adresse dedans (il est affiché, l'URL ne l'est jamais). */
export function validLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value.trim().replace(/\s+/g, " ");
  return label.length >= 1 && label.length <= MAX_LABEL && !/https?:|\/\//i.test(label) ? label : null;
}

export function validWebhook(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const url = value.trim();
  return url.length <= 300 && WEBHOOK.test(url) ? url : null;
}

export type RouteChange =
  | { ok: true; category: Category; mode: RouteMode; destinationId: string | null }
  | { ok: false; error: string };

/**
 * Contrôle d'un changement de destination. `owned` : les salons de CET
 * utilisateur — un identifiant qui n'y est pas est refusé de la même façon,
 * qu'il appartienne à quelqu'un d'autre ou à personne. Une catégorie privée
 * ne part vers un salon dédié qu'avec une confirmation explicite.
 */
export function routeChange(
  input: { category?: unknown; mode?: unknown; destinationId?: unknown; acknowledged?: unknown },
  owned: ReadonlySet<string>
): RouteChange {
  if (!isCategory(input.category)) return { ok: false, error: "catégorie inconnue" };
  const { category, mode } = input;
  if (mode === "DEFAULT" || mode === "OFF") return { ok: true, category, mode, destinationId: null };
  if (mode !== "DEDICATED") return { ok: false, error: "destination : salon par défaut, salon dédié ou désactivé" };
  if (typeof input.destinationId !== "string" || !owned.has(input.destinationId)) {
    return { ok: false, error: "salon inconnu" };
  }
  if (PRIVATE.has(category) && input.acknowledged !== true) {
    return {
      ok: false,
      error: "confirmation requise : ce salon recevra des alertes privées, du risque ou des positions",
    };
  }
  return { ok: true, category, mode, destinationId: input.destinationId };
}

/** Résultat d'un essai, dit sans URL ni message brut du service. */
export function testOutcome(result: SendResult): { ok: boolean; text: string } {
  if (result.ok) return { ok: true, text: "Accepté par Discord" };
  if (result.status === 404) return { ok: false, text: "Webhook introuvable : il a peut-être été supprimé dans Discord" };
  if (result.status === 401 || result.status === 403) return { ok: false, text: "Webhook refusé par Discord" };
  if (result.status === 429) return { ok: false, text: "Discord limite les envois : réessaie dans un instant" };
  if (result.uncertain) return { ok: false, text: "Pas de réponse confirmée de Discord" };
  if (result.status !== undefined) return { ok: false, text: `Échec (HTTP ${result.status})` };
  return { ok: false, text: "Discord injoignable" };
}
