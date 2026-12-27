/**
 * Opportunités — actualités CONNUES au moment du signal (PUR, aucune I/O).
 *
 * La source est le dernier relevé du Radar pour le titre (`radar_scans` : au
 * plus trois titres Finnhub des dernières 24 h, et l'instant du relevé). Deux
 * instants ne se confondent pas : la PUBLICATION, annoncée par le fournisseur,
 * et l'OBSERVATION, l'instant où notre serveur a vu le titre. Seul un relevé
 * fait AVANT la détection compte : un titre aperçu après coup n'entre jamais
 * dans la fiche, même si le fournisseur le date d'avant.
 *
 * La photo est prise une fois, à la détection, et rangée dans la fiche : elle
 * ne se recalcule pas. Les textes viennent de tiers : nettoyés, bornés, jamais
 * interprétés, et une actualité présente n'est pas la cause du mouvement.
 *
 * Contrôlé dans test/checks/check-opportunities.ts.
 */

export type News = {
  headline: string;
  /** Heure de publication donnée par le fournisseur (epoch ms) */
  publishedAt: number;
  source?: string;
  url?: string;
  summary?: string;
};

export type NewsStatus =
  /** Au moins un titre récent dans un relevé fait avant la détection */
  | "ok"
  /** Relevé utilisable, aucun titre récent : absence d'actualité */
  | "none"
  /** Aucun relevé, ou la source n'a pas répondu au dernier : on ne sait pas */
  | "unavailable"
  /** Dernier relevé trop ancien pour dire ce qui était connu */
  | "stale"
  /** Le relevé lu est postérieur à la détection : celui d'avant n'est plus lisible */
  | "replaced";

export const NEWS_STATUS_LABELS: Record<NewsStatus | "unknown", string> = {
  ok: "Actualités connues à la détection",
  none: "Aucun titre récent dans le relevé fait avant la détection.",
  unavailable: "Actualités indisponibles : la source n’a pas répondu avant la détection.",
  stale: "Actualités trop anciennes : dernier relevé plus de dix minutes avant la détection.",
  replaced: "Actualités non retenues : le relevé a été remplacé après la détection.",
  unknown: "Actualités non relevées pour cette fiche.",
};

/** Un relevé plus vieux ne dit plus ce qui était connu à la détection. */
export const MAX_SCAN_AGE_MS = 600_000;
/** Un titre plus ancien n'est plus une actualité du mouvement observé. */
export const MAX_NEWS_AGE_MS = 6 * 3_600_000;
export const MAX_NEWS = 3;

// Caractères de contrôle et marques d'orientation du texte : un titre tiers ne doit pas pouvoir maquiller l'affichage
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g;

function plain(text: unknown, limit: number) {
  return typeof text === "string"
    ? text.replace(/<[^>]*>/g, " ").replace(INVISIBLE, " ").replace(/\s+/g, " ").trim().slice(0, limit)
    : "";
}

/** Lien d'article : https, nom de domaine public, port par défaut, sans identifiants. Sinon l'article reste, sans lien. */
function sourceUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 1500) return null;
  try {
    const url = new URL(value);
    const host = url.hostname;
    const named = host.includes(".") && !/^[\d.]+$/.test(host) && !host.startsWith("[") && !host.endsWith(".");
    return url.protocol === "https:" && !url.username && !url.password && !url.port && named ? url.href : null;
  } catch {
    return null;
  }
}

export interface NewsSnapshot {
  news: News[];
  /** Instant du relevé retenu (ISO), null s'il n'est pas utilisable */
  observedAt: string | null;
  newsStatus: NewsStatus;
}

const without = (newsStatus: NewsStatus): NewsSnapshot => ({ news: [], observedAt: null, newsStatus });

/**
 * Ce qui était connu à l'instant `at` de la détection, d'après le relevé `scan`.
 * La publication et l'observation sont deux instants différents : un titre
 * antidaté reçu après le signal ne peut jamais enrichir cette photo.
 */
export function newsSnapshot(scan: { updated: Date; payload: unknown } | null, at: number): NewsSnapshot {
  const observed = scan?.updated.getTime();
  if (!scan || !observed) return without("unavailable");
  if (observed > at) return without("replaced");
  if (at - observed > MAX_SCAN_AGE_MS) return without("stale");
  const data = scan.payload as { news?: unknown; newsOk?: boolean } | undefined;
  if (data?.newsOk === false || !Array.isArray(data?.news)) return without("unavailable");
  const news: News[] = [];
  const seen = new Set<string>();
  for (const item of data.news) {
    const headline = plain(item?.headline, 180);
    if (!headline || !Number.isSafeInteger(item.time) || item.time <= 0 ||
        item.time > observed || at - item.time > MAX_NEWS_AGE_MS) continue;
    const url = sourceUrl(item.url);
    const key = headline.toLowerCase();
    if (seen.has(key) || (url && seen.has(url))) continue;
    seen.add(key);
    if (url) seen.add(url);
    const source = plain(item.source, 50);
    const summary = plain(item.summary, 240);
    news.push({
      headline, publishedAt: item.time,
      ...(url && { url }), ...(source && { source }),
      ...(summary && summary !== headline && { summary }),
    });
    if (news.length === MAX_NEWS) break;
  }
  return { news, observedAt: new Date(observed).toISOString(), newsStatus: news.length ? "ok" : "none" };
}

/** Actualités rangées dans une fiche, relues et renettoyées. Les anciennes analyses n'avaient que le titre et l'heure. */
export function storedNews(analysis: unknown): News[] {
  const data = analysis as { news?: unknown } | null;
  if (!Array.isArray(data?.news)) return [];
  return data.news.flatMap((item) => {
    const headline = plain(item?.headline, 180);
    if (!headline || !Number.isSafeInteger(item.publishedAt) ||
        !Number.isFinite(new Date(item.publishedAt).getTime())) return [];
    return [{
      headline, publishedAt: item.publishedAt, source: plain(item.source, 50),
      summary: plain(item.summary, 240), url: sourceUrl(item.url) ?? undefined,
    }];
  }).slice(0, MAX_NEWS);
}

/**
 * État des actualités d'une fiche. Les fiches d'avant cette version ne le
 * portaient pas : avec des titres, ils étaient connus ; sans titre, rien ne
 * dit s'il n'y en avait pas ou si la source manquait — « non relevées ».
 */
export function storedNewsStatus(analysis: unknown): NewsStatus | "unknown" {
  const status = (analysis as { newsStatus?: unknown } | null)?.newsStatus;
  if (typeof status === "string" && status !== "unknown" && status in NEWS_STATUS_LABELS) return status as NewsStatus;
  return storedNews(analysis).length ? "ok" : "unknown";
}
