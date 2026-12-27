// Le dernier relevé peut changer pendant l'écriture d'une alerte personnelle.
// Garder aussi le précédent pour choisir celui connu au moment de la détection.
export type NewsScan = { updated: Date; payload: unknown };
const root = globalThis as typeof globalThis & { __radarHeadlines?: Map<string, NewsScan[]> };
const history = root.__radarHeadlines ??= new Map<string, NewsScan[]>();

export function rememberHeadlines(symbol: string, articles: unknown[] | null, observedAt: number) {
  const scan = {
    updated: new Date(observedAt),
    payload: { newsOk: articles !== null, news: articles ?? [] },
  };
  history.set(symbol, [scan, ...(history.get(symbol) ?? [])].slice(0, 2));
}

export function headlinesAt(symbol: string, detectedAt: number) {
  return history.get(symbol)?.find((s) => s.updated.getTime() <= detectedAt);
}
