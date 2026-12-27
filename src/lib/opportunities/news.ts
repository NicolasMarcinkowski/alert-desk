export type News = {
  headline: string;
  publishedAt: number;
  source?: string;
  url?: string;
  summary?: string;
};

function plain(text: unknown, limit: number) {
  return typeof text === "string"
    ? text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, limit)
    : "";
}

export function sourceUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 1500) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

// La publication et l'observation sont deux instants différents. Un titre
// antidaté reçu après le signal ne peut jamais enrichir cette observation.
export function newsSnapshot(scan: { updated: Date; payload: unknown } | null, at: number) {
  const data = scan?.payload as { news?: unknown; newsOk?: boolean; newsObservedAt?: number } | null;
  const observed = data?.newsObservedAt ?? scan?.updated.getTime();
  if (!observed || observed < 0 || !Number.isSafeInteger(observed) || observed > at ||
      data?.newsOk === false || !Array.isArray(data?.news)) {
    return { news: [] as News[], observedAt: null, newsState: "UNAVAILABLE" as const };
  }
  const observedAt = new Date(observed).toISOString();
  if (at - observed > 600_000) {
    return { news: [] as News[], observedAt, newsState: "STALE" as const };
  }
  const news: News[] = [];
  const seen = new Set<string>();
  for (const item of data.news) {
    const headline = plain(item?.headline, 180);
    if (!headline || !Number.isSafeInteger(item.time) ||
        item.time > observed || at - item.time > 6 * 3_600_000) continue;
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
    if (news.length === 3) break;
  }
  return { news, observedAt, newsState: news.length ? "AVAILABLE" as const : "EMPTY" as const };
}

// Les anciennes analyses ne disposaient que du titre et de l'heure.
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
  }).slice(0, 3);
}
