/**
 * Spécialistes par titre — protocole du pilote (PUR).
 *
 * Un « spécialiste » est un modèle (Claude ou Codex) interrogé sur UN titre, au
 * moment où le Radar vient d'y retenir un signal, avec le dossier du titre figé
 * à cet instant. Question unique et mesurable : suivre ou passer ce signal
 * pendant une heure. Le pilote tourne à côté du Radar et des idées du matin :
 * il ne notifie personne, ne touche à aucun portefeuille et ne change aucune
 * statistique existante.
 *
 * Les chiffres ci-dessous sont FIGÉS avant le premier appel réel. Les retoucher
 * après avoir vu des résultats invalide la comparaison : toute retouche
 * incrémente `PROTOCOL_VERSION` (sélection, délais, plafonds, contenu du
 * dossier) ou `PROMPT_VERSION` (consigne et contrôle de la réponse), et la
 * mesure repart de zéro sous la nouvelle version. Il en va de même quand la
 * version du Radar (`strategyVersion`) ou celle de la mesure des issues
 * (`EXECUTION_VERSION`) change : la population ou la référence n'est plus la
 * même, `PROTOCOL_VERSION` doit monter avec elles.
 */

import { IDEA_PROVIDERS, type IdeaProvider } from "@/lib/ideas/providers";

export const PROTOCOL_VERSION = 1;
export const PROMPT_VERSION = 1;

export const PROTOCOL = {
  /** Horizon jugé : celui de l'issue Radar à laquelle l'avis est comparé */
  horizon: "1h",
  /** Un avis compte s'il est validé dans ce délai après la détection ET avant l'ouverture de la bougie d'entrée */
  deadlineMs: 90_000,
  /** Durée maximale d'un appel de modèle */
  callTimeoutMs: 60_000,
  /** Sous ce délai restant, un appel ne peut plus aboutir à temps : il n'est pas lancé */
  minLeadMs: 10_000,
  /** Marge de transport ajoutée au bail d'un appel */
  leaseGraceMs: 5_000,
  /** Appels réels : un événement par tiers de la fenêtre utile, donc trois par séance */
  tiers: 3,
  callsPerProviderPerDay: 3,
  callsPerProviderPerMonth: 30,
  /** Un second signal du même titre dans l'heure est journalisé et écarté, même en sens inverse */
  sameSymbolGapMs: 3_600_000,
  /** Places par auteur : une en réel, deux sur simulateur */
  slots: { live: 1, simulate: 2 },
  maxBriefChars: 6_000,
  maxAnswerChars: 500,
  /** Actualités montrées : les plus récentes, publiées ET observées avant la détection */
  news: { windowMs: 72 * 3_600_000, max: 6, titleChars: 180 },
  /** Au-delà, le dernier relevé d'actualités est trop vieux pour dire « aucun article » */
  newsStaleMs: 600_000,
  /** Idem pour la date des résultats, relevée une fois par jour (quatre jours couvrent un long week-end) */
  earningsStaleMs: 4 * 86_400_000,
  /** Bougies de 5 min terminées montrées au modèle */
  bars: 12,
  /** Mémoire des actualités : métadonnées et titres, sur 30 jours glissants */
  retentionDays: 30,
  /** Fenêtre de recouvrement du lecteur : un redémarrage ne rattrape que ce qui est encore éligible */
  lookbackMs: 10 * 60_000,
  /** Premier bilan exploratoire : pas avant ces effectifs */
  review: { sessions: 30, commonEvents: 60, coverage: 0.9 },
} as const;

/**
 * Jusqu'où va le pilote :
 *  - off      : rien — ni collecte, ni dossier, ni tâche, ni appel ;
 *  - collect  : la mémoire par titre se remplit, rien d'autre ;
 *  - simulate : dossiers et tâches, servis par un faux modèle interne (aucun appel) ;
 *  - live     : dossiers et tâches, servis par le lanceur sur abonnement.
 */
export type PilotMode = "off" | "collect" | "simulate" | "live";

export interface Switches {
  mode: PilotMode;
  /** Auteurs interrogés — en retirer un le coupe sans toucher à l'autre */
  providers: IdeaProvider[];
  /** Adresses autorisées à voir l'écran du pilote (aucune par défaut) */
  viewers: string[];
  /** Le lanceur a-t-il son jeton ? Sans lui, aucune tâche ne peut être réservée de l'extérieur */
  runner: boolean;
}

/**
 * Interrupteurs lus dans l'environnement. Tout est coupé par défaut, en
 * production comme ailleurs : `SPECIALISTS_ENABLED=1` est l'interrupteur
 * maître, `SPECIALISTS_MODE` dit jusqu'où aller (`collect` s'il est absent).
 * Une valeur inconnue coupe tout plutôt que d'ouvrir un mode par erreur.
 */
export function switches(env: Record<string, string | undefined> = process.env): Switches {
  const list = (value: string | undefined) =>
    (value ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  const raw = (env.SPECIALISTS_MODE ?? "").trim().toLowerCase();
  const wanted: PilotMode =
    raw === "" ? "collect" : raw === "collect" || raw === "simulate" || raw === "live" ? raw : "off";
  return {
    mode: env.SPECIALISTS_ENABLED === "1" ? wanted : "off",
    providers:
      env.SPECIALISTS_PROVIDERS === undefined
        ? [...IDEA_PROVIDERS]
        : IDEA_PROVIDERS.filter((p) => list(env.SPECIALISTS_PROVIDERS).includes(p)),
    viewers: list(env.SPECIALISTS_VIEWERS),
    runner: Boolean(env.SPECIALISTS_RUNNER_TOKEN),
  };
}

export const MODE_LABELS: Record<PilotMode, string> = {
  off: "coupé",
  collect: "mémoire seule",
  simulate: "simulation, aucun modèle appelé",
  live: "appels réels",
};
