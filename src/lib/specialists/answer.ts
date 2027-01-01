/**
 * Spécialistes par titre — contrôle de la réponse d'un auteur (PUR, sans dépendance).
 *
 * Le schéma ci-dessous est donné tel quel aux lignes de commande. Le serveur
 * fixe le titre, le sens et l'horizon : la réponse ne porte qu'une décision,
 * une phrase de justification, un risque contraire et les blocs du dossier
 * utilisés. Ce qui est MESURÉ est la décision ; le texte ne sert qu'à la lire.
 *
 * Deux sévérités, selon que la preuve est nette ou non :
 *  - REFUS de toute la réponse sur preuve nette — pas de décision lisible, un
 *    lien, un contrat écrit en code (symbole OCC, « 450C », prix d'exercice).
 *    Ces formes n'arrivent pas dans une phrase honnête : un refus est un
 *    incident technique, jamais une abstention ;
 *  - RETRAIT du seul texte sur soupçon — un ordre ou un niveau à viser, une
 *    option à traiter, un chiffre absent du dossier. Ces filtres lisent du
 *    français courant et se trompent parfois (« objectif de cours relevé ») :
 *    s'ils coûtaient l'avis, ils consommeraient des appels et biaiseraient
 *    l'échantillon vers les signaux sans actualité. La décision reste comptée,
 *    la phrase n'est ni gardée ni montrée.
 * Les blocs cités qui n'existent pas dans le dossier sont ignorés.
 */

export const ANSWER_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["decision", "reason", "risk", "facts"],
  properties: {
    decision: { type: "string", enum: ["SUIVRE", "PASSER"] },
    reason: { type: "string" },
    risk: { type: "string" },
    facts: { type: "array", items: { type: "string" } },
  },
} as const;

export type Decision = "SUIVRE" | "PASSER";

export interface Opinion {
  decision: Decision;
  /** null : texte absent ou retiré */
  reason: string | null;
  risk: string | null;
  /** Blocs du dossier cités, connus et sans doublon */
  facts: string[];
}

export type Refusal = "format" | "lien" | "contrat";

export const REFUSAL_LABELS: Record<Refusal, string> = {
  format: "réponse hors format",
  lien: "la réponse contient un lien",
  contrat: "la réponse désigne un contrat d'option",
};

export type Withheld = "ordre" | "option" | "chiffre";

export const WITHHELD_LABELS: Record<Withheld, string> = {
  ordre: "justification retirée : elle donnait un ordre ou un niveau à viser",
  option: "justification retirée : elle parlait d'une option à traiter",
  chiffre: "justification retirée : elle citait un chiffre absent du dossier",
};

export type AnswerCheck =
  | { ok: true; opinion: Opinion; withheld: Withheld | null }
  | { ok: false; refusal: Refusal };

/** Ce que le dossier autorise : blocs citables, valeurs chiffrées, et celles qui sont des pourcentages. */
export interface KnownFacts {
  ids: readonly string[];
  values: readonly number[];
  percents: readonly number[];
}

/** Longueur gardée par phrase (la consigne en demande 200) : au-delà, la phrase est coupée. */
const SENTENCE_MAX = 240;
const MAX_FACTS = 12;

// ── Preuves nettes : refus ───────────────────────────────────
const LINK = /https?:\/\/|(?<![\p{L}\p{Nd}])www\.|(?<![\p{L}\p{Nd}@])[\p{L}\p{Nd}-]+\.[a-z]{2,}\/\S/iu;
// En capitales seulement : « un score de 90 c'est élevé » n'est pas un contrat
const CONTRACT_CODE = /\b[A-Z]{1,6}\s?\d{6}[CP]\d{8}\b|\b\d+(?:[.,]\d+)?[CP]\b/;
const CONTRACT_TERM = /\bstrike\b|prix d[’']exercice/iu;

// ── Soupçons : retrait du texte ──────────────────────────────
const IMPERATIVE =
  /(?<!\p{L})(?:ach[eè]te|achetez|achetons|vends|vendez|vendons|shortez|shortons|renforcez|allégez|coupez|sortez|entrez)(?!\p{L})/iu;
const ORDER_NOUN =
  /\bordres? (?:d[’']achat|de vente|stop|limite|à cours limité)|\bstop[- ]loss\b|\btake[- ]profit\b|\bstop suiveur\b/iu;
// Un mot d'exécution suivi de près par un nombre : « cible 450 », « achat vers 438,96 », « couper à 437 »
const LEVEL =
  /(?<!\p{L})(?:objectif|cible|target|stop|sortie|sortir|entrée|entrer|vise|viser|visez|visons|couper|long|short|achat|vente|acheter|vendre)(?!\p{L})[^.;!?]{0,25}\p{Nd}/iu;
// Mesures d'options citées du dossier : ce ne sont pas des contrats
const QUOTED_MEASURES = /put\s?\/\s?call|murs? (?:de|des) (?:calls?|puts?)/giu;
const OPTION = /(?<!\p{L})(?:calls?|puts?)(?!\p{L})|options? (?:d[’']achat|de vente)/iu;
const NUMBER = /(\d+)(?:[.,](\d+))?(\s?%)?/g;

/** Un nombre écrit correspond-il à une valeur du dossier, à l'arrondi de son écriture près ? */
function written(value: number, decimals: number, allowed: readonly number[]): boolean {
  const text = value.toFixed(decimals);
  return allowed.some((a) => Number.isFinite(a) && Math.abs(a).toFixed(decimals) === text);
}

function strangeNumber(text: string, known: KnownFacts): boolean {
  // Un chiffre d'une autre écriture (que NFKC n'a pas ramené à 0-9) ne peut pas être comparé
  if (/[^\P{Nd}0-9]/u.test(text)) return true;
  for (const match of text.matchAll(NUMBER)) {
    const [, whole, fraction = "", percent] = match;
    // « 1 000 » se lit « 1 » puis « 000 » : un groupe de zéros n'est jamais une valeur du dossier
    if (whole.length > 1 && whole.startsWith("0")) return true;
    const value = Number(`${whole}.${fraction || "0"}`);
    if (!written(value, fraction.length, percent ? known.percents : known.values)) return true;
  }
  return false;
}

const tidy = (value: unknown): string =>
  typeof value === "string" ? value.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
const clip = (text: string): string => (text.length > SENTENCE_MAX ? text.slice(0, SENTENCE_MAX - 1) + "…" : text);

export function checkAnswer(raw: unknown, known: KnownFacts): AnswerCheck {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, refusal: "format" };
  const value = raw as Record<string, unknown>;
  const { decision } = value;
  if (decision !== "SUIVRE" && decision !== "PASSER") return { ok: false, refusal: "format" };
  // NFKC : les chiffres « pleine largeur » et autres variantes redeviennent des chiffres ordinaires
  const reason = tidy(value.reason);
  const risk = tidy(value.risk);
  const text = `${reason} ${risk}`;
  if (LINK.test(text)) return { ok: false, refusal: "lien" };
  if (CONTRACT_CODE.test(text) || CONTRACT_TERM.test(text)) return { ok: false, refusal: "contrat" };

  const cited = Array.isArray(value.facts) ? value.facts.slice(0, MAX_FACTS) : [];
  const facts = [
    ...new Set(
      cited
        .filter((f): f is string => typeof f === "string")
        .map((f) => f.replace(/[[\]\s]/g, "").toUpperCase())
        .filter((id) => known.ids.includes(id))
    ),
  ];
  const withheld: Withheld | null =
    IMPERATIVE.test(text) || ORDER_NOUN.test(text) || LEVEL.test(text)
      ? "ordre"
      : OPTION.test(text.replace(QUOTED_MEASURES, " "))
        ? "option"
        : strangeNumber(text, known)
          ? "chiffre"
          : null;
  return {
    ok: true,
    withheld,
    opinion: {
      decision,
      reason: withheld || !reason ? null : clip(reason),
      risk: withheld || !risk ? null : clip(risk),
      facts,
    },
  };
}
