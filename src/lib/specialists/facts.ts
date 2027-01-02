/**
 * Spécialistes par titre — mémoire par action (PUR).
 *
 * Un FAIT est une information datée sur un titre, gardée avec l'instant où
 * l'app l'a vue pour la première fois : c'est cet instant, et non la date de
 * publication annoncée par la source, qui dit si un dossier pouvait la
 * connaître. Un contenu corrigé par sa source ne remplace rien : il crée une
 * RÉVISION, et l'ancienne reste telle qu'elle a été observée.
 *
 * Deux sortes de faits en version 1 : les titres de presse déjà relevés par le
 * Radar (métadonnées et titre seulement — ni résumé, ni texte d'article) et la
 * prochaine date de résultats. Les niveaux, les bougies et la photo d'options
 * ne sont pas recopiés ici : le dossier les lit dans leurs tables.
 */

import { createHash } from "node:crypto";
import type { EarningsInfo } from "@/lib/marketdata/earnings";
import { sourceUrl } from "@/lib/opportunities/news";
import { PROTOCOL } from "./protocol";

export type FactKind = "NEWS" | "EARNINGS";

export interface FactDraft {
  symbol: string;
  kind: FactKind;
  source: string;
  /** Identité stable du fait chez sa source : adresse normalisée, ou clé du type */
  refKey: string;
  /** Date annoncée par la source, null si le fait n'en porte pas */
  publishedAt: number | null;
  excerpt: string;
  url: string | null;
  contentHash: string;
}

// Tout ce qu'un titre de presse peut porter sans se voir : caractères de contrôle et de
// format (écriture bidirectionnelle, espaces de largeur nulle, « étiquettes » Unicode —
// le vecteur connu des consignes cachées), zones privées ou non attribuées, sélecteurs de
// variante, blancs coréens. Un titre n'en a pas besoin, une consigne cachée si.
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u{115F}\u{1160}\u{3164}\u{FFA0}]/gu;
// Une balise, pas un simple « < » : « S&P 500 < 5 000 as yields > 4,5 % » doit rester entier.
const TAG = /<\/?[a-zA-Z][^<>]{0,200}>/g;
// Une adresse écrite DANS un titre n'a rien à faire dans un dossier.
const INLINE_URL = /(?:https?:\/\/|www\.)\S+|(?<![\p{L}\p{Nd}@])[\p{L}\p{Nd}-]+\.[a-z]{2,}\/\S*/giu;

/** Texte venu de l'extérieur, ramené à une ligne sans balise, adresse ni caractère invisible. */
export function plain(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  return value
    .replace(TAG, " ")
    .replace(INLINE_URL, " ")
    .replace(INVISIBLE, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

const TRACKING = /^(utm_\w+|fbclid|gclid|mc_cid|mc_eid|cmpid|ref)$/i;

/** Adresse https sans fragment ni paramètre de suivi — sert de clé, jamais de lien à charger. */
export function normalizedUrl(value: unknown): string | null {
  const href = sourceUrl(value);
  if (!href) return null;
  const url = new URL(href);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);

/**
 * Titre de presse relevé par le Radar → fait, ou `null` s'il est impossible à
 * dater ou sans titre lisible. Seuls le titre, la source, l'adresse et la date
 * sont gardés.
 */
export function newsFact(symbol: string, article: unknown): FactDraft | null {
  const a = article as { headline?: unknown; time?: unknown; source?: unknown; url?: unknown } | null;
  const title = plain(a?.headline, PROTOCOL.news.titleChars);
  const time = a?.time;
  if (!title || typeof time !== "number" || !Number.isSafeInteger(time) || time <= 0) return null;
  const url = normalizedUrl(a?.url);
  const source = plain(a?.source, 50) || "source inconnue";
  return {
    symbol,
    kind: "NEWS",
    source,
    refKey: url ? `url:${url}` : `titre:${digest(title.toLowerCase())}`,
    publishedAt: time,
    excerpt: title,
    url,
    contentHash: digest(`${title}\n${time}\n${source}`),
  };
}

/** Réponse « aucune date sur l'horizon » du calendrier des résultats. */
export const NO_EARNINGS = "aucune";

/**
 * Prochaine date de résultats → fait. Une date INCONNUE (source muette) n'est
 * pas un fait : rien n'est écrit, et le dossier dira « inconnue » — jamais
 * « aucune ».
 */
export function earningsFact(symbol: string, info: EarningsInfo): FactDraft | null {
  if (!info.known) return null;
  if (info.date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(info.date)) return null;
  const excerpt = info.date ?? NO_EARNINGS;
  return {
    symbol,
    kind: "EARNINGS",
    source: "Finnhub",
    refKey: "resultats",
    publishedAt: null,
    excerpt,
    url: null,
    contentHash: digest(excerpt),
  };
}

export interface KnownRevision {
  refKey: string;
  revision: number;
  contentHash: string;
}

/**
 * Ce qu'il faut écrire pour ces faits, au vu des révisions déjà en mémoire :
 * rien si le contenu est celui de la dernière révision (relecture), la
 * révision suivante s'il a changé (correction), la première sinon.
 */
export function planRevisions(
  known: readonly KnownRevision[],
  drafts: readonly FactDraft[]
): (FactDraft & { revision: number })[] {
  const latest = new Map<string, KnownRevision>();
  for (const k of known) {
    const current = latest.get(k.refKey);
    if (!current || k.revision > current.revision) latest.set(k.refKey, k);
  }
  const out: (FactDraft & { revision: number })[] = [];
  for (const draft of drafts) {
    const last = latest.get(draft.refKey);
    if (last?.contentHash === draft.contentHash) continue;
    const revision = (last?.revision ?? 0) + 1;
    latest.set(draft.refKey, { refKey: draft.refKey, revision, contentHash: draft.contentHash });
    out.push({ ...draft, revision });
  }
  return out;
}

export interface NewsRead {
  /** Instant où le Radar a interrogé la source */
  observedAt: number;
  /** false : la source n'a pas répondu — on ne sait pas s'il y avait des articles */
  ok: boolean;
  articles: unknown[];
}

/**
 * Relevé d'actualités porté par une ligne de `radar_scans`. L'heure retenue
 * est celle de l'interrogation de la source (`newsObservedAt`), à défaut celle
 * de l'écriture du relevé ; jamais une heure postérieure à cette écriture.
 */
export function parseRead(row: {
  updated: Date;
  news: unknown;
  newsOk: unknown;
  newsObservedAt: unknown;
}): NewsRead {
  const written = row.updated.getTime();
  const declared = row.newsObservedAt;
  const observedAt =
    typeof declared === "number" && Number.isSafeInteger(declared) && declared > 0 && declared <= written
      ? declared
      : written;
  const ok = row.newsOk === true && Array.isArray(row.news);
  return { observedAt, ok, articles: ok ? (row.news as unknown[]) : [] };
}
